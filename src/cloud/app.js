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
import { edgeCacheJson } from './pg.js';
import { signSession, verifySession, persistRevoke, syncRevocations, cookieStr } from './session-cookie.js';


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

export function createApp({ demo = false, syncSecret = '', sessionSecret = '', khoUrl = '', fetchFn = null, directPg = false } = {}) {
  const scSecret = sessionSecret || syncSecret;
  const SC_SCOPE = 'kk';
  const doFetch = fetchFn || fetch;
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
  const slimUser = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, branch_id: u.branch_id ?? null });
  const userFrom = async (req, { forceDb = false, hdr = null } = {}) => {
    const ck = parseCookie(req.headers.cookie), t = ck.sid_kk, sc = ck.sc_kk;
    if (!t) return null;
    if (!forceDb && scSecret && sc) {
      const st = als.getStore();
      await syncRevocations(cur(), SC_SCOPE, { request: st?.request, waitUntil: st?.waitUntil });
      const cached = await verifySession(scSecret, SC_SCOPE, t, sc);
      if (cached) return cached;
    }
    const u = await q1('select u.* from kk_sessions s join kk_users u on u.id = s.user_id where s.token = ? and u.active = 1', t);
    if (u && scSecret && hdr) {
      const sv = await signSession(scSecret, SC_SCOPE, t, slimUser(u), 180);
      if (sv) {
        hdr.append('Set-Cookie', `sid_kk=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}`);
        hdr.append('Set-Cookie', cookieStr('sc_kk', sv, { maxAge: 180 }));
      }
    } else if (!u && sc && hdr) {
      hdr.append('Set-Cookie', cookieStr('sc_kk', '', { maxAge: 0 }));
    }
    return u;
  };
  const pub = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, branch_id: u.branch_id ?? null });
  const activeBranches = async () => await q('select id, name, address from kk_branches where active = 1 order by id');
  const isChain = u => !u.branch_id && u.role === 'quanly';
  const isMgr = u => u.role !== 'nhanvien'; // quản lý, leader và tổng: xem giá, báo cáo, duyệt
  const needMgr = u => { if (!isMgr(u)) throw bad('Chỉ quản lý và leader được làm việc này', 403); };
  const scopeFrom = (branches, user, req, query) => {
    const all = branches.map(b => b.id); if (user.branch_id) return all.includes(user.branch_id) ? [user.branch_id] : [];
    const pick = String(req.headers['x-branch'] || query.branch || 'all'); if (pick === 'all') return all;
    const id = Number(pick); if (!all.includes(id)) throw bad('Chi nhánh không hợp lệ'); return [id];
  };
  const scopeIds = async (user, req, query) => scopeFrom(await activeBranches(), user, req, query);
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
  // Hàng đang dưới tồn min (LEFT JOIN kk_stock + kk_buy_plan thay cho 2 correlated subquery gây seq scan). Hàng chưa từng nhập coi như tồn 0.
  async function lowItems(ids, preBr = null) {
    const [br, rows] = await Promise.all([
      preBr ? Promise.resolve(preBr) : activeBranches(),
      q(`select m.branch_id, m.product_id, m.min_qty, p.code, p.name, p.unit, p.category, p.branch_id pb,
          (s.open_qty + s.in_qty - s.huy_qty) as cur, bp.qty as plan
        from kk_min_stock m
        join kk_products p on p.id = m.product_id
        left join kk_stock s on s.branch_id = m.branch_id and s.product_id = m.product_id
        left join kk_buy_plan bp on bp.branch_id = m.branch_id and bp.product_id = m.product_id
        left join kk_categories c on c.name = p.category
        where m.branch_id in (${inList(ids)}) and m.min_qty > 0 and p.active = 1
        order by coalesce(c.sort_order, 9999), p.category, p.sort_order, p.name, m.branch_id`),
    ]);
    const brMap = new Map(br.map(b => [b.id, b.name]));
    return rows
      .map(r => ({ branch_id: r.branch_id, branch: brMap.get(r.branch_id) || '', product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, source: r.pb == null ? 'tong' : 'cn', qty: r3(r.cur ?? 0), min: r.min_qty, plan: r.plan ?? null }))
      .filter(r => r.qty < r.min);
  }
  async function stockRows(ids, mgr) {
    const rows = await q(`select s.*, p.code, p.name, p.unit, p.category, p.price pprice, coalesce(m.min_qty, 0) as min_qty
      from kk_stock s
      join kk_products p on p.id = s.product_id
      left join kk_min_stock m on m.branch_id = s.branch_id and m.product_id = s.product_id
      left join kk_categories c on c.name = p.category
      where s.branch_id in (${inList(ids)}) and p.active = 1
      order by coalesce(c.sort_order, 9999), p.category, p.sort_order, p.name, s.branch_id`);
    return rows.map(r => { const qn = avail(r), mn = r.min_qty || 0; return { branch_id: r.branch_id, product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, qty: qn, min: mn, low: mn > 0 && qn < mn, ...(mgr ? { price: priceOf(r), value: Math.round(qn * priceOf(r)), no_price: !priceOf(r) } : {}) }; });
  }

  // ---------- phiếu nhập ----------
  async function addReceipt(b, user, { source, code = '', note = '', items }) {
    // Gom dòng trùng product_id trước khi upsert kk_stock (tránh lỗi PG 21000).
    const aggMap = new Map();
    for (const it of items) {
      const prev = aggMap.get(it.product_id);
      if (prev) { prev.qty = r3(prev.qty + it.qty); if (it.price > 0) prev.price = it.price; }
      else aggMap.set(it.product_id, { product_id: it.product_id, qty: it.qty, price: it.price || 0 });
    }
    const agg = [...aggMap.values()];
    const rawPids = items.map(i => i.product_id), rawQtys = items.map(i => i.qty), rawPrices = items.map(i => i.price || 0);
    const aggPids = agg.map(i => i.product_id), aggQtys = agg.map(i => i.qty), aggPrices = agg.map(i => i.price || 0);
    let row;
    try {
      row = await q1(`with ins as (
          insert into kk_receipts (branch_id, date, source, code, note, user_id, created_at)
          values (?,?,?,?,?,?,?) on conflict do nothing returning id
        ),
        del_plan as (
          delete from kk_buy_plan where branch_id = ? and product_id = any(?::int[]) and exists (select 1 from ins)
        ),
        ins_items as (
          insert into kk_receipt_items (receipt_id, product_id, qty, price)
          select (select id from ins), u.pid, u.q, u.pr
          from unnest(?::int[], ?::double precision[], ?::bigint[]) as u(pid, q, pr)
          where exists (select 1 from ins)
        ),
        agg as (
          select u.pid, u.q, u.pr, coalesce(bp.price, x.price, 0) as def_pr
          from unnest(?::int[], ?::double precision[], ?::bigint[]) as u(pid, q, pr)
          join kk_products x on x.id = u.pid
          left join kk_branch_price bp on bp.branch_id = ? and bp.product_id = u.pid
          where exists (select 1 from ins)
        ),
        upd_stock as (
          update kk_stock s
          set in_qty = s.in_qty + a.q,
              price = case when a.pr > 0 then a.pr when s.price > 0 then s.price else a.def_pr end
          from agg a where s.branch_id = ? and s.product_id = a.pid
          returning s.product_id
        ),
        ins_stock as (
          insert into kk_stock (branch_id, product_id, in_qty, price)
          select ?, a.pid, a.q, case when a.pr > 0 then a.pr else a.def_pr end
          from agg a where not exists (select 1 from upd_stock u where u.product_id = a.pid)
          on conflict (branch_id, product_id) do update
          set in_qty = kk_stock.in_qty + excluded.in_qty,
              price = case when excluded.price > 0 then excluded.price else kk_stock.price end
        )
        select id from ins`,
        b, todayStr(), source, code, note, user.id, now().toISOString(),
        b, aggPids,
        rawPids, rawQtys, rawPrices,
        aggPids, aggQtys, aggPrices, b,
        b, b);
    } catch (e) {
      if (e?.code === '23505') throw bad(`Phiếu ${code} đã nhập kho rồi`, 409);
      throw e;
    }
    if (!row?.id) throw bad(`Phiếu ${code} đã nhập kho rồi`, 409);
    return Number(row.id);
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

  // ---------- chốt bù ngày cũ ----------
  // Ngày quên chốt: quản lý, leader, tổng chốt bù được nếu là ngày sau lần chốt gần nhất, trong 14 ngày. Phải chốt từ ngày cũ nhất trước.
  const lastClosedDate = async b => (await q1("select max(date) d from kk_checks where branch_id = ? and status = 'chot'", b)).d;
  const missedDays = async b => { const t = todayStr(), last = await lastClosedDate(b), out = []; if (!last) return out; for (let i = 1; i <= 14; i++) { const d = addDays(t, -i); if (d <= last) break; out.unshift(d); } return out; };
  const requireMissed = async (user, b, d) => {
    needMgr(user); const days = await missedDays(b);
    if (!days.includes(d)) throw bad('Ngày này không chốt bù được (đã chốt, quá 14 ngày, hoặc đã có ngày mới hơn được chốt)', 409);
    if (d !== days[0]) throw bad(`Hãy chốt bù ngày cũ nhất (${days[0]}) trước`, 409);
  };
  const endOfDay = d => new Date(d + 'T23:59:59+07:00').toISOString(); // chốt bù: mốc chốt là cuối ngày đó để phiếu nhập/hủy sau đó tính cho ngày sau
  // Sổ sách tại cuối ngày d: bỏ phần nhập/hủy phát sinh sau ngày d (chỉ khác hôm nay khi chốt bù). in_after/huy_after là phần giữ lại cho kỳ sau.
  async function bookRows(b, d) {
    if (d === todayStr()) return await q(`select s.*, p.code, p.name, p.unit, p.category, p.price pprice, 0 in_after, 0 huy_after from kk_stock s join kk_products p on p.id = s.product_id where s.branch_id = ? and p.active = 1 order by ${PORD}`, b);
    const rows = await q(`select s.*, p.code, p.name, p.unit, p.category, p.price pprice,
        coalesce((select sum(i.qty) from kk_receipt_items i join kk_receipts r on r.id = i.receipt_id where r.branch_id = s.branch_id and i.product_id = s.product_id and r.date > ?), 0) in_after,
        coalesce((select sum(w.qty) from kk_waste w where w.branch_id = s.branch_id and w.product_id = s.product_id and w.status = 'duyet' and to_char(w.decided_at::timestamptz at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') > ?), 0) huy_after
      from kk_stock s join kk_products p on p.id = s.product_id where s.branch_id = ? and p.active = 1 order by ${PORD}`, d, d, b);
    return rows.map(r => ({ ...r, in_qty: r3(r.in_qty - r.in_after), huy_qty: r3(r.huy_qty - r.huy_after) })).filter(r => r.open_qty || r.in_qty || r.huy_qty); // hàng mới phát sinh sau ngày d không thuộc phiếu này
  }
  // Ngày d là hôm nay thì cần quyền ghi của chi nhánh; ngày cũ thì quản lý/leader/tổng (tổng chọn chi nhánh ở thanh trên)
  const mgrBranch = async (user, req) => { needMgr(user); return user.branch_id ? await writeBranch(user) : await checkBranch(user, req, {}); }; // quản lý/leader: chi nhánh của mình; tổng: chi nhánh đang chọn
  const dayBranch = async (user, req, d) => { if (d === todayStr()) return await writeBranch(user); const b = await mgrBranch(user, req); await requireMissed(user, b, d); return b; };

  const dayOf = async (user, req, body) => { const t = body.date ? date(body.date) : todayStr(); return [t, await dayBranch(user, req, t)]; }; // ngày thao tác (mặc định hôm nay) và chi nhánh
  // ---------- phiếu kiểm kho cuối ngày ----------
  const checkOf = async (b, d) => await q1('select * from kk_checks where branch_id = ? and date = ?', b, d);
  async function checkView(user, b, d) {
    const mgr = isMgr(user), ck = await checkOf(b, d), done = ck?.status === 'chot';
    if (done) {
      const [rows, closer] = await Promise.all([
        q(`select c.*, p.code, p.name, p.unit, p.category from kk_closes c join kk_products p on p.id = c.product_id where c.check_id = ? order by ${PORD}`, ck.id),
        ck.closed_by ? q1('select name from kk_users where id = ?', ck.closed_by) : Promise.resolve(null),
      ]);
      return { date: d, branch_id: b, status: 'chot', closed_at: ck.closed_at, closed_by: closer?.name || '',
        lines: rows.map(r => ({ product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, actual: r.actual_qty, ...(mgr ? { open: r.open_qty, in: r.in_qty, huy: r.huy_qty, book: r3(r.open_qty + r.in_qty - r.huy_qty), used: r.used_qty, price: r.price, used_value: Math.round(r.used_qty * r.price) } : {}) })) };
    }
    if (d !== todayStr()) await requireMissed(user, b, d); // ngày cũ: chỉ quản lý, leader, tổng và chỉ ngày chưa chốt
    const [draftRows, rows, mins] = await Promise.all([
      ck ? q('select product_id, actual from kk_check_lines where check_id = ?', ck.id) : Promise.resolve([]),
      bookRows(b, d),
      minMap([b]),
    ]);
    const draft = new Map(draftRows.map(r => [r.product_id, r.actual]));
    return { date: d, branch_id: b, status: 'mo', retro: d !== todayStr(), lines: rows.map(r => ({ product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, min: mins.get(b + ':' + r.product_id) || 0, actual: draft.get(r.product_id) ?? null, ...(mgr ? { book: avail(r) } : {}) })) }; // nhân viên kiểm "mù": không thấy sổ sách nên không suy ra được lượng xuất dùng
  }

  // ---------- API ----------
  const exactRoutes = new Map(), paramRoutes = [];
  const R = (method, pattern, fn, open = false) => {
    const item = { method, fn, open };
    if (pattern.includes(':')) paramRoutes.push({ ...item, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$') });
    else exactRoutes.set(method + ' ' + pattern, item);
  };
  const kkHint = () => (demo ? 'Tài khoản demo: admin (TỔNG, xem tất cả chi nhánh), ql1 (quản lý Q1), lead1 (leader Q1), nv1 (nhân viên Q1), ql2, nv2 (Quận 3) · Mật khẩu: demo1234' : '');
  const kkMe = async user => ({ user: pub(user), chain: isChain(user), mgr: isMgr(user), demo, branches: user.branch_id ? (await activeBranches()).filter(b => b.id === user.branch_id) : await activeBranches() });
  R('GET', '/api/auth/hint', () => ({ hint: kkHint() }), true);
  R('GET', '/api/auth/session', async ({ user }) => (user ? { authenticated: true, ...(await kkMe(user)) } : { authenticated: false, user: null, hint: kkHint() }), true);
  R('POST', '/api/auth/login', async ({ body }, res) => {
    const u = await q1('select * from kk_users where username = ?', String(body.username ?? '').trim().toLowerCase());
    if (!u || !u.active || !await checkPw(String(body.password ?? ''), u.pass)) throw bad('Sai tên đăng nhập hoặc mật khẩu', 401);
    const token = crypto.randomBytes(24).toString('hex'); await run('insert into kk_sessions values (?, ?, ?)', token, u.id, now().toISOString());
    res.setHeader('Set-Cookie', `sid_kk=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}`);
    if (scSecret) {
      const sv = await signSession(scSecret, SC_SCOPE, token, slimUser(u), 180);
      if (sv) res.setHeader('Set-Cookie', cookieStr('sc_kk', sv, { maxAge: 180 }));
    }
    return { ok: true };
  }, true);
  R('POST', '/api/auth/logout', async ({ req }, res) => {
    const t = parseCookie(req.headers.cookie).sid_kk;
    if (t) {
      const row = await q1('delete from kk_sessions where token = ? returning user_id', t);
      if (row?.user_id) await persistRevoke(cur(), SC_SCOPE, row.user_id);
    }
    res.setHeader('Set-Cookie', 'sid_kk=; HttpOnly; Path=/; Max-Age=0');
    res.setHeader('Set-Cookie', cookieStr('sc_kk', '', { maxAge: 0 }));
    return { ok: true };
  }, true);
  R('GET', '/api/auth/me', async ({ user }) => kkMe(user));
  R('POST', '/api/auth/password', async ({ req, user, body }, res) => {
    if (!await checkPw(String(body.old_password ?? ''), user.pass)) throw bad('Mật khẩu hiện tại không đúng', 403); const n = String(body.new_password ?? ''); if (n.length < 6) throw bad('Mật khẩu mới tối thiểu 6 ký tự');
    const curTok = parseCookie(req.headers.cookie).sid_kk;
    await run('update kk_users set pass = ? where id = ?', await hashPw(n), user.id);
    if (curTok) await run('delete from kk_sessions where user_id = ? and token <> ?', user.id, curTok);
    await persistRevoke(cur(), SC_SCOPE, user.id);
    if (scSecret && curTok) {
      const sv = await signSession(scSecret, SC_SCOPE, curTok, slimUser(user), 180);
      if (sv) res.setHeader('Set-Cookie', cookieStr('sc_kk', sv, { maxAge: 180 }));
    }
    return { ok: true };
  });

  // tổng quan: trạng thái từng chi nhánh hôm nay (gom xuống 3 câu song song thay vì 9 câu)
  R('GET', '/api/overview', async ({ user, req, query }) => {
    needMgr(user);
    const allBr = await activeBranches(), ids = scopeFrom(allBr, user, req, query), t = todayStr(), mgr = isMgr(user), chain = isChain(user), list = inList(ids);
    const [stRows, lowAll, agg] = await Promise.all([
      stockRows(ids, mgr),
      lowItems(ids, allBr),
      q1(`with
        ck as (select branch_id, status from kk_checks where branch_id in (${list}) and date = ?),
        rc as (select branch_id, count(*)::int n from kk_receipts where branch_id in (${list}) and date = ? group by branch_id),
        ws as (select branch_id, count(*)::int n from kk_waste where branch_id in (${list}) and status = 'cho' group by branch_id),
        us as (select branch_id, coalesce(sum(used_qty * price), 0) v from kk_closes where ?::bool and branch_id in (${list}) and date between ? and ? group by branch_id)
        select
          coalesce((select json_agg(row_to_json(ck)) from ck), '[]'::json) as checks,
          coalesce((select json_agg(row_to_json(rc)) from rc), '[]'::json) as rec_counts,
          coalesce((select json_agg(row_to_json(ws)) from ws), '[]'::json) as waste_counts,
          coalesce((select json_agg(row_to_json(us)) from us), '[]'::json) as used_rows`,
        t, t, chain, addDays(t, -6), t),
    ]);
    const ckMap = new Map((agg?.checks || []).map(c => [Number(c.branch_id), c.status]));
    const recMap = new Map((agg?.rec_counts || []).map(r => [Number(r.branch_id), Number(r.n) || 0]));
    const wasteMap = new Map((agg?.waste_counts || []).map(w => [Number(w.branch_id), Number(w.n) || 0]));
    const usedMap = new Map((agg?.used_rows || []).map(u => [Number(u.branch_id), Number(u.v) || 0]));
    const br = allBr.filter(b => ids.includes(b.id));
    return { today: t, branches: br.map(b => {
      const st = stRows.filter(x => x.branch_id === b.id);
      const out = { id: b.id, name: b.name, check: ckMap.get(b.id) === 'chot' ? 'chot' : 'mo', items: st.length, low_count: lowAll.filter(x => x.branch_id === b.id).length, receipts_today: recMap.get(b.id) || 0, waste_pending: wasteMap.get(b.id) || 0 };
      if (chain) { out.stock_value = st.reduce((s, r) => s + r.value, 0); out.no_price = st.filter(r => r.no_price).length; out.used_7d = usedMap.get(b.id) || 0; }
      return out;
    }) };
  });

  // phân loại: nhóm của Kho Tổng (chỉ đọc) và nhóm chi nhánh tự thêm (chỉ quản lý, leader)
  const catExists = async (b, name) => await q1('select 1 from kk_categories where name = ?', name) || await q1('select 1 from kk_branch_categories where branch_id = ? and name = ?', b, name);
  R('GET', '/api/categories', async ({ user, req, query }) => {
    const ids = await scopeIds(user, req, query), list = inList(ids);
    const [cats, ownCats, cnts] = await Promise.all([
      q('select name from kk_categories order by sort_order, name'),
      q(`select distinct name from kk_branch_categories where branch_id in (${list}) order by name`),
      q(`select category, count(*) n from kk_products where active = 1 and branch_id in (${list}) group by category`),
    ]);
    const cntMap = new Map(cnts.map(r => [r.category, r.n]));
    return [...cats.map(c => ({ name: c.name, own: false, own_products: 0 })), ...ownCats.map(c => ({ name: c.name, own: true, own_products: cntMap.get(c.name) || 0 }))];
  });
  R('POST', '/api/categories', async ({ user, body }) => {
    needMgr(user); const b = await writeBranch(user), name = str(body.name, 'tên phân loại', 40);
    if (await catExists(b, name)) throw bad('Phân loại này đã có');
    try { await run('insert into kk_branch_categories (branch_id, name) values (?,?)', b, name); }
    catch (e) { if (e?.code === '23505') throw bad('Phân loại này đã có', 409); throw e; }
    return { ok: true };
  });
  R('POST', '/api/categories/delete', async ({ user, body }) => { needMgr(user); const b = await writeBranch(user), name = str(body.name, 'tên phân loại', 40); if (!await q1('select 1 from kk_branch_categories where branch_id = ? and name = ?', b, name)) throw bad('Chỉ xóa được phân loại do chi nhánh tự thêm', 403);
    if (await q1('select 1 from kk_products where active = 1 and branch_id = ? and category = ?', b, name)) throw bad('Còn sản phẩm thuộc phân loại này, hãy chuyển sản phẩm sang phân loại khác trước', 409); await run('delete from kk_branch_categories where branch_id = ? and name = ?', b, name); return { ok: true }; });

  // sản phẩm
  R('GET', '/api/products', async ({ user, req, query }) => {
    const ids = await scopeIds(user, req, query), mgr = isMgr(user); // tồn min chỉ hiện khi xem một chi nhánh
    const [mins, bpRows, prods] = await Promise.all([
      minMap(ids),
      ids.length === 1 ? q('select product_id, price from kk_branch_price where branch_id = ?', ids[0]) : Promise.resolve([]),
      q(`select p.* from kk_products p where p.active = 1 and (p.branch_id is null or p.branch_id in (${inList(ids)})) order by ${PORD}`),
    ]);
    const bp = new Map(bpRows.map(x => [x.product_id, x.price]));
    return prods.map(p => ({ ...productOut(p, mgr), ...(mgr && bp.has(p.id) ? { price: bp.get(p.id), branch_price: true } : {}), ...(ids.length === 1 ? { min: mins.get(ids[0] + ':' + p.id) || 0 } : {}) }));
  });
  R('POST', '/api/min', async ({ user, body }) => { // quản lý/leader đặt tồn tối thiểu cho sản phẩm ở chi nhánh mình; 0 là bỏ cảnh báo
    needMgr(user); const b = await writeBranch(user), pid = int(body.product_id, 'hàng', { min: 1 }), mn = qty(body.min_qty, 'tồn min', { min: 0 }); if (!await visible(b, pid)) throw bad('Không tìm thấy hàng', 404);
    if (mn === 0) await run('delete from kk_min_stock where branch_id = ? and product_id = ?', b, pid);
    else await run('insert into kk_min_stock (branch_id, product_id, min_qty) values (?,?,?) on conflict(branch_id, product_id) do update set min_qty = excluded.min_qty', b, pid, mn);
    return { ok: true };
  });
  R('POST', '/api/plan', async ({ user, body }) => { // lưu số lượng dự kiến mua; dòng nào để trống hoặc 0 thì xóa, không bắt buộc nhập đủ
    needMgr(user); const b = await writeBranch(user), items = Array.isArray(body.items) ? body.items : []; if (items.length > 500) throw bad('Quá nhiều dòng');
    if (!items.length) return { ok: true, saved: 0, cleared: 0 };
    const pids = items.map(i => int(i.product_id, 'hàng', { min: 1 }));
    const vis = new Set((await q('select id from kk_products where id = any(?::int[]) and active = 1 and (branch_id is null or branch_id = ?)', pids, b)).map(r => r.id));
    const delIds = [], upMap = new Map(); let saved = 0, cleared = 0;
    for (let k = 0; k < items.length; k++) {
      const i = items[k], pid = pids[k];
      if (!vis.has(pid)) throw bad('Có mặt hàng không tồn tại', 404);
      if (i.qty === '' || i.qty === null || i.qty === undefined || Number(i.qty) === 0) { delIds.push(pid); upMap.delete(pid); cleared++; }
      else { upMap.set(pid, qty(i.qty, 'số lượng dự kiến')); saved++; }
    }
    const upPids = [...upMap.keys()], upQtys = [...upMap.values()], ts = now().toISOString();
    await tx(async () => {
      if (delIds.length) await run('delete from kk_buy_plan where branch_id = ? and product_id = any(?::int[])', b, delIds);
      if (upPids.length) {
        await run(`insert into kk_buy_plan (branch_id, product_id, qty, user_id, updated_at)
          select ?, u.pid, u.q, ?, ? from unnest(?::int[], ?::double precision[]) as u(pid, q)
          on conflict(branch_id, product_id) do update set qty = excluded.qty, user_id = excluded.user_id, updated_at = excluded.updated_at`,
          b, user.id, ts, upPids, upQtys);
      }
    });
    return { ok: true, saved, cleared };
  });
  R('GET', '/api/low', async ({ user, req, query }) => { needMgr(user); return await lowItems(await scopeIds(user, req, query)); });
  R('POST', '/api/products', async ({ user, body }) => {
    needMgr(user); const b = await writeBranch(user), code = str(body.code, 'mã hàng', 40).toUpperCase(), name = str(body.name, 'tên hàng', 120), unit = str(body.unit, 'đơn vị', 20), price = money(body.price), category = str(body.category, 'phân loại', 40, false), id = Number(body.id) || 0; if (category && !await catExists(b, category)) throw bad('Phân loại chưa có. Hãy bấm "Thêm phân loại" trước.');
    if (id) {
      const p = await q1('select * from kk_products where id = ? and branch_id = ?', id, b);
      if (!p) throw bad('Chỉ sửa được hàng do chi nhánh tự thêm', 403);
      if (await q1('select 1 from kk_products where active = 1 and code = ? and (branch_id is null or branch_id = ?) and id <> ?', code, b, id)) throw bad('Mã hàng đã có (có thể trùng hàng đồng bộ từ Kho Tổng)');
      if (await q1('select 1 from kk_products where branch_id = ? and code = ? and id <> ?', b, code, id)) throw bad('Mã hàng này đã từng dùng cho hàng cũ của chi nhánh (hãy thêm mới với mã đó để khôi phục, hoặc chọn mã khác)', 409);
      try { await run('update kk_products set code = ?, name = ?, unit = ?, price = ?, category = ? where id = ?', code, name, unit, price, category, id); }
      catch (e) { if (e?.code === '23505') throw bad('Mã hàng đã có', 409); throw e; }
      return { id };
    }
    if (await q1('select 1 from kk_products where active = 1 and code = ? and (branch_id is null or branch_id = ?)', code, b)) throw bad('Mã hàng đã có (có thể trùng hàng đồng bộ từ Kho Tổng)');
    const old = await q1('select id from kk_products where branch_id = ? and code = ? and active = 0', b, code);
    if (old) {
      await tx(async () => {
        await run("update kk_products set name = ?, unit = ?, price = ?, category = ?, active = 1, source = 'cn' where id = ?", name, unit, price, category, old.id);
        await run('update kk_stock set price = ? where branch_id = ? and product_id = ? and open_qty = 0 and in_qty = 0 and huy_qty = 0', price, b, old.id);
      });
      return { id: old.id };
    }
    try { return { id: Number((await run("insert into kk_products (branch_id, code, name, unit, price, category, source) values (?,?,?,?,?,?,'cn')", b, code, name, unit, price, category)).lastInsertRowid) }; }
    catch (e) { if (e?.code === '23505') throw bad('Mã hàng đã có', 409); throw e; }
  });
  R('POST', '/api/products/:id/delete', async ({ user, params }) => { needMgr(user); const b = await writeBranch(user); if (!await q1('select 1 from kk_products where id = ? and branch_id = ?', int(params.id, 'hàng', { min: 1 }), b)) throw bad('Chỉ xóa được hàng do chi nhánh tự thêm', 403); await run('update kk_products set active = 0 where id = ?', Number(params.id)); return { ok: true }; });
  R('POST', '/api/stock/price', async ({ user, body }) => { // quản lý/leader đặt giá nhập hiện tại của một mặt hàng ở chi nhánh
    needMgr(user); const b = await writeBranch(user), pid = int(body.product_id, 'hàng', { min: 1 }); if (!await visible(b, pid)) throw bad('Không tìm thấy hàng', 404);
    await upsertStock(b, pid, { price: money(body.price) }); await run('update kk_stock set price = ? where branch_id = ? and product_id = ?', money(body.price), b, pid); return { ok: true };
  });
  R('GET', '/api/stock', async ({ user, req, query }) => {
    const br = await activeBranches(), ids = scopeFrom(br, user, req, query), mgr = isMgr(user), rows = await stockRows(ids, mgr);
    // nhân viên chỉ cần danh sách hàng để báo hủy: không trả số tồn (giữ kiểm kho "mù")
    if (!mgr) return { rows: rows.map(({ qty, min, low, ...r }) => r) };
    return { rows, ...(mgr ? { by_branch: br.filter(b => ids.includes(b.id)).map(b => { const r = rows.filter(x => x.branch_id === b.id); return { id: b.id, name: b.name, items: r.length, value: r.reduce((s, x) => s + x.value, 0) }; }), total_value: rows.reduce((s, x) => s + x.value, 0) } : {}) };
  });

  // nhập hàng (1 truy vấn CTE json_agg thay vì 2 đợt tuần tự)
  R('GET', '/api/receipts', async ({ user, req, query }) => {
    const br = await activeBranches(), ids = scopeFrom(br, user, req, query), from = date(query.from, 'từ ngày'), to = date(query.to, 'đến ngày'), mgr = isMgr(user);
    const brMap = new Map(br.map(b => [b.id, b.name]));
    const recs = await q(`with r as (
        select r.*, u.name by_name
        from kk_receipts r left join kk_users u on u.id = r.user_id
        where r.branch_id in (${inList(ids)}) and r.date between ? and ?
        order by r.id desc limit 300
      ),
      it as (
        select i.receipt_id, json_agg(json_build_object('product_id', i.product_id, 'code', p.code, 'name', p.name, 'unit', p.unit, 'qty', i.qty, 'price', i.price)) as items
        from kk_receipt_items i join kk_products p on p.id = i.product_id
        where i.receipt_id in (select id from r)
        group by i.receipt_id
      )
      select r.*, coalesce(it.items, '[]'::json) as items from r left join it on it.receipt_id = r.id order by r.id desc`, from, to);
    return recs.map(r => ({
      id: r.id, branch_id: r.branch_id, branch: brMap.get(r.branch_id) || '', date: r.date, source: r.source, code: r.code, note: r.note, by: r.by_name || '', created_at: r.created_at,
      items: (r.items || []).map(i => ({ product_id: i.product_id, code: i.code, name: i.name, unit: i.unit, qty: Number(i.qty), ...(mgr ? { price: Number(i.price), value: Math.round(Number(i.qty) * Number(i.price)) } : {}) })),
    }));
  });
  R('POST', '/api/receipts', async ({ user, body }) => {
    const b = await writeBranch(user), mgr = isMgr(user), list = Array.isArray(body.items) ? body.items : []; if (!list.length || list.length > 300) throw bad('Chưa có mặt hàng nào để nhập');
    const seen = new Set(), parsed = list.map(i => { const pid = int(i.product_id, 'hàng', { min: 1 }); if (seen.has(pid)) throw bad('Một mặt hàng bị nhập hai dòng'); seen.add(pid);
      return { product_id: pid, qty: qty(i.qty, 'số lượng'), price: mgr && i.price !== undefined && i.price !== '' ? money(i.price) : 0 }; });
    const vis = new Set((await q('select id from kk_products where id = any(?::int[]) and active = 1 and (branch_id is null or branch_id = ?)', [...seen], b)).map(r => r.id));
    if (vis.size !== seen.size) throw bad('Có mặt hàng không tồn tại', 404);
    return { id: await addReceipt(b, user, { source: 'tay', note: str(body.note, 'ghi chú', 300, false), items: parsed }) };
  });
  // ---------- phiếu giao từ Kho Tổng: nhận không cần quét; lệch thì quản lý/leader xác nhận rồi gửi về Kho ----------
  async function kho(path, body) {
    if (!khoUrl || !syncSecret) throw bad('Chưa nối với Kho Tổng (thiếu địa chỉ hoặc SYNC_SECRET)', 503);
    let r; try { r = await doFetch(khoUrl.replace(/\/$/, '') + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Sync-Secret': syncSecret }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) }); }
    catch { throw bad('Không kết nối được tới Kho Tổng, thử lại sau', 502); }
    const d = await r.json().catch(() => ({})); if (!r.ok) throw bad('Kho Tổng từ chối: ' + (d.error || r.status), 502);
    return d;
  }
  async function readBillsDirect(b) {
    const rows = await q(`with ord as (
        select o.id, o.code, o.status, o.updated_at
        from orders o join users u on u.id = o.customer_id
        where u.kk_branch_id = ? and o.status in ('da_xac_nhan','dang_giao','da_giao','hoan_thanh') and o.updated_at > now() - interval '7 days'
        order by o.id desc limit 30
      ),
      it as (
        select i.order_id, json_agg(json_build_object('code', i.sku, 'name', i.name, 'unit', coalesce(p.unit, ''), 'qty', i.qty, 'price', i.price) order by i.id) as items
        from order_items i join products p on p.id = i.product_id
        where i.order_id in (select id from ord) and i.qty > 0
        group by i.order_id
      ),
      df as (
        select distinct on (order_id) order_id, status, reason, items, note
        from order_diffs where order_id in (select id from ord)
        order by order_id, id desc
      )
      select ord.code, ord.status, ord.updated_at, coalesce(it.items, '[]'::json) as items,
        case when df.order_id is not null then json_build_object('status', df.status, 'reason', df.reason, 'items', df.items, 'note', df.note) else null end as diff
      from ord left join it on it.order_id = ord.id left join df on df.order_id = ord.id
      order by ord.id desc`, b);
    return rows.map(o => ({
      code: o.code, status: o.status,
      date: new Date(new Date(o.updated_at).getTime() + 7 * 3600e3).toISOString().slice(0, 10),
      items: (o.items || []).map(i => ({ code: i.code, name: i.name, unit: i.unit || '', qty: Number(i.qty), price: Number(i.price) })),
      diff: o.diff ? { status: o.diff.status, reason: o.diff.reason, items: typeof o.diff.items === 'string' ? JSON.parse(o.diff.items || '[]') : (o.diff.items || []), note: o.diff.note } : null,
    }));
  }
  const received = async (b, code) => !!await q1('select 1 from kk_receipts where branch_id = ? and code = ?', b, code);
  const diffRows = async b => (await q('select d.id, d.code, d.items, d.note, u.name by_name from kk_bill_diffs d left join kk_users u on u.id = d.created_by where d.branch_id = ? order by d.id', b)).map(r => ({ ...r, items: JSON.parse(r.items) }));
  const noPrice = (user, items) => isMgr(user) ? items : items.map(({ price, ...i }) => i);
  const findBill = async (b, code) => { const bill = (await kho(`/internal/bills?branch=${b}&code=${encodeURIComponent(code)}`)).bills.find(x => x.code === code); if (!bill) throw bad('Không còn phiếu giao này ở Kho Tổng', 404); return bill; };
  const withActual = (lines, list) => { const m = new Map((Array.isArray(list) ? list : []).map(i => [String(i.code), i.actual])); return lines.map(l => ({ ...l, actual: m.has(l.code) ? qty(m.get(l.code), 'số lượng thực nhận', { min: 0 }) : l.actual })); };
  const differs = l => Math.abs(l.actual - l.ordered) > 1e-9;
  async function resolveProducts(b, lines) {
    const codes = [...new Set(lines.map(l => l.code))];
    if (!codes.length) return new Map();
    const existing = await q('select id, code, branch_id, active from kk_products where code = any(?::text[]) and (branch_id is null or branch_id = ?) order by active desc, branch_id is null desc', codes, b);
    const byCode = new Map(), inactiveIds = [];
    for (const p of existing) {
      if (!byCode.has(p.code)) {
        byCode.set(p.code, p.id);
        if (!p.active) inactiveIds.push(p.id);
      }
    }
    const missing = [], seenMiss = new Set();
    for (const l of lines) if (!byCode.has(l.code) && !seenMiss.has(l.code)) { seenMiss.add(l.code); missing.push(l); }
    if (missing.length) {
      await run(`insert into kk_products (branch_id, code, name, unit, price, source)
        select null, u.c, u.n, u.u, u.pr, 'tong' from unnest(?::text[], ?::text[], ?::text[], ?::bigint[]) as u(c, n, u, pr)
        on conflict do nothing`,
        missing.map(l => l.code), missing.map(l => l.name || l.code), missing.map(l => l.unit || ''), missing.map(l => l.price || 0));
      const added = await q('select id, code, active from kk_products where code = any(?::text[]) and (branch_id is null or branch_id = ?) order by active desc, branch_id is null desc', missing.map(l => l.code), b);
      for (const p of added) {
        if (!byCode.has(p.code)) {
          byCode.set(p.code, p.id);
          if (!p.active) inactiveIds.push(p.id);
        }
      }
    }
    if (inactiveIds.length) await run('update kk_products set active = 1 where id = any(?::int[])', [...new Set(inactiveIds)]);
    return byCode;
  }
  const stockIn = async (b, user, code, lines, note = '') => {
    const pos = lines.filter(l => l.actual > 0);
    const byCode = await resolveProducts(b, pos);
    const items = pos.map(l => ({ product_id: byCode.get(l.code), qty: l.actual, price: l.price || 0 }));
    return await addReceipt(b, user, { source: 'qr', code, note, items });
  };
  R('GET', '/api/bills', async ({ user }) => {
    if (!user.branch_id) return { waiting: [], pending: [], results: [] };
    const b = await writeBranch(user);
    let bills = null, errMsg = '';
    const loadBills = async () => {
      if (directPg && !fetchFn) {
        try { bills = await readBillsDirect(b); return; }
        catch (e) { if (e?.code !== '42P01') { errMsg = e.message; return; } }
      }
      await kho('/internal/bills?branch=' + b).then(d => { bills = d.bills; }).catch(e => { errMsg = e.message; });
    };
    const [rawPending] = await Promise.all([diffRows(b), loadBills()]);
    const pending = rawPending.map(r => ({ ...r, items: noPrice(user, r.items) }));
    if (errMsg || !bills) return { waiting: [], pending, results: [], error: errMsg };
    const pendingCodes = new Set(pending.map(p => p.code));
    const codes = bills.map(x => x.code);
    const recSet = new Set(codes.length ? (await q('select code from kk_receipts where branch_id = ? and code = any(?::text[])', b, codes)).map(r => r.code) : []);
    const waiting = bills.filter(x => !pendingCodes.has(x.code) && !recSet.has(x.code)).map(x => ({ code: x.code, date: x.date, status: x.status, items: noPrice(user, x.items) }));
    return { waiting, pending, results: bills.filter(x => x.diff).map(x => ({ code: x.code, status: x.diff.status, reason: x.diff.reason, items: noPrice(user, x.diff.items || []) })) };
  });
  R('POST', '/api/bills/receive', async ({ user, body }) => {
    const b = await writeBranch(user), code = str(body.code, 'mã phiếu', 60);
    // Chặn trùng sớm trước khi gọi Kho Tổng (loại bỏ HTTP thừa + giảm lock storm)
    const [hasRec, hasDiff] = await Promise.all([
      received(b, code),
      q1('select 1 from kk_bill_diffs where branch_id = ? and code = ?', b, code),
    ]);
    if (hasRec) throw bad(`Phiếu ${code} đã nhập kho rồi`, 409);
    if (hasDiff) throw bad(`Phiếu ${code} đang chờ quản lý xác nhận lệch`, 409);
    const bill = await findBill(b, code);
    const lines = withActual(bill.items.map(i => ({ code: i.code, name: i.name, unit: i.unit, price: i.price, ordered: i.qty, actual: i.qty })), body.items);
    if (!lines.some(differs)) { await stockIn(b, user, code, lines); return { received: true }; }
    const diffRow = await q1('insert into kk_bill_diffs (branch_id, code, items, note, created_by, created_at) values (?,?,?,?,?,?) on conflict (branch_id, code) do nothing returning id', b, code, JSON.stringify(lines), str(body.note, 'ghi chú', 300, false), user.id, now().toISOString());
    if (!diffRow?.id) throw bad(`Phiếu ${code} đang chờ quản lý xác nhận lệch`, 409);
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
    const [hasRec, hasDiff] = await Promise.all([
      q1('select 1 from kk_receipts where branch_id = ? and code = ?', b, bill.code),
      q1('select 1 from kk_bill_diffs where branch_id = ? and code = ?', b, bill.code),
    ]);
    if (hasRec) throw bad(`Bill ${bill.code} đã nhập kho rồi, không nhập lại được`, 409);
    if (hasDiff) throw bad(`Bill ${bill.code} đang chờ quản lý xác nhận lệch`, 409);
    const byCode = await resolveProducts(b, bill.items);
    const items = bill.items.map(i => ({ product_id: byCode.get(i.code), qty: i.qty, price: i.price }));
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
  // Lần quản lý kiểm tồn đầu tiên sau mốc ts mà trước đó chưa có lần chốt nào: số đếm thực tế đã phản ánh đúng kho,
  // nên sửa số cũ hơn chỉ đổi "sổ sách" (chênh lệch) của lần kiểm đó, không đổi tồn hiện tại hay xuất dùng.
  const checkedAfter = async (b, pid, ts, delta) => {
    const a = await q1("select a.id from kk_adjust a where a.branch_id = ? and a.product_id = ? and a.at >= ? and not exists (select 1 from kk_closes c join kk_checks k on k.id = c.check_id where c.branch_id = a.branch_id and c.product_id = a.product_id and k.closed_at > ? and k.closed_at < a.at) order by a.at, a.id limit 1", b, pid, ts, ts);
    if (a) await run('update kk_adjust set book = book + ? where id = ?', delta, a.id);
    return !!a;
  };
  const shift = async (b, pid, ts, col, delta) => { // col: 'in_qty' (nhập) hoặc 'huy_qty' (hủy); số đếm thực tế giữ nguyên nên chỉ xuất dùng của lần chốt đó đổi
    if (!delta || await checkedAfter(b, pid, ts, col === 'in_qty' ? delta : -delta)) return; const c = await absorbing(b, pid, ts);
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
  R('POST', '/api/check/edit', async ({ user, req, body }) => {
    const b = await mgrBranch(user, req), // tổng cũng sửa được, ở chi nhánh đang chọn
       d = date(body.date, 'ngày'), pid = int(body.product_id, 'hàng', { min: 1 }), n = qty(body.actual, 'số đếm thực tế', { min: 0 });
    const c = await q1("select c.*, k.closed_at, p.name from kk_closes c join kk_checks k on k.id = c.check_id join kk_products p on p.id = c.product_id where c.branch_id = ? and c.date = ? and c.product_id = ?", b, d, pid);
    if (!c) throw bad('Không có số đã chốt của mặt hàng này trong ngày đó', 404);
    return await tx(async () => {
      const delta = r3(n - c.actual_qty); if (!delta) return { ok: true };
      await run('update kk_closes set actual_qty = ?, used_qty = ? where check_id = ? and product_id = ?', n, r3(c.used_qty - delta), c.check_id, pid);
      if (await checkedAfter(b, pid, c.closed_at, delta)) { await audit(b, user, `Sửa số đếm ngày ${d}: ${c.name}`, String(c.actual_qty), String(n)); return { ok: true }; }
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

  // kiểm tra tồn thực tế: quản lý, leader, tổng đếm bất kỳ lúc nào; tồn đổi ngay, chênh lệch ghi riêng (không tính vào xuất dùng)
  const noMissed = async b => { if ((await missedDays(b)).length) throw bad('Còn ngày quên chốt kiểm kho. Chốt bù ở mục Kiểm kho trước rồi mới kiểm tồn.', 409); };
  R('GET', '/api/adjust', async ({ user, req, query }) => {
    const b = await mgrBranch(user, req); await noMissed(b);
    const [rows, draft, last] = await Promise.all([
      stockRows([b], true),
      q("select l.product_id, l.actual from kk_check_lines l join kk_checks k on k.id = l.check_id where k.branch_id = ? and k.date = ? and k.status <> 'chot'", b, todayStr()),
      q("select distinct on (c.product_id) c.product_id, c.actual_qty, c.date, u.name from kk_closes c join kk_checks k on k.id = c.check_id left join kk_users u on u.id = k.closed_by where c.branch_id = ? order by c.product_id, k.closed_at desc", b),
    ]);
    const dm = new Map(draft.map(x => [x.product_id, x.actual])), lm = new Map(last.map(x => [x.product_id, x]));
    return { branch_id: b, rows: rows.map(r => { const l = lm.get(r.product_id), has = dm.has(r.product_id);
      return { product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, book: r.qty, price: r.price, staff: has ? dm.get(r.product_id) : l?.actual_qty ?? null, staff_date: has ? todayStr() : l?.date || '', staff_by: has ? 'nháp' : l?.name || '' }; }) };
  });
  R('POST', '/api/adjust', async ({ user, req, body }) => {
    const b = await mgrBranch(user, req); await noMissed(b);
    const items = Array.isArray(body.items) ? body.items : []; if (!items.length || items.length > 1000) throw bad('Chưa nhập số thực tế nào');
    const want = new Map(items.map(i => [int(i.product_id, 'hàng', { min: 1 }), { n: qty(i.actual, 'số thực tế', { min: 0 }), staff: i.staff === null || i.staff === undefined ? null : qty(i.staff, 'số nhân viên đếm', { min: 0 }), note: str(i.staff_note, 'ghi chú', 100, false) }])), pids = [...want.keys()];
    return await tx(async () => {
      const rows = await q('select s.*, p.price pprice, p.name, p.unit from kk_stock s join kk_products p on p.id = s.product_id where s.branch_id = ? and s.product_id = any(?::int[]) for update of s', b, pids);
      if (rows.length !== pids.length) throw bad('Có mặt hàng chưa có trong kho', 404);
      const at = now().toISOString(), a = rows.map(r => ({ r, book: avail(r), ...want.get(r.product_id) }));
      await run(`insert into kk_adjust (branch_id, product_id, user_id, at, date, staff_qty, staff_note, book, actual, price)
        select ?, u.pid, ?, ?, ?, u.sq, u.sn, u.bk, u.act, u.pr from unnest(?::int[], ?::double precision[], ?::text[], ?::double precision[], ?::double precision[], ?::bigint[]) as u(pid, sq, sn, bk, act, pr)`,
        b, user.id, at, todayStr(), a.map(x => x.r.product_id), a.map(x => x.staff), a.map(x => x.note), a.map(x => x.book), a.map(x => x.n), a.map(x => priceOf(x.r)));
      await run('update kk_stock s set open_qty = s.open_qty + u.d from unnest(?::int[], ?::double precision[]) as u(pid, d) where s.branch_id = ? and s.product_id = u.pid', a.map(x => x.r.product_id), a.map(x => r3(x.n - x.book)), b);
      const diff = a.filter(x => r3(x.n - x.book));
      await audit(b, user, `Kiểm tra tồn thực tế: ${a.length} mặt hàng, ${diff.length} lệch`, diff.map(x => `${x.r.name}: ${x.book} ${x.r.unit}`).join('; ') || 'khớp sổ sách', diff.map(x => `${x.r.name}: ${x.n} ${x.r.unit}`).join('; ') || 'khớp sổ sách');
      return { ok: true, saved: a.length, diff: diff.length };
    });
  });
  R('GET', '/api/adjust/history', async ({ user, req, query }) => { needMgr(user); const ids = await scopeIds(user, req, query), br = await activeBranches(), from = date(query.from, 'từ ngày'), to = date(query.to, 'đến ngày');
    return (await q(`select a.*, p.code, p.name, p.unit, u.name by_name from kk_adjust a join kk_products p on p.id = a.product_id left join kk_users u on u.id = a.user_id where a.branch_id in (${inList(ids)}) and a.date between ? and ? order by a.id desc limit 2000`, from, to))
      .map(x => ({ at: x.at, date: x.date, branch: br.find(b => b.id === x.branch_id)?.name || '', by: x.by_name || '', code: x.code, name: x.name, unit: x.unit, staff: x.staff_qty, staff_note: x.staff_note, book: x.book, actual: x.actual, diff: r3(x.actual - x.book), value: Math.round((x.actual - x.book) * x.price) })); });

  // tồn đầu kỳ: nhập được cả sau khi đã chốt, khi đó chỉ xuất dùng của lần chốt đầu tiên tính lại
  const hasClosed = async b => !!await q1("select 1 from kk_checks where branch_id = ? and status = 'chot'", b);
  const firstClose = async (b, pid) => await q1('select c.* from kk_closes c join kk_checks k on k.id = c.check_id where c.branch_id = ? and c.product_id = ? order by k.closed_at limit 1', b, pid);
  R('GET', '/api/opening', async ({ user, req, query }) => {
    needMgr(user); const b = await checkBranch(user, req, query);
    return { branch_id: b, closed: await hasClosed(b), rows: await q(`select p.id product_id, p.code, p.name, p.unit, p.category, coalesce((select price from kk_branch_price bp where bp.branch_id = ? and bp.product_id = p.id), p.price) default_price, o.qty, o.price, o.updated_at, u.name by_name from kk_products p left join kk_opening o on o.product_id = p.id and o.branch_id = ? left join kk_users u on u.id = o.user_id where p.active = 1 and (p.branch_id is null or p.branch_id = ?) order by ${PORD}`, b, b, b) };
  });
  R('POST', '/api/opening', async ({ user, body }) => { // lưu từng phần: chỉ gửi dòng đã đổi; để trống số lượng là bỏ dòng đó
    const b = await mine(user), items = Array.isArray(body.items) ? body.items : []; if (items.length > 1000) throw bad('Quá nhiều dòng');
    if (!items.length) return { ok: true, saved: 0, cleared: 0 };
    const blank = v => v === '' || v === null || v === undefined;
    const dedup = new Map();
    for (const i of items) dedup.set(int(i.product_id, 'hàng', { min: 1 }), i);
    const pids = [...dedup.keys()], hasBlank = [...dedup.values()].some(i => blank(i.qty));
    return await tx(async () => {
      const [closed, prods, stocks, openings, bprices, closes, wasteWait, nextRecs] = await Promise.all([
        hasClosed(b),
        q('select * from kk_products where id = any(?::int[]) and active = 1 and (branch_id is null or branch_id = ?)', pids, b),
        q('select * from kk_stock where branch_id = ? and product_id = any(?::int[])', b, pids),
        q('select * from kk_opening where branch_id = ? and product_id = any(?::int[])', b, pids),
        q('select product_id, price from kk_branch_price where branch_id = ? and product_id = any(?::int[])', b, pids),
        q('select distinct on (c.product_id) c.*, k.closed_at from kk_closes c join kk_checks k on k.id = c.check_id where c.branch_id = ? and c.product_id = any(?::int[]) order by c.product_id, k.closed_at', b, pids),
        hasBlank ? q("select distinct product_id from kk_waste where branch_id = ? and product_id = any(?::int[]) and status = 'cho'", b, pids) : Promise.resolve([]),
        q("select i.product_id, min(r.created_at) t from kk_receipts r join kk_receipt_items i on i.receipt_id = r.id where r.branch_id = ? and i.product_id = any(?::int[]) and r.created_at > '' group by i.product_id", b, pids),
      ]);
      const prodMap = new Map(prods.map(p => [p.id, p]));
      const stockMap = new Map(stocks.map(s => [s.product_id, s]));
      const openMap = new Map(openings.map(o => [o.product_id, o]));
      const bpMap = new Map(bprices.map(bp => [bp.product_id, bp.price]));
      const closeMap = new Map(closes.map(c => [c.product_id, c]));
      const wasteSet = new Set(wasteWait.map(w => w.product_id));
      const nextMap = new Map(nextRecs.map(r => [r.product_id, r.t]));
      const clearIds = [], zeroStockIds = [], delStockIds = [], openUp = [], closeUp = [], repriceClose = [], repriceStock = [], stockUp = [], audits = [];
      for (const [pid, i] of dedup) {
        const p = prodMap.get(pid); if (!p) throw bad('Có mặt hàng không tồn tại', 404);
        const s = stockMap.get(pid), o = openMap.get(pid);
        if (blank(i.qty)) {
          if (!blank(i.price)) throw bad(`${p.name}: có giá vốn nhưng chưa nhập số lượng`);
          if (closed) throw bad(`${p.name}: đã chốt kiểm kho nên không bỏ dòng được. Đầu kỳ không có hàng thì nhập 0.`, 409);
          clearIds.push(pid);
          if (s) {
            if (!s.in_qty && !s.huy_qty && !wasteSet.has(pid)) delStockIds.push(pid);
            else zeroStockIds.push(pid);
          }
          continue;
        }
        const n = qty(i.qty, `số lượng ${p.name}`, { min: 0 }), price = blank(i.price) ? 0 : money(i.price), first = closeMap.get(pid);
        openUp.push({ pid, n, price });
        const def = bpMap.get(pid) ?? p.price;
        if (first) { // đã qua lần chốt đầu: sửa lần chốt đó, tồn hiện tại không đổi
          closeUp.push({ cid: first.check_id, pid, n, used: r3(first.used_qty + n - first.open_qty) });
          if (price && first.price !== price) {
            const nx = nextMap.get(pid) || null;
            repriceClose.push({ pid, from: first.price, to: price, nx: nx || '9999' });
            if (!nx) repriceStock.push({ pid, from: first.price, to: price });
          }
          audits.push({ what: `Sửa tồn đầu kỳ: ${p.name}`, before: `${first.open_qty} ${p.unit}, giá ${first.price}`, after: `${n} ${p.unit}, giá ${price || first.price}` });
        } else {
          const np = price || (s?.in_qty ? s.price : def) || 0; // giá trống: giữ giá đã nhập hàng, chưa có thì giá mặc định
          if (avail({ open_qty: n, in_qty: s?.in_qty || 0, huy_qty: s?.huy_qty || 0 }) < 0) throw bad('Sửa như vậy thì tồn kho bị âm (đã có hàng hủy lấy từ số này)', 409);
          stockUp.push({ pid, n, np });
          if (o) audits.push({ what: `Sửa tồn đầu kỳ: ${p.name}`, before: `${o.qty} ${p.unit}`, after: `${n} ${p.unit}` });
        }
      }
      const ts = now().toISOString();
      if (clearIds.length) await run('delete from kk_opening where branch_id = ? and product_id = any(?::int[])', b, clearIds);
      if (zeroStockIds.length) await run('update kk_stock set open_qty = 0 where branch_id = ? and product_id = any(?::int[])', b, zeroStockIds);
      if (delStockIds.length) await run('delete from kk_stock where branch_id = ? and product_id = any(?::int[])', b, delStockIds);
      if (openUp.length) {
        await run(`insert into kk_opening (branch_id, product_id, qty, price, user_id, updated_at)
          select ?, u.pid, u.q, u.pr, ?, ? from unnest(?::int[], ?::double precision[], ?::bigint[]) as u(pid, q, pr)
          on conflict(branch_id, product_id) do update set qty = excluded.qty, price = excluded.price, user_id = excluded.user_id, updated_at = excluded.updated_at`,
          b, user.id, ts, openUp.map(x => x.pid), openUp.map(x => x.n), openUp.map(x => x.price));
      }
      if (closeUp.length) {
        await run(`update kk_closes c set open_qty = u.q, used_qty = u.u
          from unnest(?::int[], ?::int[], ?::double precision[], ?::double precision[]) as u(cid, pid, q, u)
          where c.check_id = u.cid and c.product_id = u.pid`,
          closeUp.map(x => x.cid), closeUp.map(x => x.pid), closeUp.map(x => x.n), closeUp.map(x => x.used));
      }
      if (repriceClose.length) {
        await run(`update kk_closes c set price = u.to_p
          from unnest(?::int[], ?::bigint[], ?::bigint[], ?::text[]) as u(pid, from_p, to_p, nx)
          join kk_checks k on k.branch_id = ? and k.closed_at >= '' and k.closed_at < u.nx
          where c.branch_id = ? and c.check_id = k.id and c.product_id = u.pid and c.price = u.from_p`,
          repriceClose.map(x => x.pid), repriceClose.map(x => x.from), repriceClose.map(x => x.to), repriceClose.map(x => x.nx), b, b);
      }
      if (repriceStock.length) {
        await run(`update kk_stock s set price = u.to_p
          from unnest(?::int[], ?::bigint[], ?::bigint[]) as u(pid, from_p, to_p)
          where s.branch_id = ? and s.product_id = u.pid and s.price = u.from_p`,
          repriceStock.map(x => x.pid), repriceStock.map(x => x.from), repriceStock.map(x => x.to), b);
      }
      if (stockUp.length) {
        await run(`insert into kk_stock (branch_id, product_id, open_qty, price)
          select ?, u.pid, u.q, u.pr from unnest(?::int[], ?::double precision[], ?::bigint[]) as u(pid, q, pr)
          on conflict(branch_id, product_id) do update set open_qty = excluded.open_qty, price = excluded.price`,
          b, stockUp.map(x => x.pid), stockUp.map(x => x.n), stockUp.map(x => x.np));
      }
      if (audits.length) {
        await run(`insert into kk_audit (branch_id, user_id, at, what, before_text, after_text)
          select ?, ?, ?, u.w, u.b, u.a from unnest(?::text[], ?::text[], ?::text[]) as u(w, b, a)`,
          b, user.id, ts, audits.map(x => x.what), audits.map(x => x.before), audits.map(x => x.after));
      }
      return { ok: true, saved: openUp.length, cleared: clearIds.length };
    });
  });

  // kiểm kho cuối ngày
  const checkBranch = async (user, req, query) => { if (user.branch_id) return user.branch_id; const ids = await scopeIds(user, req, query); if (ids.length !== 1) throw bad('Hãy chọn một chi nhánh để xem'); return ids[0]; };
  R('GET', '/api/check', async ({ user, req, query }) => await checkView(user, await checkBranch(user, req, query), query.date ? date(query.date) : todayStr()));
  R('GET', '/api/check/history', async ({ user, req, query }) => { needMgr(user); const ids = await scopeIds(user, req, query), br = await activeBranches();
    return (await q(`select c.id, c.branch_id, c.date, c.closed_at, coalesce(sum(l.used_qty * l.price), 0) used_value, count(l.product_id) items from kk_checks c left join kk_closes l on l.check_id = c.id where c.branch_id in (${inList(ids)}) and c.status = 'chot' group by c.id order by c.date desc, c.id desc limit 60`)).map(r => ({ ...r, used_value: Math.round(r.used_value), branch: br.find(b => b.id === r.branch_id)?.name || '' })); });
  R('GET', '/api/check/missed', async ({ user, req, query }) => { needMgr(user); return { days: await missedDays(await checkBranch(user, req, query)) }; });
  R('POST', '/api/check/save', async ({ user, req, body }) => {
    const [t, b] = await dayOf(user, req, body);
    const lines = Array.isArray(body.lines) ? body.lines : [];
    const pids = lines.map(l => int(l.product_id, 'hàng', { min: 1 }));
    const [ck0, inStock] = await Promise.all([
      checkOf(b, t),
      pids.length ? q('select product_id from kk_stock where branch_id = ? and product_id = any(?::int[])', b, pids) : Promise.resolve([]),
    ]);
    if (ck0?.status === 'chot') throw bad('Ngày này đã chốt kiểm kho', 409);
    const stockSet = new Set(inStock.map(r => r.product_id));
    const delIds = [], upMap = new Map();
    for (let k = 0; k < lines.length; k++) {
      const l = lines[k], pid = pids[k];
      if (!stockSet.has(pid)) throw bad('Có mặt hàng chưa có trong kho', 404);
      if (l.actual === null || l.actual === '' || l.actual === undefined) { delIds.push(pid); upMap.delete(pid); }
      else upMap.set(pid, qty(l.actual, 'số đếm thực tế', { min: 0 }));
    }
    const upPids = [...upMap.keys()], upVals = [...upMap.values()];
    return await tx(async () => {
      await run('insert into kk_checks (branch_id, date) values (?,?) on conflict (branch_id, date) do nothing', b, t);
      const ck = await q1('select * from kk_checks where branch_id = ? and date = ?', b, t);
      if (ck.status === 'chot') throw bad('Ngày này đã chốt kiểm kho', 409);
      if (delIds.length) await run('delete from kk_check_lines where check_id = ? and product_id = any(?::int[])', ck.id, delIds);
      if (upPids.length) {
        await run(`insert into kk_check_lines (check_id, product_id, actual)
          select ?, u.pid, u.a from unnest(?::int[], ?::double precision[]) as u(pid, a)
          on conflict(check_id, product_id) do update set actual = excluded.actual`, ck.id, upPids, upVals);
      }
      return { ok: true };
    });
  });
  R('POST', '/api/check/close', async ({ user, req, body }) => {
    const [t, b] = await dayOf(user, req, body);
    await tx(async () => {
      const ck = await q1('select * from kk_checks where branch_id = ? and date = ? for update', b, t);
      if (!ck && t !== todayStr()) throw bad('Chưa có số đếm nào cho ngày này, hãy nhập và lưu nháp trước');
      if (ck?.status === 'chot') throw bad('Ngày này đã chốt kiểm kho', 409);
      const [rows, draftRows] = await Promise.all([
        bookRows(b, t),
        ck ? q('select product_id, actual from kk_check_lines where check_id = ?', ck.id) : Promise.resolve([]),
      ]);
      if (!rows.length) throw bad('Kho chưa có hàng nào để kiểm');
      const draft = new Map(draftRows.map(r => [r.product_id, r.actual])), miss = rows.filter(r => !draft.has(r.product_id));
      if (miss.length) throw bad(`Còn ${miss.length} mặt hàng chưa nhập số đếm. Hàng hết thì nhập 0.`);
      const pids = [], opens = [], ins = [], huys = [], acts = [], useds = [], prs = [], inAfters = [], huyAfters = [];
      for (const r of rows) {
        const act = draft.get(r.product_id), pr = priceOf(r);
        pids.push(r.product_id); opens.push(r.open_qty); ins.push(r.in_qty); huys.push(r.huy_qty); inAfters.push(r.in_after); huyAfters.push(r.huy_after);
        acts.push(act); useds.push(r3(avail(r) - act)); prs.push(pr);
      }
      await run(`insert into kk_closes (check_id, branch_id, date, product_id, open_qty, in_qty, huy_qty, actual_qty, used_qty, price)
        select ?, ?, ?, u.pid, u.op, u.in_q, u.huy_q, u.act, u.used, u.pr
        from unnest(?::int[], ?::double precision[], ?::double precision[], ?::double precision[], ?::double precision[], ?::double precision[], ?::bigint[]) as u(pid, op, in_q, huy_q, act, used, pr)`,
        ck.id, b, t, pids, opens, ins, huys, acts, useds, prs);
      await run(`update kk_stock s set open_qty = u.act, in_qty = u.ia, huy_qty = u.ha, price = u.pr
        from unnest(?::int[], ?::double precision[], ?::bigint[], ?::double precision[], ?::double precision[]) as u(pid, act, pr, ia, ha)
        where s.branch_id = ? and s.product_id = u.pid`, pids, acts, prs, inAfters, huyAfters, b);
      await run("update kk_checks set status = 'chot', closed_by = ?, closed_at = ? where id = ?", user.id, t === todayStr() ? now().toISOString() : endOfDay(t), ck.id);
      if (t !== todayStr()) await audit(b, user, `Chốt bù kiểm kho ngày ${t}`, 'chưa chốt', `${rows.length} mặt hàng`);
    });
    return { ok: true, low: isMgr(user) ? await lowItems([b]) : [] }; // báo ngay những hàng dưới tồn min sau khi chốt
  });
  R('POST', '/api/check/reopen', async ({ user, req }) => { // mở lại chỉ khi là phiếu chốt gần nhất và chưa có nhập/hủy nào phát sinh sau đó
    const b = await mgrBranch(user, req), ck = await q1("select * from kk_checks where branch_id = ? and status = 'chot' order by date desc, id desc limit 1", b); if (!ck) throw bad('Chưa có phiếu nào đã chốt');
    if (await q1('select 1 from kk_receipts where branch_id = ? and created_at > ?', b, ck.closed_at) || await q1("select 1 from kk_waste where branch_id = ? and status = 'duyet' and decided_at > ?", b, ck.closed_at)) throw bad('Đã có nhập hàng hoặc duyệt hủy sau khi chốt nên không mở lại được', 409);
    if (await q1('select 1 from kk_adjust where branch_id = ? and at > ?', b, ck.closed_at)) throw bad('Đã kiểm tra tồn thực tế sau khi chốt nên không mở lại được. Sửa số đếm bằng nút bút chì.', 409);
    return await tx(async () => { for (const c of await q('select * from kk_closes where check_id = ?', ck.id)) await run('update kk_stock set open_qty = ?, in_qty = ?, huy_qty = ? where branch_id = ? and product_id = ?', c.open_qty, c.in_qty, c.huy_qty, b, c.product_id);
      await run('delete from kk_closes where check_id = ?', ck.id); await run("update kk_checks set status = 'mo', closed_by = null, closed_at = null where id = ?", ck.id); return { ok: true, date: ck.date }; });
  });

  // báo cáo xuất dùng (chỉ quản lý, leader, tổng)
  R('GET', '/api/report/usage', async ({ user, req, query }) => {
    needMgr(user); const ids = await scopeIds(user, req, query), from = date(query.from, 'từ ngày'), to = date(query.to, 'đến ngày'); if (from > to) throw bad('Khoảng ngày không hợp lệ');
    const list = inList(ids);
    const [br, rows, days, waste] = await Promise.all([
      activeBranches(),
      q(`select c.branch_id, c.product_id, p.code, p.name, p.unit, sum(c.used_qty) used, sum(c.used_qty * c.price) value, sum(c.in_qty) nhap, sum(c.huy_qty) huy from kk_closes c join kk_products p on p.id = c.product_id where c.branch_id in (${list}) and c.date between ? and ? group by c.branch_id, c.product_id, p.code, p.name, p.unit order by value desc`, from, to),
      q(`select date, branch_id, sum(used_qty * price) value from kk_closes where branch_id in (${list}) and date between ? and ? group by date, branch_id order by date`, from, to),
      q(`select branch_id, sum(qty * price) value, count(*) n from kk_waste where branch_id in (${list}) and status = 'duyet' and substr(decided_at, 1, 10) between ? and ? group by branch_id`, from, to),
    ]);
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
    let pwHash = null, username = '';
    if (a) {
      username = str(a.username, 'tên đăng nhập', 30).toLowerCase(); if (!USERNAME.test(username)) throw bad('Tên đăng nhập 3 đến 30 ký tự, chỉ gồm chữ không dấu, số, . _ -');
      if (a.password) { if (String(a.password).length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); pwHash = await hashPw(String(a.password)); }
    }
    let revokedId = null;
    await tx(async () => {
      if (branches.length) {
        await run(`insert into kk_branches (id, name, address, active)
          select u.id, u.name, u.addr, u.act from unnest(?::int[], ?::text[], ?::text[], ?::int[]) as u(id, name, addr, act)
          on conflict(id) do update set name = excluded.name, address = excluded.address, active = excluded.active
          where kk_branches.name is distinct from excluded.name or kk_branches.address is distinct from excluded.address or kk_branches.active is distinct from excluded.active`,
          branches.map(b => b.id), branches.map(b => b.name), branches.map(b => b.address), branches.map(b => b.active));
      }
      if (a) {
        const bid = a.branch_id ? int(a.branch_id, 'chi nhánh', { min: 1 }) : null; if (bid && !await q1('select 1 from kk_branches where id = ?', bid)) throw bad('Chi nhánh chưa có ở KIỂM KHO CN');
        const role = ROLES.includes(a.role) ? a.role : 'nhanvien'; if (!bid && role !== 'quanly') throw bad('Leader và nhân viên phải thuộc một chi nhánh');
        const name = str(a.name, 'họ tên', 80), old = await q1('select * from kk_users where username = ?', username), active = a.active === false ? 0 : 1;
        if (old) {
          await run('update kk_users set name = ?, branch_id = ?, role = ?, active = ? where id = ?', name, bid, role, active, old.id);
          if (pwHash) await run('update kk_users set pass = ? where id = ?', pwHash, old.id);
          if (!active || pwHash) await run('delete from kk_sessions where user_id = ?', old.id);
          revokedId = old.id;
        } else { if (!pwHash) throw bad('Mật khẩu tối thiểu 6 ký tự'); await run('insert into kk_users (username, name, role, pass, branch_id, active) values (?,?,?,?,?,?)', username, name, role, pwHash, bid, active); }
      }
    });
    if (revokedId) await persistRevoke(cur(), SC_SCOPE, revokedId);
    return { ok: true };
  }
  // Kho Tổng đẩy danh sách sản phẩm (đồng bộ một chiều): gom theo unnest (2–3 RTT thay vì 2*N).
  async function syncProducts(body) {
    const list = Array.isArray(body.products) ? body.products : []; if (list.length > 5000) throw bad('Quá nhiều sản phẩm một lần gửi');
    const cats = (Array.isArray(body.categories) ? body.categories : []).map(c => ({ name: str(c.name, 'phân loại', 40), sort: int(c.sort_order, 'thứ tự', { min: 0, max: 9999 }) }));
    const prodMap = new Map();
    for (const p of list) {
      const code = str(p.code, 'mã hàng', 40).toUpperCase();
      prodMap.set(code, { code, name: str(p.name, 'tên hàng', 120), unit: str(p.unit, 'đơn vị', 20), price: money(p.price), active: p.active === false ? 0 : 1, category: str(p.category, 'phân loại', 40, false), so: int(p.sort_order ?? 0, 'thứ tự', { min: 0, max: 99999 }), barcode: str(p.barcode, 'mã vạch', 40, false), market: p.market_price ? 1 : 0 });
    }
    const prods = [...prodMap.values()];
    return await tx(async () => {
      if (cats.length) {
        const catMap = new Map(cats.map(c => [c.name, c.sort]));
        await run(`insert into kk_categories (name, sort_order) select u.n, u.s from unnest(?::text[], ?::int[]) as u(n, s)
          on conflict(name) do update set sort_order = excluded.sort_order`, [...catMap.keys()], [...catMap.values()]);
      }
      if (prods.length) {
        const codes = prods.map(p => p.code);
        const existing = new Map((await q('select id, code from kk_products where branch_id is null and code = any(?::text[])', codes)).map(r => [r.code, r.id]));
        const toUpd = [], toIns = [];
        for (const p of prods) (existing.has(p.code) ? toUpd : toIns).push({ ...p, id: existing.get(p.code) });
        if (toUpd.length) {
          await run(`update kk_products p set name = u.name, unit = u.unit, price = u.price, active = u.active, source = 'tong', category = u.cat, sort_order = u.so, barcode = u.bc, market = u.mk
            from unnest(?::int[], ?::text[], ?::text[], ?::bigint[], ?::int[], ?::text[], ?::int[], ?::text[], ?::int[]) as u(id, name, unit, price, active, cat, so, bc, mk)
            where p.id = u.id`,
            toUpd.map(p => p.id), toUpd.map(p => p.name), toUpd.map(p => p.unit), toUpd.map(p => p.price), toUpd.map(p => p.active), toUpd.map(p => p.category), toUpd.map(p => p.so), toUpd.map(p => p.barcode), toUpd.map(p => p.market));
        }
        if (toIns.length) {
          await run(`insert into kk_products (branch_id, code, name, unit, price, source, active, category, sort_order, barcode, market)
            select null, u.code, u.name, u.unit, u.price, 'tong', u.active, u.cat, u.so, u.bc, u.mk
            from unnest(?::text[], ?::text[], ?::text[], ?::bigint[], ?::int[], ?::text[], ?::int[], ?::text[], ?::int[]) as u(code, name, unit, price, active, cat, so, bc, mk)`,
            toIns.map(p => p.code), toIns.map(p => p.name), toIns.map(p => p.unit), toIns.map(p => p.price), toIns.map(p => p.active), toIns.map(p => p.category), toIns.map(p => p.so), toIns.map(p => p.barcode), toIns.map(p => p.market));
        }
      }
      return { ok: true, count: list.length };
    });
  }

  // ---------- Cloudflare: mỗi yêu cầu gọi handle(request, { db, assets, waitUntil }) ----------
  const json = (status, data, headers = {}) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
  const secretOk = (request, what) => { if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET cho KIỂM KHO CN', 503); if (!sameSecret(request.headers.get('x-sync-secret'), syncSecret)) throw bad('Khóa bí mật không đúng', 403); };
  const readBody = async (request, max = 100e3) => {
    const text = await request.text(); if (text.length > max) throw bad('Dữ liệu quá lớn', 413);
    try { return text ? JSON.parse(text) : {}; } catch { throw bad('Dữ liệu gửi lên không đúng dạng'); }
  };
  async function handle(request, { db, assets, waitUntil }) {
    return als.run({ db, request, waitUntil }, async () => {
      const url = new URL(request.url), P = url.pathname, M = request.method, secure = url.protocol === 'https:' ? '; Secure' : '';
      try {
        if (P === '/sso' && M === 'GET') { // KẺNG BBQ TỔNG: đăng nhập một lần bằng mã 30 giây ký SYNC_SECRET; không có tên tài khoản trong mã thì vào bằng tài khoản quản lý chuỗi
          try {
            const p = await verifySsoWeb(url.searchParams.get('code'), syncSecret, 'kiemkho');
            const token = crypto.randomBytes(24).toString('hex'), createdAt = now().toISOString();
            const wantsHtml = (request.headers.get('accept') || '').includes('text/html') && typeof assets === 'function';
            const uSql = p.a
              ? "with u as (select * from kk_users where username = ? and active = 1 limit 1), ins as (insert into kk_sessions (token, user_id, created_at) select ?, u.id, ? from u returning user_id) select u.* from u join ins on ins.user_id = u.id"
              : "with u as (select * from kk_users where branch_id is null and role = 'quanly' and active = 1 order by (username = 'admin') desc, id limit 1), ins as (insert into kk_sessions (token, user_id, created_at) select ?, u.id, ? from u returning user_id) select u.* from u join ins on ins.user_id = u.id";
            const uArgs = p.a ? [p.a, token, createdAt] : [token, createdAt];
            const [u, assetRes, allBr] = wantsHtml
              ? await Promise.all([
                  q1(uSql, ...uArgs),
                  Promise.resolve().then(() => assets(new Request(new URL('/', request.url)))).catch(() => null),
                  activeBranches(),
                ])
              : [await q1(uSql, ...uArgs), null, null];
            if (!u) throw Object.assign(new Error('Trang này chưa có tài khoản quản lý chuỗi'), { status: 403 });
            const cookie = `sid_kk=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`;
            const scVal = scSecret ? await signSession(scSecret, SC_SCOPE, token, slimUser(u), 180) : '';
            const ssoCookies = [cookie, ...(scVal ? [cookieStr('sc_kk', scVal, { maxAge: 180, secure: url.protocol === 'https:' })] : [])];
            if (wantsHtml && assetRes?.ok && (assetRes.headers.get('content-type') || '').includes('text/html')) {
              const html = await assetRes.text();
              if (html.includes('</head>')) {
                const branches = u.branch_id ? allBr.filter(b => b.id === u.branch_id) : allBr;
                const mePayload = { user: pub(u), chain: isChain(u), mgr: isMgr(u), demo, branches };
                const safeJson = v => JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
                const boot = `<script>history.replaceState(null,"","/");try{sessionStorage.setItem("me:v1",JSON.stringify(Object.assign(${safeJson(mePayload)},{_ssoAt:Date.now()})));}catch{}</script>`;
                const h = new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
                for (const c of ssoCookies) h.append('Set-Cookie', c);
                return new Response(html.replace('</head>', boot + '</head>'), { status: 200, headers: h });
              }
            }
            const rh = new Headers({ Location: '/', 'Cache-Control': 'no-store' });
            for (const c of ssoCookies) rh.append('Set-Cookie', c);
            return new Response(null, { status: 302, headers: rh });
          } catch (e) { return new Response(ssoFail(e.status ? e.message : 'Lỗi máy chủ'), { status: e.status || 500, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }); }
        }
        if ((P === '/internal/sync' || P === '/internal/products') && M === 'POST') { secretOk(request); return json(200, P === '/internal/sync' ? await sync(await readBody(request)) : await syncProducts(await readBody(request, 2e6))); }
        if (P === '/internal/summary' && M === 'GET') { // Dashboard Tổng đọc số liệu tổng hợp (chỉ đọc)
          secretOk(request);
          const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 7, 1), 90), branch = Number(url.searchParams.get('branch')) || 0, fresh = url.searchParams.get('fresh') === '1';
          const out = await edgeCacheJson(request, waitUntil, `kk:sum:${days}:${branch}`, 300, () => kkSummary(q, { today: todayStr(), days, branch }), { bypass: fresh, swrMs: 30_000 });
          return json(200, out);
        }
        if (!P.startsWith('/api/')) return assets ? assets(request) : new Response('Không tìm thấy', { status: 404 });
        const exact = exactRoutes.get(M + ' ' + P);
        const route = exact ? { r: exact, m: { groups: {} } } : paramRoutes.map(r => r.method === M && { r, m: r.re.exec(P) }).find(x => x && x.m);
        if (!route) throw bad('Không tìm thấy', 404);
        let body = {};
        if (M === 'POST') { const maxBody = ['/api/opening', '/api/plan', '/api/check/save', '/api/adjust'].includes(P) ? 1_000_000 : 100e3; body = await readBody(request, maxBody); const origin = request.headers.get('origin'); if (origin && new URL(origin).host !== url.host) throw bad('Nguồn gửi không hợp lệ', 403); }
        const hdr = new Headers(), res = { setHeader: (k, v) => hdr.append(k, v) };
        const isSession = P === '/api/auth/session' && M === 'GET';
        const forceDb = (M !== 'GET' && M !== 'HEAD') || P === '/api/auth/me' || isSession || P === '/api/auth/password';
        const req = { headers: Object.fromEntries(request.headers) }, user = (route.r.open && !isSession) ? null : await userFrom(req, { forceDb, hdr });
        if (!route.r.open && !user) {
          const eh = new Headers({ 'Cache-Control': 'no-store' });
          for (const c of hdr.getSetCookie()) eh.append('Set-Cookie', c + secure);
          return Response.json({ error: 'Vui lòng đăng nhập' }, { status: 401, headers: eh });
        }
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

