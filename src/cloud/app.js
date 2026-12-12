// TỰ SINH từ server.js bằng cong-cu-chuyen-cloud/convert-kk.mjs rồi chỉnh tay; sửa nghiệp vụ ở đây, không sửa server.js (bản chạy trên máy).
// KIỂM KHO CN v1 (Kẻng BBQ): web admin phụ của chuỗi, kiểm xuất nhập tồn tại từng chi nhánh.
//   - Tài khoản do KẺNG BBQ TỔNG tạo và đẩy sang /internal/sync. Vai trò: quanly (không gắn chi nhánh = TỔNG, chỉ xem), quanly/leader/nhanvien gắn một chi nhánh.
//   - Hàng nhập: nhập tay hoặc quét QR trên bill Kho Tổng xuất (QR có chữ ký HMAC bằng SYNC_SECRET, mỗi bill chỉ nhận một lần).
//   - Cuối ngày nhân viên kiểm kho: xuất dùng = tồn đầu + nhập - hủy đã duyệt - tồn thực tế. Giá nhập = giá bán Kho Tổng trên bill hoặc nhập tay (chỉ quản lý/leader thấy giá).
//   node server.js           → dữ liệu thật ở data/kiemkho.db
//   node server.js --demo    → dữ liệu mẫu trong bộ nhớ
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { kkSummary } from './summary.js';
import { verifySsoWeb, ssoFail } from './sso.js';


// ---------- tiện ích ----------
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m, s = 400) => new HttpError(s, m);
const amap = (arr, f) => Promise.all(arr.map(f)); // map có await bên trong callback (đọc)
const aseq = async (arr, f) => { const out = []; for (const x of arr) out.push(await f(x)); return out; }; // map lần lượt (ghi)
const str = (v, name, max = 100, req = true) => { const s = String(v ?? '').trim(); if (req && !s) throw bad(`Thiếu ${name}`); if (s.length > max) throw bad(`${name} quá dài`); return s; };
const int = (v, name, { min = 0, max = 1e12 } = {}) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} không hợp lệ`); return n; };
const r3 = x => Math.round(x * 1000) / 1000;
const qty = (v, name, { min = 0.001, max = 1e6 } = {}) => { const n = Number(v); if (v === '' || v === null || !Number.isFinite(n) || n < min || n > max) throw bad(`${name} không hợp lệ`); return r3(n); };
const money = (v, name = 'giá') => { const n = Number(v ?? 0); if (!Number.isFinite(n) || n < 0 || n > 1e10) throw bad(`${name} không hợp lệ`); return Math.round(n); };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const date = (v, name = 'ngày') => { if (!DATE.test(String(v)) || Number.isNaN(Date.parse(v))) throw bad(`${name} không hợp lệ`); return String(v); };
const dateStr = d => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const USERNAME = /^[a-z0-9._-]{3,30}$/;
export const ROLES = ['quanly', 'leader', 'nhanvien'];
export const SOLUTIONS = { huy: 'Hủy bỏ', doitra: 'Đổi trả nhà cung cấp', giamgia: 'Giảm giá bán nhanh', noibo: 'Dùng nội bộ' };
// Chữ ký bill: Kho Tổng ký bằng SYNC_SECRET khi in QR. Mã QR là JSON {code, branch_id, date, items:[{code,name,unit,qty,price}], sig}.
export const signBill = (secret, b) => crypto.createHmac('sha256', secret).update([b.code, b.branch_id, b.date, ...b.items.map(i => `${i.code}:${i.qty}:${i.price}`)].join('|')).digest('hex');
const sameSecret = (got, want) => { const a = Buffer.from(String(got || '')), b = Buffer.from(String(want || '')); return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b); };

export function createApp({ demo = false, syncSecret = '', khoUrl = '', fetchFn = fetch } = {}) {
  const als = new AsyncLocalStorage(), cur = () => als.getStore().db;
  const q = (sql, ...a) => cur().all(sql, ...a), q1 = (sql, ...a) => cur().get(sql, ...a);
  const ID_TABLES = new Set(['kk_users', 'kk_products', 'kk_receipts', 'kk_checks', 'kk_waste']);
  const run = async (sql, ...a) => { // giống SQLite: trả { lastInsertRowid, changes }
    const m = /^\s*insert\s+into\s+(\w+)/i.exec(sql);
    if (m && ID_TABLES.has(m[1]) && !/on conflict/i.test(sql)) return { lastInsertRowid: await cur().insert(sql, ...a), changes: 1 };
    return cur().run(sql, ...a);
  };
  const tx = fn => { const st = als.getStore(); return st.inTx ? fn() : st.db.tx(t => als.run({ db: t, inTx: true }, fn)); };
  // Mật khẩu băm bcrypt ngay trong Postgres (Worker gói Free chỉ có 10ms CPU).
  const hashPw = async pw => (await q1("select extensions.crypt(?, extensions.gen_salt('bf', 10)) h", pw)).h;
  const checkPw = async (pw, h) => /^\$2[aby]\$/.test(String(h)) ? (await q1('select extensions.crypt(?, ?) = ? ok', pw, h, h)).ok : false;
  const now = () => new Date(), todayStr = () => dateStr(now());
  const tools = { run, q, q1, hashPw, addDays, signBill, get today() { return todayStr(); } };

  // ---------- phiên đăng nhập, quyền ----------
  const parseCookie = h => Object.fromEntries(String(h || '').split(';').map(s => s.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, v.join('=')]));
  const userFrom = async req => { const t = parseCookie(req.headers.cookie).sid_kk; return t ? await q1('select u.* from kk_sessions s join kk_users u on u.id = s.user_id where s.token = ? and u.active = 1', t) : null; };
  const pub = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, branch_id: u.branch_id ?? null });
  const activeBranches = async () => await q('select id, name, address from kk_branches where active = 1 order by id');
  const isChain = u => !u.branch_id && u.role === 'quanly';
  const isMgr = u => u.role !== 'nhanvien'; // quản lý, leader và tổng: xem giá, báo cáo, duyệt
  const needMgr = u => { if (!isMgr(u)) throw bad('Chỉ quản lý và leader được làm việc này', 403); };
  const scopeIds = async (user, req, query) => {
    const all = (await activeBranches()).map(b => b.id); if (user.branch_id) return all.includes(user.branch_id) ? [user.branch_id] : [];
    const pick = String(req.headers['x-branch'] || query.branch || 'all'); if (pick === 'all') return all;
    const id = Number(pick); if (!all.includes(id)) throw bad('Chi nhánh không hợp lệ'); return [id];
  };
  const writeBranch = async user => { if (!user.branch_id || !await q1('select 1 from kk_branches where id = ? and active = 1', user.branch_id)) throw bad('Tài khoản tổng chỉ xem, hãy đăng nhập tài khoản của chi nhánh để thao tác', 403); return user.branch_id; };
  const inList = ids => ids.length ? ids.join(',') : '0';
  const visible = async (branchId, id) => await q1('select * from kk_products where id = ? and active = 1 and (branch_id is null or branch_id = ?)', id, branchId);
  const avail = r => r3(r.open_qty + r.in_qty - r.huy_qty);
  const PORD = "coalesce((select sort_order from kk_categories c where c.name = p.category), 9999), p.category, p.sort_order, p.name"; // sắp xếp theo phân loại rồi thứ tự hàng
  const priceOf = r => r.price || r.pprice || 0;

  // ---------- hàng hóa, tồn kho ----------
  async function upsertStock(b, productId, { inQty = 0, price = 0 }) {
    const p = await q1('select coalesce((select price from kk_branch_price bp where bp.branch_id = ? and bp.product_id = x.id), x.price) price from kk_products x where x.id = ?', b, productId), s = await q1('select * from kk_stock where branch_id = ? and product_id = ?', b, productId), np = price > 0 ? price : s?.price || p.price || 0;
    if (s) await run('update kk_stock set in_qty = in_qty + ?, price = ? where branch_id = ? and product_id = ?', inQty, np, b, productId);
    else await run('insert into kk_stock (branch_id, product_id, in_qty, price) values (?,?,?,?)', b, productId, inQty, np);
  }
  const productOut = (p, mgr) => ({ id: p.id, code: p.code, name: p.name, unit: p.unit, category: p.category, barcode: p.barcode, market: !!p.market, source: p.source, own: p.branch_id != null, ...(mgr ? { price: p.price } : {}) });
  const minMap = async ids => new Map((await q(`select * from kk_min_stock where branch_id in (${inList(ids)})`)).map(m => [m.branch_id + ':' + m.product_id, m.min_qty]));
  // Hàng đang dưới tồn min (so với tồn hiện tại sau kiểm kho và nhập hàng). Hàng chưa từng nhập coi như tồn 0.
  async function lowItems(ids) {
    const br = await activeBranches();
    return (await q(`select m.*, p.code, p.name, p.unit, p.category, p.branch_id pb, (select open_qty + in_qty - huy_qty from kk_stock s where s.branch_id = m.branch_id and s.product_id = m.product_id) cur, (select qty from kk_buy_plan bp where bp.branch_id = m.branch_id and bp.product_id = m.product_id) plan from kk_min_stock m join kk_products p on p.id = m.product_id where m.branch_id in (${inList(ids)}) and m.min_qty > 0 and p.active = 1 order by ${PORD}, m.branch_id`))
      .map(r => ({ branch_id: r.branch_id, branch: br.find(b => b.id === r.branch_id)?.name || '', product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, source: r.pb == null ? 'tong' : 'cn', qty: r3(r.cur ?? 0), min: r.min_qty, plan: r.plan ?? null }))
      .filter(r => r.qty < r.min);
  }
  async function stockRows(ids, mgr) {
    const mins = await minMap(ids);
    const rows = await q(`select s.*, p.code, p.name, p.unit, p.category, p.price pprice from kk_stock s join kk_products p on p.id = s.product_id where s.branch_id in (${inList(ids)}) and p.active = 1 order by ${PORD}, s.branch_id`);
    return rows.map(r => { const qn = avail(r), mn = mins.get(r.branch_id + ':' + r.product_id) || 0; return { branch_id: r.branch_id, product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, qty: qn, min: mn, low: mn > 0 && qn < mn, ...(mgr ? { price: priceOf(r), value: Math.round(qn * priceOf(r)), no_price: !priceOf(r) } : {}) }; });
  }

  // ---------- phiếu nhập ----------
  async function addReceipt(b, user, { source, code = '', note = '', items }) {
    return await tx(async () => {
      const id = Number((await run('insert into kk_receipts (branch_id, date, source, code, note, user_id, created_at) values (?,?,?,?,?,?,?)', b, todayStr(), source, code, note, user.id, now().toISOString())).lastInsertRowid);
      for (const it of items) { await run('delete from kk_buy_plan where branch_id = ? and product_id = ?', b, it.product_id); /* đã nhập hàng thì hết dự kiến */ await run('insert into kk_receipt_items (receipt_id, product_id, qty, price) values (?,?,?,?)', id, it.product_id, it.qty, it.price); await upsertStock(b, it.product_id, { inQty: it.qty, price: it.price }); }
      return id;
    });
  }
  async function parseBill(text, b) {
    let bill; try { bill = JSON.parse(String(text)); } catch { throw bad('Mã QR không phải bill của Kho Tổng'); }
    if (!bill || typeof bill !== 'object' || !Array.isArray(bill.items) || !bill.items.length || bill.items.length > 300) throw bad('Mã QR không phải bill của Kho Tổng');
    if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET nên chưa nhận được bill QR', 503);
    const clean = { code: str(bill.code, 'mã bill', 60), branch_id: int(bill.branch_id, 'chi nhánh', { min: 1 }), date: date(bill.date, 'ngày bill'),
      items: bill.items.map(i => ({ code: str(i.code, 'mã hàng', 40), name: str(i.name, 'tên hàng', 120, false) || String(i.code), unit: str(i.unit, 'đơn vị', 20, false), qty: qty(i.qty, 'số lượng'), price: money(i.price) })) };
    if (!sameSecret(bill.sig, signBill(syncSecret, clean))) throw bad('Bill không hợp lệ (sai chữ ký). Hãy quét lại mã QR do Kho Tổng xuất.', 403);
    if (clean.branch_id !== b) { const o = await q1('select name from kk_branches where id = ?', clean.branch_id), me = await q1('select name from kk_branches where id = ?', b); throw bad(`SAI CHI NHÁNH: bill ${clean.code} xuất cho ${o ? o.name : 'chi nhánh số ' + clean.branch_id}, không phải ${me ? me.name : 'chi nhánh của bạn'}. Không nhập kho.`, 403); }
    return clean;
  }
  async function productByCode(b, code, mk) {
    return await q1('select * from kk_products where active = 1 and code = ? and (branch_id is null or branch_id = ?) order by branch_id is null desc', code, b) || mk();
  }

  // ---------- phiếu kiểm kho cuối ngày ----------
  const checkOf = async (b, d) => await q1('select * from kk_checks where branch_id = ? and date = ?', b, d);
  async function checkView(user, b, d) {
    const mgr = isMgr(user), ck = await checkOf(b, d), done = ck?.status === 'chot';
    if (done) {
      const rows = await q(`select c.*, p.code, p.name, p.unit, p.category from kk_closes c join kk_products p on p.id = c.product_id where c.check_id = ? order by ${PORD}`, ck.id);
      return { date: d, branch_id: b, status: 'chot', closed_at: ck.closed_at, closed_by: (await q1('select name from kk_users where id = ?', ck.closed_by))?.name || '',
        lines: rows.map(r => ({ product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, actual: r.actual_qty, ...(mgr ? { open: r.open_qty, in: r.in_qty, huy: r.huy_qty, book: r3(r.open_qty + r.in_qty - r.huy_qty), used: r.used_qty, price: r.price, used_value: Math.round(r.used_qty * r.price) } : {}) })) };
    }
    const draft = new Map(ck ? (await q('select product_id, actual from kk_check_lines where check_id = ?', ck.id)).map(r => [r.product_id, r.actual]) : []);
    const rows = await q(`select s.*, p.code, p.name, p.unit, p.category, p.price pprice from kk_stock s join kk_products p on p.id = s.product_id where s.branch_id = ? and p.active = 1 order by ${PORD}`, b);
    const mins = await minMap([b]);
    return { date: d, branch_id: b, status: 'mo', lines: rows.map(r => ({ product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, min: mins.get(b + ':' + r.product_id) || 0, actual: draft.get(r.product_id) ?? null, ...(mgr ? { book: avail(r) } : {}) })) }; // nhân viên kiểm "mù": không thấy sổ sách nên không suy ra được lượng xuất dùng
  }

  // ---------- API ----------
  const routes = [];
  const R = (method, pattern, fn, open = false) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn, open });
  R('GET', '/api/auth/hint', () => ({ hint: demo ? 'Tài khoản demo: admin (TỔNG, xem tất cả chi nhánh), ql1 (quản lý Q1), lead1 (leader Q1), nv1 (nhân viên Q1), ql2, nv2 (Quận 3) · Mật khẩu: demo1234' : '' }), true);
  R('POST', '/api/auth/login', async ({ body }, res) => {
    const u = await q1('select * from kk_users where username = ?', String(body.username ?? '').trim().toLowerCase());
    if (!u || !u.active || !await checkPw(String(body.password ?? ''), u.pass)) throw bad('Sai tên đăng nhập hoặc mật khẩu', 401);
    const token = crypto.randomBytes(24).toString('hex'); await run('insert into kk_sessions values (?, ?, ?)', token, u.id, now().toISOString());
    res.setHeader('Set-Cookie', `sid_kk=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}`); return { ok: true };
  }, true);
  R('POST', '/api/auth/logout', async ({ req }, res) => { const t = parseCookie(req.headers.cookie).sid_kk; if (t) await run('delete from kk_sessions where token = ?', t); res.setHeader('Set-Cookie', 'sid_kk=; HttpOnly; Path=/; Max-Age=0'); return { ok: true }; }, true);
  R('GET', '/api/auth/me', async ({ user }) => ({ user: pub(user), chain: isChain(user), mgr: isMgr(user), demo, branches: user.branch_id ? (await activeBranches()).filter(b => b.id === user.branch_id) : await activeBranches() }));
  R('POST', '/api/auth/password', async ({ user, body }) => {
    if (!await checkPw(String(body.old_password ?? ''), user.pass)) throw bad('Mật khẩu hiện tại không đúng', 403); const n = String(body.new_password ?? ''); if (n.length < 6) throw bad('Mật khẩu mới tối thiểu 6 ký tự');
    await run('update kk_users set pass = ? where id = ?', await hashPw(n), user.id); return { ok: true };
  });

  // tổng quan: trạng thái từng chi nhánh hôm nay
  R('GET', '/api/overview', async ({ user, req, query }) => {
    needMgr(user); const ids = await scopeIds(user, req, query), t = todayStr(), mgr = isMgr(user), br = (await activeBranches()).filter(b => ids.includes(b.id));
    return { today: t, branches: await amap(br, async b => {
      const ck = await checkOf(b.id, t), st = await stockRows([b.id], mgr), out = { id: b.id, name: b.name, check: ck?.status === 'chot' ? 'chot' : 'mo', items: st.length, low_count: (await lowItems([b.id])).length, receipts_today: (await q1('select count(*) n from kk_receipts where branch_id = ? and date = ?', b.id, t)).n, waste_pending: (await q1("select count(*) n from kk_waste where branch_id = ? and status = 'cho'", b.id)).n };
      if (isChain(user)) { out.stock_value = st.reduce((s, r) => s + r.value, 0); // dashboard tổng (tiền, tổng chuỗi): chỉ quản lý chuỗi out.no_price = st.filter(r => r.no_price).length;
        out.used_7d = (await q1('select coalesce(sum(used_qty * price), 0) v from kk_closes where branch_id = ? and date between ? and ?', b.id, addDays(t, -6), t)).v; }
      return out; }) };
  });

  // phân loại: nhóm của Kho Tổng (chỉ đọc) và nhóm chi nhánh tự thêm (chỉ quản lý, leader)
  const catExists = async (b, name) => await q1('select 1 from kk_categories where name = ?', name) || await q1('select 1 from kk_branch_categories where branch_id = ? and name = ?', b, name);
  R('GET', '/api/categories', async ({ user, req, query }) => { const ids = await scopeIds(user, req, query), cnt = async n => (await q1("select count(*) n from kk_products where active = 1 and category = ? and branch_id in (" + inList(ids) + ')', n)).n;
    return await amap([...(await q('select name from kk_categories order by sort_order, name')).map(c => ({ name: c.name, own: false })), ...(await q(`select distinct name from kk_branch_categories where branch_id in (${inList(ids)}) order by name`)).map(c => ({ name: c.name, own: true }))], async c => ({ ...c, own_products: c.own ? await cnt(c.name) : 0 })); });
  R('POST', '/api/categories', async ({ user, body }) => { needMgr(user); const b = await writeBranch(user), name = str(body.name, 'tên phân loại', 40); if (await catExists(b, name)) throw bad('Phân loại này đã có'); await run('insert into kk_branch_categories (branch_id, name) values (?,?)', b, name); return { ok: true }; });
  R('POST', '/api/categories/delete', async ({ user, body }) => { needMgr(user); const b = await writeBranch(user), name = str(body.name, 'tên phân loại', 40); if (!await q1('select 1 from kk_branch_categories where branch_id = ? and name = ?', b, name)) throw bad('Chỉ xóa được phân loại do chi nhánh tự thêm', 403);
    if (await q1('select 1 from kk_products where active = 1 and branch_id = ? and category = ?', b, name)) throw bad('Còn sản phẩm thuộc phân loại này, hãy chuyển sản phẩm sang phân loại khác trước', 409); await run('delete from kk_branch_categories where branch_id = ? and name = ?', b, name); return { ok: true }; });

  // sản phẩm
  R('GET', '/api/products', async ({ user, req, query }) => {
    const ids = await scopeIds(user, req, query), mgr = isMgr(user), mins = await minMap(ids); // tồn min chỉ hiện khi xem một chi nhánh
    const bp = new Map(ids.length === 1 ? (await q('select product_id, price from kk_branch_price where branch_id = ?', ids[0])).map(x => [x.product_id, x.price]) : []);
    return (await q(`select p.* from kk_products p where p.active = 1 and (p.branch_id is null or p.branch_id in (${inList(ids)})) order by ${PORD}`)).map(p => ({ ...productOut(p, mgr), ...(mgr && bp.has(p.id) ? { price: bp.get(p.id), branch_price: true } : {}), ...(ids.length === 1 ? { min: mins.get(ids[0] + ':' + p.id) || 0 } : {}) }));
  });
  R('POST', '/api/min', async ({ user, body }) => { // quản lý/leader đặt tồn tối thiểu cho sản phẩm ở chi nhánh mình; 0 là bỏ cảnh báo
    needMgr(user); const b = await writeBranch(user), pid = int(body.product_id, 'hàng', { min: 1 }), mn = qty(body.min_qty, 'tồn min', { min: 0 }); if (!await visible(b, pid)) throw bad('Không tìm thấy hàng', 404);
    if (mn === 0) await run('delete from kk_min_stock where branch_id = ? and product_id = ?', b, pid);
    else await run('insert into kk_min_stock (branch_id, product_id, min_qty) values (?,?,?) on conflict(branch_id, product_id) do update set min_qty = excluded.min_qty', b, pid, mn);
    return { ok: true };
  });
  R('POST', '/api/plan', async ({ user, body }) => { // lưu số lượng dự kiến mua; dòng nào để trống hoặc 0 thì xóa, không bắt buộc nhập đủ
    needMgr(user); const b = await writeBranch(user), items = Array.isArray(body.items) ? body.items : []; if (items.length > 500) throw bad('Quá nhiều dòng');
    return await tx(async () => { let saved = 0, cleared = 0; for (const i of items) { const pid = int(i.product_id, 'hàng', { min: 1 }); if (!await visible(b, pid)) throw bad('Có mặt hàng không tồn tại', 404);
      if (i.qty === '' || i.qty === null || i.qty === undefined || Number(i.qty) === 0) { await run('delete from kk_buy_plan where branch_id = ? and product_id = ?', b, pid); cleared++; }
      else { await run('insert into kk_buy_plan (branch_id, product_id, qty, user_id, updated_at) values (?,?,?,?,?) on conflict(branch_id, product_id) do update set qty = excluded.qty, user_id = excluded.user_id, updated_at = excluded.updated_at', b, pid, qty(i.qty, 'số lượng dự kiến'), user.id, now().toISOString()); saved++; } }
      return { ok: true, saved, cleared }; });
  });
  R('GET', '/api/low', async ({ user, req, query }) => { needMgr(user); return await lowItems(await scopeIds(user, req, query)); });
  R('POST', '/api/products', async ({ user, body }) => {
    needMgr(user); const b = await writeBranch(user), code = str(body.code, 'mã hàng', 40).toUpperCase(), name = str(body.name, 'tên hàng', 120), unit = str(body.unit, 'đơn vị', 20), price = money(body.price), category = str(body.category, 'phân loại', 40, false), id = Number(body.id) || 0; if (category && !await catExists(b, category)) throw bad('Phân loại chưa có. Hãy bấm "Thêm phân loại" trước.');
    if (id) { const p = await q1('select * from kk_products where id = ? and branch_id = ?', id, b); if (!p) throw bad('Chỉ sửa được hàng do chi nhánh tự thêm', 403);
      if (await q1('select 1 from kk_products where branch_id = ? and code = ? and id <> ?', b, code, id)) throw bad('Mã hàng đã có'); await run('update kk_products set code = ?, name = ?, unit = ?, price = ?, category = ? where id = ?', code, name, unit, price, category, id); return { id }; }
    if (await q1('select 1 from kk_products where active = 1 and code = ? and (branch_id is null or branch_id = ?)', code, b)) throw bad('Mã hàng đã có (có thể trùng hàng đồng bộ từ Kho Tổng)');
    return { id: Number((await run("insert into kk_products (branch_id, code, name, unit, price, category, source) values (?,?,?,?,?,?,'cn')", b, code, name, unit, price, category)).lastInsertRowid) };
  });
  R('POST', '/api/products/:id/delete', async ({ user, params }) => { needMgr(user); const b = await writeBranch(user); if (!await q1('select 1 from kk_products where id = ? and branch_id = ?', int(params.id, 'hàng', { min: 1 }), b)) throw bad('Chỉ xóa được hàng do chi nhánh tự thêm', 403); await run('update kk_products set active = 0 where id = ?', Number(params.id)); return { ok: true }; });
  R('POST', '/api/stock/price', async ({ user, body }) => { // quản lý/leader đặt giá nhập hiện tại của một mặt hàng ở chi nhánh
    needMgr(user); const b = await writeBranch(user), pid = int(body.product_id, 'hàng', { min: 1 }); if (!await visible(b, pid)) throw bad('Không tìm thấy hàng', 404);
    await upsertStock(b, pid, { price: money(body.price) }); await run('update kk_stock set price = ? where branch_id = ? and product_id = ?', money(body.price), b, pid); return { ok: true };
  });
  R('GET', '/api/stock', async ({ user, req, query }) => {
    const ids = await scopeIds(user, req, query), mgr = isMgr(user), rows = await stockRows(ids, mgr), br = await activeBranches();
    // nhân viên chỉ cần danh sách hàng để báo hủy: không trả số tồn (giữ kiểm kho "mù")
    if (!mgr) return { rows: rows.map(({ qty, min, low, ...r }) => r) };
    return { rows, ...(mgr ? { by_branch: br.filter(b => ids.includes(b.id)).map(b => { const r = rows.filter(x => x.branch_id === b.id); return { id: b.id, name: b.name, items: r.length, value: r.reduce((s, x) => s + x.value, 0) }; }), total_value: rows.reduce((s, x) => s + x.value, 0) } : {}) };
  });

  // nhập hàng
  const receiptOut = async (r, mgr) => { const items = await q('select i.*, p.code, p.name, p.unit from kk_receipt_items i join kk_products p on p.id = i.product_id where i.receipt_id = ?', r.id);
    return { id: r.id, branch_id: r.branch_id, date: r.date, source: r.source, code: r.code, note: r.note, by: (await q1('select name from kk_users where id = ?', r.user_id))?.name || '', created_at: r.created_at,
      items: items.map(i => ({ product_id: i.product_id, code: i.code, name: i.name, unit: i.unit, qty: i.qty, ...(mgr ? { price: i.price, value: Math.round(i.qty * i.price) } : {}) })) }; };
  R('GET', '/api/receipts', async ({ user, req, query }) => {
    const ids = await scopeIds(user, req, query), from = date(query.from, 'từ ngày'), to = date(query.to, 'đến ngày'), br = await activeBranches(), mgr = isMgr(user);
    return await amap(await q(`select * from kk_receipts where branch_id in (${inList(ids)}) and date between ? and ? order by id desc limit 300`, from, to), async r => ({ ...await receiptOut(r, mgr), branch: br.find(b => b.id === r.branch_id)?.name || '' }));
  });
  R('POST', '/api/receipts', async ({ user, body }) => {
    const b = await writeBranch(user), mgr = isMgr(user), list = Array.isArray(body.items) ? body.items : []; if (!list.length || list.length > 300) throw bad('Chưa có mặt hàng nào để nhập');
    const seen = new Set(), items = await aseq(list, async i => { const pid = int(i.product_id, 'hàng', { min: 1 }); if (!await visible(b, pid)) throw bad('Có mặt hàng không tồn tại', 404); if (seen.has(pid)) throw bad('Một mặt hàng bị nhập hai dòng'); seen.add(pid);
      return { product_id: pid, qty: qty(i.qty, 'số lượng'), price: mgr && i.price !== undefined && i.price !== '' ? money(i.price) : 0 }; }); // nhân viên không nhập giá: dùng giá gần nhất
    return { id: await addReceipt(b, user, { source: 'tay', note: str(body.note, 'ghi chú', 300, false), items }) };
  });
  // ---------- phiếu giao từ Kho Tổng: nhận không cần quét; lệch thì quản lý/leader xác nhận rồi gửi về Kho ----------
  async function kho(path, body) {
    if (!khoUrl || !syncSecret) throw bad('Chưa nối với Kho Tổng (thiếu địa chỉ hoặc SYNC_SECRET)', 503);
    let r; try { r = await fetchFn(khoUrl.replace(/\/$/, '') + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Sync-Secret': syncSecret }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) }); }
    catch { throw bad('Không kết nối được tới Kho Tổng, thử lại sau', 502); }
    const d = await r.json().catch(() => ({})); if (!r.ok) throw bad('Kho Tổng từ chối: ' + (d.error || r.status), 502);
    return d;
  }
  const received = async (b, code) => !!await q1('select 1 from kk_receipts where branch_id = ? and code = ?', b, code);
  const diffRows = async b => (await q('select d.id, d.code, d.items, d.note, u.name by_name from kk_bill_diffs d left join kk_users u on u.id = d.created_by where d.branch_id = ? order by d.id', b)).map(r => ({ ...r, items: JSON.parse(r.items) }));
  const noPrice = (user, items) => isMgr(user) ? items : items.map(({ price, ...i }) => i);
  const findBill = async (b, code) => { const bill = (await kho('/internal/bills?branch=' + b)).bills.find(x => x.code === code); if (!bill) throw bad('Không còn phiếu giao này ở Kho Tổng', 404); return bill; };
  const withActual = (lines, list) => { const m = new Map((Array.isArray(list) ? list : []).map(i => [String(i.code), i.actual])); return lines.map(l => ({ ...l, actual: m.has(l.code) ? qty(m.get(l.code), 'số lượng thực nhận', { min: 0 }) : l.actual })); };
  const differs = l => Math.abs(l.actual - l.ordered) > 1e-9;
  const stockIn = async (b, user, code, lines, note = '') => {
    const items = [];
    for (const l of lines.filter(l => l.actual > 0)) { const p = await productByCode(b, l.code, async () => ({ id: Number((await run("insert into kk_products (branch_id, code, name, unit, price, source) values (null,?,?,?,?,'tong')", l.code, l.name || l.code, l.unit || '', l.price || 0)).lastInsertRowid) })); items.push({ product_id: p.id, qty: l.actual, price: l.price || 0 }); }
    return await addReceipt(b, user, { source: 'qr', code, note, items });
  };
  R('GET', '/api/bills', async ({ user }) => {
    if (!user.branch_id) return { waiting: [], pending: [], results: [] };
    const b = await writeBranch(user), pending = (await diffRows(b)).map(r => ({ ...r, items: noPrice(user, r.items) }));
    let bills; try { bills = (await kho('/internal/bills?branch=' + b)).bills; } catch (e) { return { waiting: [], pending, results: [], error: e.message }; }
    const waiting = [];
    for (const x of bills) if (!pending.some(p => p.code === x.code) && !(await received(b, x.code))) waiting.push({ code: x.code, date: x.date, status: x.status, items: noPrice(user, x.items) });
    return { waiting, pending, results: bills.filter(x => x.diff).map(x => ({ code: x.code, status: x.diff.status, reason: x.diff.reason, items: noPrice(user, x.diff.items || []) })) };
  });
  R('POST', '/api/bills/receive', async ({ user, body }) => {
    const b = await writeBranch(user), code = str(body.code, 'mã phiếu', 60), bill = await findBill(b, code);
    if (await received(b, code)) throw bad(`Phiếu ${code} đã nhập kho rồi`, 409);
    if (await q1('select 1 from kk_bill_diffs where branch_id = ? and code = ?', b, code)) throw bad(`Phiếu ${code} đang chờ quản lý xác nhận lệch`, 409);
    const lines = withActual(bill.items.map(i => ({ code: i.code, name: i.name, unit: i.unit, price: i.price, ordered: i.qty, actual: i.qty })), body.items);
    if (!lines.some(differs)) { await stockIn(b, user, code, lines); return { received: true }; }
    await run('insert into kk_bill_diffs (branch_id, code, items, note, created_by, created_at) values (?,?,?,?,?,?)', b, code, JSON.stringify(lines), str(body.note, 'ghi chú', 300, false), user.id, now().toISOString());
    return { pending: true };
  });
  R('POST', '/api/bills/diffs/:id/confirm', async ({ user, params, body }) => {
    needMgr(user); const b = await writeBranch(user), row = (await diffRows(b)).find(r => r.id === Number(params.id)); if (!row) throw bad('Không tìm thấy phiếu chờ xác nhận', 404);
    const lines = withActual(row.items, body.items), off = lines.filter(differs);
    if (await received(b, row.code)) throw bad(`Phiếu ${row.code} đã nhập kho rồi`, 409);
    // gửi Kho trước: Kho không nhận thì không đổi gì ở đây; gửi lại lần nữa Kho không tạo thêm
    if (off.length) await kho('/internal/lech', { code: row.code, branch_id: b, items: off.map(l => ({ code: l.code, actual: l.actual })), note: row.note, by: [row.by_name, user.name].filter(Boolean).join(', xác nhận: ') });
    await stockIn(b, user, row.code, lines, off.length ? 'Thực nhận lệch phiếu, đã gửi Kho Tổng' : '');
    await run('delete from kk_bill_diffs where id = ?', row.id);
    return { received: true, sent: off.length };
  });
  R('POST', '/api/bills/diffs/:id/cancel', async ({ user, params }) => { needMgr(user); const b = await writeBranch(user); await run('delete from kk_bill_diffs where id = ? and branch_id = ?', int(params.id, 'phiếu', { min: 1 }), b); return { ok: true }; });

  // Kho từ chối báo lệch: chi nhánh đồng ý (bù kho theo phiếu giao) hoặc gửi lại kèm ghi chú.
  const rejected = async (b, code) => { const x = await findBill(b, code); if (x.diff?.status !== 'tu_choi') throw bad('Phiếu này không có báo lệch bị Kho Tổng từ chối', 409); return x.diff; };
  R('POST', '/api/bills/agree', async ({ user, body }) => {
    needMgr(user); const b = await writeBranch(user), code = str(body.code, 'mã phiếu', 60), d = await rejected(b, code);
    const short = d.items.filter(l => l.ordered > l.actual), over = d.items.filter(l => l.actual > l.ordered);
    if (short.length && !(await received(b, code + '-BU'))) await stockIn(b, user, code + '-BU', short.map(l => ({ ...l, actual: Math.round((l.ordered - l.actual) * 1000) / 1000 })), 'Bù theo phiếu giao (đồng ý với Kho Tổng)');
    const rc = over.length && await q1('select id from kk_receipts where branch_id = ? and code = ?', b, code);
    if (rc) {
      const edits = [];
      for (const l of over) { const p = await productByCode(b, l.code, () => null); if (p && await q1('select 1 from kk_receipt_items where receipt_id = ? and product_id = ?', rc.id, p.id)) edits.push({ product_id: p.id, qty: l.ordered }); }
      if (edits.length) await changeReceipt(user, rc.id, edits, 'Sửa theo phiếu giao (đồng ý với Kho Tổng)');
    }
    await kho('/internal/lech-dong-y', { code, branch_id: b });
    return { ok: true };
  });
  R('POST', '/api/bills/resend', async ({ user, body }) => {
    needMgr(user); const b = await writeBranch(user), code = str(body.code, 'mã phiếu', 60), note = str(body.note, 'ghi chú gửi lại', 300), d = await rejected(b, code);
    await kho('/internal/lech', { code, branch_id: b, items: d.items.map(l => ({ code: l.code, actual: l.actual })), note, by: user.name });
    return { ok: true };
  });

  R('POST', '/api/receipts/scan', async ({ user, body }) => {
    const b = await writeBranch(user), bill = await parseBill(body.text, b);
    if (await q1('select 1 from kk_receipts where branch_id = ? and code = ?', b, bill.code)) throw bad(`Bill ${bill.code} đã nhập kho rồi, không nhập lại được`, 409);
    if (await q1('select 1 from kk_bill_diffs where branch_id = ? and code = ?', b, bill.code)) throw bad(`Bill ${bill.code} đang chờ quản lý xác nhận lệch`, 409);
    const items = await aseq(bill.items, async i => { const p = await productByCode(b, i.code, async () => ({ id: Number((await run("insert into kk_products (branch_id, code, name, unit, price, source) values (null,?,?,?,?,'tong')", i.code, i.name, i.unit, i.price)).lastInsertRowid) })); return { product_id: p.id, qty: i.qty, price: i.price }; });
    return { id: await addReceipt(b, user, { source: 'qr', code: bill.code, items }), code: bill.code, count: items.length };
  });
  if (demo) R('GET', '/api/demo/bill', async ({ user }) => { const b = await writeBranch(user), code = 'XK-DEMO-' + Date.now().toString(36).toUpperCase(), bill = { code, branch_id: b, date: todayStr(), items: [
    { code: 'BC01', name: 'Ba chỉ bò Mỹ', unit: 'kg', qty: 12, price: 295000 }, { code: 'RAU01', name: 'Rau xà lách', unit: 'kg', qty: 6, price: 28000 }, { code: 'NEW01', name: 'Sườn heo non', unit: 'kg', qty: 8, price: 165000 }] };
    return { text: JSON.stringify({ ...bill, sig: signBill(syncSecret, bill) }) }; });

  // ---------- quản lý, leader sửa số liệu cũ (mọi lần sửa đều ghi lịch sử) ----------
  const audit = async (b, user, what, before, after) => await run('insert into kk_audit (branch_id, user_id, at, what, before_text, after_text) values (?,?,?,?,?,?)', b, user.id, now().toISOString(), what, before, after);
  const mine = async (user) => { needMgr(user); return await writeBranch(user); };
  // Phiếu nhập/hủy phát sinh lúc ts đã được tính vào lần chốt đầu tiên sau đó (nếu có), chưa thì còn nằm ở tồn hiện tại.
  const absorbing = async (b, pid, ts) => await q1("select c.* from kk_closes c join kk_checks k on k.id = c.check_id where c.branch_id = ? and c.product_id = ? and k.closed_at >= ? order by k.closed_at limit 1", b, pid, ts);
  const stockOk = async (b, pid) => { const s = await q1('select * from kk_stock where branch_id = ? and product_id = ?', b, pid); if (s && avail(s) < 0) throw bad('Sửa như vậy thì tồn kho bị âm (đã có hàng hủy lấy từ số này)', 409); };
  const shift = async (b, pid, ts, col, delta) => { // col: 'in_qty' (nhập) hoặc 'huy_qty' (hủy); số đếm thực tế giữ nguyên nên chỉ xuất dùng của lần chốt đó đổi
    if (!delta) return; const c = await absorbing(b, pid, ts);
    if (c) await run('update kk_closes set ' + col + ' = ?, used_qty = ? where check_id = ? and product_id = ?', r3(c[col] + delta), r3(c.used_qty + (col === 'in_qty' ? delta : -delta)), c.check_id, pid);
    else { const s = await q1('select * from kk_stock where branch_id = ? and product_id = ?', b, pid); if (!s) return; await run('update kk_stock set ' + col + ' = ? where branch_id = ? and product_id = ?', r3(s[col] + delta), b, pid); await stockOk(b, pid); }
  };
  const reprice = async (b, pid, ts, from, to) => { // đổi giá thì đổi các lần chốt đang dùng giá cũ, tới lần nhập hàng kế tiếp
    if (from === to) return; const next = (await q1('select min(r.created_at) t from kk_receipts r join kk_receipt_items i on i.receipt_id = r.id where r.branch_id = ? and i.product_id = ? and r.created_at > ?', b, pid, ts)).t;
    await run('update kk_closes set price = ? where branch_id = ? and product_id = ? and price = ? and check_id in (select id from kk_checks where branch_id = ? and closed_at >= ? and closed_at < ?)', to, b, pid, from, b, ts, next || '9999');
    if (!next) await run('update kk_stock set price = ? where branch_id = ? and product_id = ? and price = ?', to, b, pid, from);
  };

  // phiếu nhập: sửa số lượng, giá (số lượng 0 là bỏ dòng) hoặc xóa cả phiếu
  const changeReceipt = async (user, id, edits, note) => {
    const b = await mine(user), r = await q1('select * from kk_receipts where id = ? and branch_id = ?', int(id, 'phiếu', { min: 1 }), b); if (!r) throw bad('Không tìm thấy phiếu', 404);
    return await tx(async () => {
      const rows = await q('select i.*, p.name, p.unit from kk_receipt_items i join kk_products p on p.id = i.product_id where i.receipt_id = ?', r.id), old = new Map();
      for (const x of rows) { const o = old.get(x.product_id); old.set(x.product_id, { qty: r3((o?.qty || 0) + x.qty), price: x.price, name: x.name, unit: x.unit }); }
      const text = list => list.map(x => `${x.name}: ${x.qty} ${x.unit}, giá ${x.price}`).join('; '), after = [];
      for (const e of edits || []) if (!old.has(Number(e.product_id))) throw bad('Chỉ sửa được mặt hàng đã có trong phiếu. Hàng thiếu thì nhập phiếu mới.');
      for (const [pid, o] of old) {
        const e = edits ? edits.find(x => Number(x.product_id) === pid) : { qty: 0 };
        const n = e ? qty(e.qty, `số lượng ${o.name}`, { min: 0 }) : o.qty, price = e && e.price !== undefined && e.price !== '' && edits ? money(e.price) : o.price;
        await shift(b, pid, r.created_at, 'in_qty', r3(n - o.qty)); await reprice(b, pid, r.created_at, o.price, price);
        await run('delete from kk_receipt_items where receipt_id = ? and product_id = ?', r.id, pid);
        if (n > 0) { await run('insert into kk_receipt_items (receipt_id, product_id, qty, price) values (?,?,?,?)', r.id, pid, n, price); after.push({ ...o, qty: n, price }); }
      }
      if (!after.length) await run('delete from kk_receipts where id = ?', r.id); else await run('update kk_receipts set note = ? where id = ?', note ?? r.note, r.id);
      await audit(b, user, `${after.length ? 'Sửa' : 'Xóa'} phiếu nhập ngày ${r.date}${r.code ? ' (bill ' + r.code + ')' : ''}`, text([...old.values()]), text(after));
      return { ok: true };
    });
  };
  R('POST', '/api/receipts/:id/edit', async ({ user, params, body }) => { if (!Array.isArray(body.items)) throw bad('Thiếu danh sách hàng'); return await changeReceipt(user, params.id, body.items, str(body.note, 'ghi chú', 300, false)); });
  R('POST', '/api/receipts/:id/delete', async ({ user, params }) => await changeReceipt(user, params.id, null));

  // sửa số đếm của một ngày đã chốt: xuất dùng ngày đó và tồn đầu của lần kế tiếp tự tính lại
  R('POST', '/api/check/edit', async ({ user, body }) => {
    const b = await mine(user), d = date(body.date, 'ngày'), pid = int(body.product_id, 'hàng', { min: 1 }), n = qty(body.actual, 'số đếm thực tế', { min: 0 });
    const c = await q1("select c.*, k.closed_at, p.name from kk_closes c join kk_checks k on k.id = c.check_id join kk_products p on p.id = c.product_id where c.branch_id = ? and c.date = ? and c.product_id = ?", b, d, pid);
    if (!c) throw bad('Không có số đã chốt của mặt hàng này trong ngày đó', 404);
    return await tx(async () => {
      const delta = r3(n - c.actual_qty); if (!delta) return { ok: true };
      await run('update kk_closes set actual_qty = ?, used_qty = ? where check_id = ? and product_id = ?', n, r3(c.used_qty - delta), c.check_id, pid);
      const nx = await q1('select c.* from kk_closes c join kk_checks k on k.id = c.check_id where c.branch_id = ? and c.product_id = ? and k.closed_at > ? order by k.closed_at limit 1', b, pid, c.closed_at);
      if (nx) await run('update kk_closes set open_qty = ?, used_qty = ? where check_id = ? and product_id = ?', r3(nx.open_qty + delta), r3(nx.used_qty + delta), nx.check_id, pid);
      else { const s = await q1('select * from kk_stock where branch_id = ? and product_id = ?', b, pid); await run('update kk_stock set open_qty = ? where branch_id = ? and product_id = ?', r3(s.open_qty + delta), b, pid); await stockOk(b, pid); }
      await audit(b, user, `Sửa số đếm ngày ${d}: ${c.name}`, String(c.actual_qty), String(n));
      return { ok: true };
    });
  });

  // phiếu hủy: sửa số lượng, lý do hoặc xóa, kể cả phiếu đã duyệt
  const changeWaste = async (user, id, body) => {
    const b = await mine(user), x = await q1('select w.*, p.name, p.unit from kk_waste w join kk_products p on p.id = w.product_id where w.id = ? and w.branch_id = ?', int(id, 'phiếu', { min: 1 }), b); if (!x) throw bad('Không tìm thấy phiếu', 404);
    const n = body ? qty(body.qty, 'số lượng') : 0, reason = body ? str(body.reason, 'lý do', 500) : '';
    return await tx(async () => {
      if (x.status === 'duyet') await shift(b, x.product_id, x.decided_at, 'huy_qty', r3(n - x.qty));
      if (body) await run('update kk_waste set qty = ?, reason = ? where id = ?', n, reason, x.id); else await run('delete from kk_waste where id = ?', x.id);
      await audit(b, user, `${body ? 'Sửa' : 'Xóa'} phiếu hủy: ${x.name}`, `${x.qty} ${x.unit}, ${x.reason}`, body ? `${n} ${x.unit}, ${reason}` : '');
      return { ok: true };
    });
  };
  R('POST', '/api/waste/:id/edit', async ({ user, params, body }) => await changeWaste(user, params.id, body));
  R('POST', '/api/waste/:id/delete', async ({ user, params }) => await changeWaste(user, params.id, null));

  // giá mặc định riêng của chi nhánh cho hàng Kho Tổng (để trống hoặc 0 là về lại giá Kho Tổng)
  R('POST', '/api/products/price', async ({ user, body }) => {
    const b = await mine(user), pid = int(body.product_id, 'hàng', { min: 1 }), p = await visible(b, pid); if (!p || p.branch_id != null) throw bad('Chỉ đặt giá riêng cho hàng Kho Tổng', 400);
    const old = (await q1('select price from kk_branch_price where branch_id = ? and product_id = ?', b, pid))?.price ?? p.price, v = body.price === '' || body.price === null || body.price === undefined ? 0 : money(body.price);
    return await tx(async () => {
      if (v) await run('insert into kk_branch_price (branch_id, product_id, price) values (?,?,?) on conflict(branch_id, product_id) do update set price = excluded.price', b, pid, v); else await run('delete from kk_branch_price where branch_id = ? and product_id = ?', b, pid);
      await run('update kk_stock set price = ? where branch_id = ? and product_id = ? and price = ?', v || p.price, b, pid, old); // tồn đang tính theo giá mặc định cũ thì đổi theo
      await audit(b, user, `Giá mặc định: ${p.name}`, String(old), String(v || p.price));
      return { ok: true };
    });
  });

  R('GET', '/api/audit', async ({ user, req, query }) => { needMgr(user); const ids = await scopeIds(user, req, query), br = await activeBranches();
    return (await q(`select a.*, u.name by_name from kk_audit a left join kk_users u on u.id = a.user_id where a.branch_id in (${inList(ids)}) order by a.id desc limit 200`)).map(x => ({ at: x.at, by: x.by_name || '', branch: br.find(b => b.id === x.branch_id)?.name || '', what: x.what, before: x.before_text, after: x.after_text })); });

  // tồn đầu kỳ: nhập được cả sau khi đã chốt, khi đó chỉ xuất dùng của lần chốt đầu tiên tính lại
  const hasClosed = async b => !!await q1("select 1 from kk_checks where branch_id = ? and status = 'chot'", b);
  const firstClose = async (b, pid) => await q1('select c.* from kk_closes c join kk_checks k on k.id = c.check_id where c.branch_id = ? and c.product_id = ? order by k.closed_at limit 1', b, pid);
  R('GET', '/api/opening', async ({ user, req, query }) => {
    needMgr(user); const b = await checkBranch(user, req, query);
    return { branch_id: b, closed: await hasClosed(b), rows: await q(`select p.id product_id, p.code, p.name, p.unit, p.category, coalesce((select price from kk_branch_price bp where bp.branch_id = ? and bp.product_id = p.id), p.price) default_price, o.qty, o.price, o.updated_at, u.name by_name from kk_products p left join kk_opening o on o.product_id = p.id and o.branch_id = ? left join kk_users u on u.id = o.user_id where p.active = 1 and (p.branch_id is null or p.branch_id = ?) order by ${PORD}`, b, b, b) };
  });
  R('POST', '/api/opening', async ({ user, body }) => { // lưu từng phần: chỉ gửi dòng đã đổi; để trống số lượng là bỏ dòng đó
    const b = await mine(user), items = Array.isArray(body.items) ? body.items : []; if (items.length > 1000) throw bad('Quá nhiều dòng');
    const blank = v => v === '' || v === null || v === undefined;
    return await tx(async () => { let saved = 0, cleared = 0; const closed = await hasClosed(b);
      for (const i of items) {
        const pid = int(i.product_id, 'hàng', { min: 1 }), p = await visible(b, pid); if (!p) throw bad('Có mặt hàng không tồn tại', 404);
        const s = await q1('select * from kk_stock where branch_id = ? and product_id = ?', b, pid), o = await q1('select * from kk_opening where branch_id = ? and product_id = ?', b, pid);
        if (blank(i.qty)) {
          if (!blank(i.price)) throw bad(`${p.name}: có giá vốn nhưng chưa nhập số lượng`);
          if (closed) throw bad(`${p.name}: đã chốt kiểm kho nên không bỏ dòng được. Đầu kỳ không có hàng thì nhập 0.`, 409);
          await run('delete from kk_opening where branch_id = ? and product_id = ?', b, pid);
          if (s) { await run('update kk_stock set open_qty = 0 where branch_id = ? and product_id = ?', b, pid);
            if (!s.in_qty && !s.huy_qty && !await q1("select 1 from kk_waste where branch_id = ? and product_id = ? and status = 'cho'", b, pid)) await run('delete from kk_stock where branch_id = ? and product_id = ?', b, pid); }
          cleared++; continue;
        }
        const n = qty(i.qty, `số lượng ${p.name}`, { min: 0 }), price = blank(i.price) ? 0 : money(i.price), first = await firstClose(b, pid);
        await run('insert into kk_opening (branch_id, product_id, qty, price, user_id, updated_at) values (?,?,?,?,?,?) on conflict(branch_id, product_id) do update set qty = excluded.qty, price = excluded.price, user_id = excluded.user_id, updated_at = excluded.updated_at', b, pid, n, price, user.id, now().toISOString());
        const def = (await q1('select price from kk_branch_price where branch_id = ? and product_id = ?', b, pid))?.price ?? p.price;
        if (first) { // đã qua lần chốt đầu: sửa lần chốt đó, tồn hiện tại không đổi
          await run('update kk_closes set open_qty = ?, used_qty = ? where check_id = ? and product_id = ?', n, r3(first.used_qty + n - first.open_qty), first.check_id, pid);
          if (price) await reprice(b, pid, '', first.price, price);
          await audit(b, user, `Sửa tồn đầu kỳ: ${p.name}`, `${first.open_qty} ${p.unit}, giá ${first.price}`, `${n} ${p.unit}, giá ${price || first.price}`);
        } else {
          const np = price || (s?.in_qty ? s.price : def) || 0; // giá trống: giữ giá đã nhập hàng, chưa có thì giá mặc định
          if (s) await run('update kk_stock set open_qty = ?, price = ? where branch_id = ? and product_id = ?', n, np, b, pid);
          else await run('insert into kk_stock (branch_id, product_id, open_qty, price) values (?,?,?,?)', b, pid, n, np);
          await stockOk(b, pid);
          if (o) await audit(b, user, `Sửa tồn đầu kỳ: ${p.name}`, `${o.qty} ${p.unit}`, `${n} ${p.unit}`);
        }
        saved++;
      }
      return { ok: true, saved, cleared }; });
  });

  // kiểm kho cuối ngày
  const checkBranch = async (user, req, query) => { if (user.branch_id) return user.branch_id; const ids = await scopeIds(user, req, query); if (ids.length !== 1) throw bad('Hãy chọn một chi nhánh để xem'); return ids[0]; };
  R('GET', '/api/check', async ({ user, req, query }) => await checkView(user, await checkBranch(user, req, query), query.date ? date(query.date) : todayStr()));
  R('GET', '/api/check/history', async ({ user, req, query }) => { needMgr(user); const ids = await scopeIds(user, req, query), br = await activeBranches();
    return (await q(`select c.id, c.branch_id, c.date, c.closed_at, coalesce(sum(l.used_qty * l.price), 0) used_value, count(l.product_id) items from kk_checks c left join kk_closes l on l.check_id = c.id where c.branch_id in (${inList(ids)}) and c.status = 'chot' group by c.id order by c.date desc, c.id desc limit 60`)).map(r => ({ ...r, used_value: Math.round(r.used_value), branch: br.find(b => b.id === r.branch_id)?.name || '' })); });
  R('POST', '/api/check/save', async ({ user, body }) => {
    const b = await writeBranch(user), t = todayStr(); let ck = await checkOf(b, t); if (ck?.status === 'chot') throw bad('Hôm nay đã chốt kiểm kho', 409);
    const lines = Array.isArray(body.lines) ? body.lines : [];
    return await tx(async () => { if (!ck) ck = { id: Number((await run('insert into kk_checks (branch_id, date) values (?,?)', b, t)).lastInsertRowid) };
      for (const l of lines) { const pid = int(l.product_id, 'hàng', { min: 1 }); if (!await q1('select 1 from kk_stock where branch_id = ? and product_id = ?', b, pid)) throw bad('Có mặt hàng chưa có trong kho', 404);
        if (l.actual === null || l.actual === '' || l.actual === undefined) await run('delete from kk_check_lines where check_id = ? and product_id = ?', ck.id, pid);
        else await run('insert into kk_check_lines (check_id, product_id, actual) values (?,?,?) on conflict(check_id, product_id) do update set actual = excluded.actual', ck.id, pid, qty(l.actual, 'số đếm thực tế', { min: 0 })); }
      return { ok: true }; });
  });
  R('POST', '/api/check/close', async ({ user }) => {
    const b = await writeBranch(user), t = todayStr(), ck = await checkOf(b, t); if (ck?.status === 'chot') throw bad('Hôm nay đã chốt kiểm kho', 409);
    const rows = await q('select s.*, p.price pprice from kk_stock s join kk_products p on p.id = s.product_id where s.branch_id = ? and p.active = 1', b); if (!rows.length) throw bad('Kho chưa có hàng nào để kiểm');
    const draft = new Map(ck ? (await q('select product_id, actual from kk_check_lines where check_id = ?', ck.id)).map(r => [r.product_id, r.actual]) : []), miss = rows.filter(r => !draft.has(r.product_id));
    if (miss.length) throw bad(`Còn ${miss.length} mặt hàng chưa nhập số đếm. Hàng hết thì nhập 0.`);
    await tx(async () => {
      for (const r of rows) { const act = draft.get(r.product_id), pr = priceOf(r);
        await run('insert into kk_closes (check_id, branch_id, date, product_id, open_qty, in_qty, huy_qty, actual_qty, used_qty, price) values (?,?,?,?,?,?,?,?,?,?)', ck.id, b, t, r.product_id, r.open_qty, r.in_qty, r.huy_qty, act, r3(avail(r) - act), pr);
        await run('update kk_stock set open_qty = ?, in_qty = 0, huy_qty = 0, price = ? where branch_id = ? and product_id = ?', act, pr, b, r.product_id); }
      await run("update kk_checks set status = 'chot', closed_by = ?, closed_at = ? where id = ?", user.id, now().toISOString(), ck.id);
    });
    return { ok: true, low: isMgr(user) ? await lowItems([b]) : [] }; // báo ngay những hàng dưới tồn min sau khi chốt
  });
  R('POST', '/api/check/reopen', async ({ user }) => { // mở lại chỉ khi là phiếu chốt gần nhất và chưa có nhập/hủy nào phát sinh sau đó
    needMgr(user); const b = await writeBranch(user), ck = await q1("select * from kk_checks where branch_id = ? and status = 'chot' order by date desc, id desc limit 1", b); if (!ck) throw bad('Chưa có phiếu nào đã chốt');
    if (await q1('select 1 from kk_receipts where branch_id = ? and created_at > ?', b, ck.closed_at) || await q1("select 1 from kk_waste where branch_id = ? and status = 'duyet' and decided_at > ?", b, ck.closed_at)) throw bad('Đã có nhập hàng hoặc duyệt hủy sau khi chốt nên không mở lại được', 409);
    return await tx(async () => { for (const c of await q('select * from kk_closes where check_id = ?', ck.id)) await run('update kk_stock set open_qty = ?, in_qty = ?, huy_qty = ? where branch_id = ? and product_id = ?', c.open_qty, c.in_qty, c.huy_qty, b, c.product_id);
      await run('delete from kk_closes where check_id = ?', ck.id); await run("update kk_checks set status = 'mo', closed_by = null, closed_at = null where id = ?", ck.id); return { ok: true, date: ck.date }; });
  });

  // báo cáo xuất dùng (chỉ quản lý, leader, tổng)
  R('GET', '/api/report/usage', async ({ user, req, query }) => {
    needMgr(user); const ids = await scopeIds(user, req, query), from = date(query.from, 'từ ngày'), to = date(query.to, 'đến ngày'); if (from > to) throw bad('Khoảng ngày không hợp lệ');
    const br = await activeBranches(), rows = await q(`select c.branch_id, c.product_id, p.code, p.name, p.unit, sum(c.used_qty) used, sum(c.used_qty * c.price) value, sum(c.in_qty) nhap, sum(c.huy_qty) huy from kk_closes c join kk_products p on p.id = c.product_id where c.branch_id in (${inList(ids)}) and c.date between ? and ? group by c.branch_id, c.product_id, p.code, p.name, p.unit order by value desc`, from, to);
    const days = await q(`select date, branch_id, sum(used_qty * price) value from kk_closes where branch_id in (${inList(ids)}) and date between ? and ? group by date, branch_id order by date`, from, to);
    const waste = await q(`select branch_id, sum(qty * price) value, count(*) n from kk_waste where branch_id in (${inList(ids)}) and status = 'duyet' and substr(decided_at, 1, 10) between ? and ? group by branch_id`, from, to);
    return { from, to, rows: rows.map(r => ({ ...r, used: r3(r.used), nhap: r3(r.nhap), huy: r3(r.huy), value: Math.round(r.value), branch: br.find(b => b.id === r.branch_id)?.name || '' })),
      days: days.map(d => ({ ...d, value: Math.round(d.value) })), total: Math.round(rows.reduce((s, r) => s + r.value, 0)), waste: waste.map(w => ({ ...w, value: Math.round(w.value) })) };
  });

  // báo hủy hàng
  const wasteOut = (w, mgr, br) => ({ id: w.id, branch_id: w.branch_id, branch: br.find(b => b.id === w.branch_id)?.name || '', product: w.pname, code: w.pcode, unit: w.unit, qty: w.qty, reason: w.reason, status: w.status, solution: w.solution, solution_label: SOLUTIONS[w.solution] || '', response: w.response,
    by: w.by_name || '', created_at: w.created_at, decided_by: w.dec_name || '', decided_at: w.decided_at, ...(mgr ? { value: Math.round(w.qty * (w.price || w.pprice || 0)) } : {}) });
  R('GET', '/api/waste', async ({ user, req, query }) => {
    const ids = await scopeIds(user, req, query), mgr = isMgr(user), br = await activeBranches(), st = ['cho', 'duyet', 'tu_choi'].includes(query.status) ? query.status : '';
    return (await q(`select w.*, p.name pname, p.code pcode, p.unit, p.price pprice, u.name by_name, d.name dec_name from kk_waste w join kk_products p on p.id = w.product_id left join kk_users u on u.id = w.created_by left join kk_users d on d.id = w.decided_by where w.branch_id in (${inList(ids)}) ${st ? 'and w.status = ?' : ''} order by (w.status = 'cho') desc, w.id desc limit 200`, ...(st ? [st] : []))).map(w => wasteOut(w, mgr, br));
  });
  R('POST', '/api/waste', async ({ user, body }) => {
    const b = await writeBranch(user), pid = int(body.product_id, 'hàng', { min: 1 }); if (!await q1('select 1 from kk_stock where branch_id = ? and product_id = ?', b, pid)) throw bad('Mặt hàng này chưa có trong kho', 404);
    return { id: Number((await run('insert into kk_waste (branch_id, product_id, qty, reason, created_by, created_at) values (?,?,?,?,?,?)', b, pid, qty(body.qty, 'số lượng'), str(body.reason, 'lý do', 500), user.id, now().toISOString())).lastInsertRowid) };
  });
  R('POST', '/api/waste/:id/decide', async ({ user, params, body }) => {
    needMgr(user); const b = await writeBranch(user), w = await q1('select * from kk_waste where id = ? and branch_id = ?', int(params.id, 'phiếu', { min: 1 }), b); if (!w) throw bad('Không tìm thấy phiếu', 404); if (w.status !== 'cho') throw bad('Phiếu đã được xử lý rồi', 409);
    const ok = body.decision === 'duyet'; if (!ok && body.decision !== 'tu_choi') throw bad('Quyết định không hợp lệ');
    const solution = ok ? (SOLUTIONS[body.solution] ? body.solution : (() => { throw bad('Hãy chọn phương án xử lý'); })()) : '', response = str(body.response, ok ? 'ghi chú' : 'lý do từ chối', 500, !ok);
    return await tx(async () => { const s = await q1('select s.*, p.price pprice from kk_stock s join kk_products p on p.id = s.product_id where s.branch_id = ? and s.product_id = ?', b, w.product_id);
      if (ok) { if (!s || avail(s) < w.qty) throw bad(`Tồn kho chỉ còn ${s ? avail(s) : 0}, ít hơn số lượng hủy`, 409); await run('update kk_stock set huy_qty = huy_qty + ? where branch_id = ? and product_id = ?', w.qty, b, w.product_id); }
      await run('update kk_waste set status = ?, solution = ?, response = ?, price = ?, decided_by = ?, decided_at = ? where id = ?', ok ? 'duyet' : 'tu_choi', solution, response, s ? priceOf(s) : 0, user.id, now().toISOString(), w.id); return { ok: true }; });
  });

  // ---------- nhận chi nhánh + tài khoản + hàng từ KẺNG BBQ TỔNG / Kho Tổng ----------
  async function sync(body) {
    const branches = (Array.isArray(body.branches) ? body.branches : []).map(b => ({ id: int(b.id, 'chi nhánh', { min: 1 }), name: str(b.name, 'tên chi nhánh', 80), address: str(b.address, 'địa chỉ', 200, false), active: b.active !== false ? 1 : 0 })), a = body.account;
    await tx(async () => {
      for (const b of branches) await run('insert into kk_branches (id, name, address, active) values (?,?,?,?) on conflict(id) do update set name = excluded.name, address = excluded.address, active = excluded.active', b.id, b.name, b.address, b.active);
      if (a) {
        const username = str(a.username, 'tên đăng nhập', 30).toLowerCase(); if (!USERNAME.test(username)) throw bad('Tên đăng nhập 3 đến 30 ký tự, chỉ gồm chữ không dấu, số, . _ -');
        const bid = a.branch_id ? int(a.branch_id, 'chi nhánh', { min: 1 }) : null; if (bid && !await q1('select 1 from kk_branches where id = ?', bid)) throw bad('Chi nhánh chưa có ở KIỂM KHO CN');
        const role = ROLES.includes(a.role) ? a.role : 'nhanvien'; if (!bid && role !== 'quanly') throw bad('Leader và nhân viên phải thuộc một chi nhánh');
        const name = str(a.name, 'họ tên', 80), old = await q1('select * from kk_users where username = ?', username), active = a.active === false ? 0 : 1;
        if (old) {
          await run('update kk_users set name = ?, branch_id = ?, role = ?, active = ? where id = ?', name, bid, role, active, old.id);
          if (a.password) { if (String(a.password).length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); await run('update kk_users set pass = ? where id = ?', await hashPw(String(a.password)), old.id); }
          if (!active || a.password) await run('delete from kk_sessions where user_id = ?', old.id);
        } else { if (String(a.password ?? '').length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); await run('insert into kk_users (username, name, role, pass, branch_id, active) values (?,?,?,?,?,?)', username, name, role, await hashPw(String(a.password)), bid, active); }
      }
    });
    return { ok: true };
  }
  // Kho Tổng đẩy danh sách sản phẩm (đồng bộ một chiều): thêm mới hoặc cập nhật tên, đơn vị, giá theo mã hàng.
  async function syncProducts(body) {
    const list = Array.isArray(body.products) ? body.products : []; if (list.length > 5000) throw bad('Quá nhiều sản phẩm một lần gửi');
    return await tx(async () => { for (const c of Array.isArray(body.categories) ? body.categories : []) await run('insert into kk_categories (name, sort_order) values (?,?) on conflict(name) do update set sort_order = excluded.sort_order', str(c.name, 'phân loại', 40), int(c.sort_order, 'thứ tự', { min: 0, max: 9999 }));
      for (const p of list) { const code = str(p.code, 'mã hàng', 40).toUpperCase(), name = str(p.name, 'tên hàng', 120), unit = str(p.unit, 'đơn vị', 20), price = money(p.price), active = p.active === false ? 0 : 1, category = str(p.category, 'phân loại', 40, false), so = int(p.sort_order ?? 0, 'thứ tự', { min: 0, max: 99999 }), barcode = str(p.barcode, 'mã vạch', 40, false), market = p.market_price ? 1 : 0;
      const old = await q1('select id from kk_products where branch_id is null and code = ?', code);
      if (old) await run('update kk_products set name = ?, unit = ?, price = ?, active = ?, source = ?, category = ?, sort_order = ?, barcode = ?, market = ? where id = ?', name, unit, price, active, 'tong', category, so, barcode, market, old.id);
      else await run("insert into kk_products (branch_id, code, name, unit, price, source, active, category, sort_order, barcode, market) values (null,?,?,?,?,'tong',?,?,?,?,?)", code, name, unit, price, active, category, so, barcode, market); } return { ok: true, count: list.length }; });
  }

  // ---------- Cloudflare: mỗi yêu cầu gọi handle(request, { db, assets }) ----------
  const json = (status, data, headers = {}) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
  const secretOk = (request, what) => { if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET cho KIỂM KHO CN', 503); if (!sameSecret(request.headers.get('x-sync-secret'), syncSecret)) throw bad('Khóa bí mật không đúng', 403); };
  const readBody = async (request, max = 100e3) => {
    const text = await request.text(); if (text.length > max) throw bad('Dữ liệu quá lớn', 413);
    try { return text ? JSON.parse(text) : {}; } catch { throw bad('Dữ liệu gửi lên không đúng dạng'); }
  };
  async function handle(request, { db, assets }) {
    return als.run({ db }, async () => {
      const url = new URL(request.url), P = url.pathname, M = request.method, secure = url.protocol === 'https:' ? '; Secure' : '';
      try {
        if (P === '/sso' && M === 'GET') { // KẺNG BBQ TỔNG: đăng nhập một lần bằng mã 30 giây ký SYNC_SECRET; không có tên tài khoản trong mã thì vào bằng tài khoản quản lý chuỗi
          try {
            const p = await verifySsoWeb(url.searchParams.get('code'), syncSecret, 'kiemkho');
            const u = p.a ? await q1("select * from kk_users where username = ? and active = 1", p.a) : await q1("select * from kk_users where branch_id is null and role = 'quanly' and active = 1 order by (username = 'admin') desc, id limit 1");
            if (!u) throw Object.assign(new Error('Trang này chưa có tài khoản quản lý chuỗi'), { status: 403 });
            const token = crypto.randomBytes(24).toString('hex'); await run('insert into kk_sessions values (?, ?, ?)', token, u.id, now().toISOString());
            return new Response(null, { status: 302, headers: { Location: '/', 'Set-Cookie': `sid_kk=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`, 'Cache-Control': 'no-store' } });
          } catch (e) { return new Response(ssoFail(e.status ? e.message : 'Lỗi máy chủ'), { status: e.status || 500, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }); }
        }
        if ((P === '/internal/sync' || P === '/internal/products') && M === 'POST') { secretOk(request); return json(200, P === '/internal/sync' ? await sync(await readBody(request)) : await syncProducts(await readBody(request, 2e6))); }
        if (P === '/internal/summary' && M === 'GET') { // Dashboard Tổng đọc số liệu tổng hợp (chỉ đọc)
          secretOk(request);
          return json(200, await kkSummary(q, { today: todayStr(), days: Math.min(Math.max(Number(url.searchParams.get('days')) || 7, 1), 90), branch: Number(url.searchParams.get('branch')) || 0 }));
        }
        if (!P.startsWith('/api/')) return assets ? assets(request) : new Response('Không tìm thấy', { status: 404 });
        const route = routes.map(r => r.method === M && { r, m: r.re.exec(P) }).find(x => x && x.m);
        if (!route) throw bad('Không tìm thấy', 404);
        let body = {};
        if (M === 'POST') { body = await readBody(request); const origin = request.headers.get('origin'); if (origin && new URL(origin).host !== url.host) throw bad('Nguồn gửi không hợp lệ', 403); }
        const req = { headers: Object.fromEntries(request.headers) }, user = await userFrom(req);
        if (!route.r.open && !user) throw bad('Vui lòng đăng nhập', 401);
        const hdr = new Headers(), res = { setHeader: (k, v) => hdr.append(k, v) };
        const out = await route.r.fn({ req, user, body, query: Object.fromEntries(url.searchParams), params: route.m.groups || {} }, res);
        const h = new Headers({ 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' }); for (const c of hdr.getSetCookie()) h.append('Set-Cookie', c + secure);
        return new Response(JSON.stringify(out ?? { ok: true }), { status: 200, headers: h });
      } catch (e) {
        if (e instanceof HttpError) return json(e.status, { error: e.message });
        console.error(e); return json(500, { error: 'Lỗi máy chủ', code: String(e?.code ?? e?.name ?? '').slice(0, 40) });
      }
    });
  }
  return { handle, tools, withDb: (db, fn) => als.run({ db }, fn) };
}

