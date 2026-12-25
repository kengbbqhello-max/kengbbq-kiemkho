// KIỂM KHO CN v1 (Kẻng BBQ): web admin phụ của chuỗi, kiểm xuất nhập tồn tại từng chi nhánh.
//   - Tài khoản do KẺNG BBQ TỔNG tạo và đẩy sang /internal/sync. Vai trò: quanly (không gắn chi nhánh = TỔNG, chỉ xem), quanly/leader/nhanvien gắn một chi nhánh.
//   - Hàng nhập: nhập tay hoặc quét QR trên bill Kho Tổng xuất (QR có chữ ký HMAC bằng SYNC_SECRET, mỗi bill chỉ nhận một lần).
//   - Cuối ngày nhân viên kiểm kho: xuất dùng = tồn đầu + nhập - hủy đã duyệt - tồn thực tế. Giá nhập = giá bán Kho Tổng trên bill hoặc nhập tay (chỉ quản lý/leader thấy giá).
//   node server.js           → dữ liệu thật ở data/kiemkho.db
//   node server.js --demo    → dữ liệu mẫu trong bộ nhớ
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { kkSummary } from './summary.js';
import { verifySso, ssoFail } from './sso.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url)), PUBLIC = path.join(ROOT, 'public');

// ---------- tiện ích ----------
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m, s = 400) => new HttpError(s, m);
const str = (v, name, max = 100, req = true) => { const s = String(v ?? '').trim(); if (req && !s) throw bad(`Thiếu ${name}`); if (s.length > max) throw bad(`${name} quá dài`); return s; };
const int = (v, name, { min = 0, max = 1e12 } = {}) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} không hợp lệ`); return n; };
const r3 = x => Math.round(x * 1000) / 1000;
const qty = (v, name, { min = 0.001, max = 1e6 } = {}) => { const n = Number(v); if (v === '' || v === null || !Number.isFinite(n) || n < min || n > max) throw bad(`${name} không hợp lệ`); return r3(n); };
const money = (v, name = 'giá') => { const n = Number(v ?? 0); if (!Number.isFinite(n) || n < 0 || n > 1e10) throw bad(`${name} không hợp lệ`); return Math.round(n); };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const date = (v, name = 'ngày') => { if (!DATE.test(String(v)) || Number.isNaN(Date.parse(v))) throw bad(`${name} không hợp lệ`); return String(v); };
const dateStr = d => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const hashPw = pw => { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); };
const checkPw = (pw, h) => { const [salt, key] = String(h).split(':'); if (!salt || !key) return false; const a = crypto.scryptSync(pw, salt, 32), b = Buffer.from(key, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const USERNAME = /^[a-z0-9._-]{3,30}$/;
export const ROLES = ['quanly', 'leader', 'nhanvien'];
export const SOLUTIONS = { huy: 'Hủy bỏ', doitra: 'Đổi trả nhà cung cấp', giamgia: 'Giảm giá bán nhanh', noibo: 'Dùng nội bộ' };
// Chữ ký bill: Kho Tổng ký bằng SYNC_SECRET khi in QR. Mã QR là JSON {code, branch_id, date, items:[{code,name,unit,qty,price}], sig}.
export const signBill = (secret, b) => crypto.createHmac('sha256', secret).update([b.code, b.branch_id, b.date, ...b.items.map(i => `${i.code}:${i.qty}:${i.price}`)].join('|')).digest('hex');
const sameSecret = (got, want) => { const a = Buffer.from(String(got || '')), b = Buffer.from(String(want || '')); return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b); };

export function createApp({ dbPath = ':memory:', demo = false, seed, syncSecret = '', khoUrl = '', fetchFn = fetch } = {}) {
  const db = new DatabaseSync(dbPath);
  db.exec(`create table if not exists users (id integer primary key autoincrement, username text unique not null, name text not null, role text not null default 'nhanvien', pass text not null, branch_id integer, active integer not null default 1);
    create table if not exists sessions (token text primary key, user_id integer not null, created_at text not null);
    create table if not exists branches (id integer primary key, name text not null, address text not null default '', active integer not null default 1);
    create table if not exists products (id integer primary key autoincrement, branch_id integer, code text not null, name text not null, unit text not null, price integer not null default 0, source text not null default 'cn', active integer not null default 1);
    create unique index if not exists ux_prod on products (ifnull(branch_id, 0), code);
    create table if not exists stock (branch_id integer not null, product_id integer not null, open_qty real not null default 0, in_qty real not null default 0, huy_qty real not null default 0, price integer not null default 0, primary key (branch_id, product_id));
    create table if not exists bill_diffs (id integer primary key autoincrement, branch_id integer not null, code text not null, items text not null, note text not null default '', created_by integer, created_at text not null, unique (branch_id, code));
    create table if not exists receipts (id integer primary key autoincrement, branch_id integer not null, date text not null, source text not null, code text not null default '', note text not null default '', user_id integer, created_at text not null);
    create unique index if not exists ux_rcode on receipts (branch_id, code) where code <> '';
    create table if not exists receipt_items (receipt_id integer not null, product_id integer not null, qty real not null, price integer not null default 0);
    create table if not exists checks (id integer primary key autoincrement, branch_id integer not null, date text not null, status text not null default 'mo', closed_by integer, closed_at text, unique (branch_id, date));
    create table if not exists check_lines (check_id integer not null, product_id integer not null, actual real not null, primary key (check_id, product_id));
    create table if not exists closes (check_id integer not null, branch_id integer not null, date text not null, product_id integer not null, open_qty real not null, in_qty real not null, huy_qty real not null, actual_qty real not null, used_qty real not null, price integer not null default 0, primary key (check_id, product_id));
    create index if not exists ix_closes on closes (branch_id, date);
    create table if not exists waste (id integer primary key autoincrement, branch_id integer not null, product_id integer not null, qty real not null, reason text not null, status text not null default 'cho', solution text not null default '', response text not null default '', price integer not null default 0, created_by integer, created_at text not null, decided_by integer, decided_at text);
    create index if not exists ix_waste on waste (branch_id, status);`);
  db.exec('create table if not exists categories (name text primary key, sort_order integer not null default 0)'); // thứ tự nhóm hàng (đồng bộ từ Kho Tổng)
  for (const c of ["category text not null default ''", 'sort_order integer not null default 0', "barcode text not null default ''", 'market integer not null default 0']) try { db.exec('alter table products add column ' + c); } catch {} // v1.1: phân loại, thứ tự, mã vạch, hàng giá chợ
  db.exec('create table if not exists branch_categories (branch_id integer not null, name text not null, primary key (branch_id, name))'); // phân loại do quản lý/leader chi nhánh tự thêm
  db.exec('create table if not exists min_stock (branch_id integer not null, product_id integer not null, min_qty real not null, primary key (branch_id, product_id))'); // tồn tối thiểu từng sản phẩm ở từng chi nhánh
  db.exec('create table if not exists buy_plan (branch_id integer not null, product_id integer not null, qty real not null, user_id integer, updated_at text not null, primary key (branch_id, product_id))'); // số lượng dự kiến mua
  db.exec('create table if not exists opening (branch_id integer not null, product_id integer not null, qty real not null, price integer not null default 0, user_id integer, updated_at text not null, primary key (branch_id, product_id))'); // tồn đầu kỳ: ai nhập, lúc nào
  db.exec('create table if not exists audit (id integer primary key autoincrement, branch_id integer not null, user_id integer, at text not null, what text not null, before_text text not null default \'\', after_text text not null default \'\')'); // lịch sử sửa số liệu
  db.exec('create table if not exists branch_price (branch_id integer not null, product_id integer not null, price integer not null, primary key (branch_id, product_id))'); // giá mặc định riêng của chi nhánh
  const q = (sql, ...a) => db.prepare(sql).all(...a), q1 = (sql, ...a) => db.prepare(sql).get(...a), run = (sql, ...a) => db.prepare(sql).run(...a);
  const tx = fn => { db.exec('begin'); try { const r = fn(); db.exec('commit'); return r; } catch (e) { db.exec('rollback'); throw e; } };
  const now = () => new Date(), todayStr = () => dateStr(now());
  let firstAdminNote = '';
  if (!q1('select 1 from users')) {
    const pw = demo ? 'demo1234' : crypto.randomBytes(5).toString('hex');
    run("insert into users (username, name, role, pass) values ('admin', 'Quản lý chuỗi', 'quanly', ?)", hashPw(pw)); if (!demo) firstAdminNote = pw;
  }
  if (seed) seed({ run, q, q1, hashPw, addDays, today: todayStr(), signBill });

  // ---------- phiên đăng nhập, quyền ----------
  const parseCookie = h => Object.fromEntries(String(h || '').split(';').map(s => s.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, v.join('=')]));
  const userFrom = req => { const t = parseCookie(req.headers.cookie).sid_kk; return t ? q1('select u.* from sessions s join users u on u.id = s.user_id where s.token = ? and u.active = 1', t) : null; };
  const pub = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, branch_id: u.branch_id ?? null });
  const activeBranches = () => q('select id, name, address from branches where active = 1 order by id');
  const isChain = u => !u.branch_id && u.role === 'quanly';
  const isMgr = u => u.role !== 'nhanvien'; // quản lý, leader và tổng: xem giá, báo cáo, duyệt
  const needMgr = u => { if (!isMgr(u)) throw bad('Chỉ quản lý và leader được làm việc này', 403); };
  const scopeIds = (user, req, query) => {
    const all = activeBranches().map(b => b.id); if (user.branch_id) return all.includes(user.branch_id) ? [user.branch_id] : [];
    const pick = String(req.headers['x-branch'] || query.branch || 'all'); if (pick === 'all') return all;
    const id = Number(pick); if (!all.includes(id)) throw bad('Chi nhánh không hợp lệ'); return [id];
  };
  const writeBranch = user => { if (!user.branch_id || !q1('select 1 from branches where id = ? and active = 1', user.branch_id)) throw bad('Tài khoản tổng chỉ xem, hãy đăng nhập tài khoản của chi nhánh để thao tác', 403); return user.branch_id; };
  const inList = ids => ids.length ? ids.join(',') : '0';
  const visible = (branchId, id) => q1('select * from products where id = ? and active = 1 and (branch_id is null or branch_id = ?)', id, branchId);
  const avail = r => r3(r.open_qty + r.in_qty - r.huy_qty);
  const PORD = "ifnull((select sort_order from categories c where c.name = p.category), 9999), p.category, p.sort_order, p.name"; // sắp xếp theo phân loại rồi thứ tự hàng
  const priceOf = r => r.price || r.pprice || 0;

  // ---------- hàng hóa, tồn kho ----------
  function upsertStock(b, productId, { inQty = 0, price = 0 }) {
    const p = q1('select coalesce((select price from branch_price bp where bp.branch_id = ? and bp.product_id = x.id), x.price) price from products x where x.id = ?', b, productId), s = q1('select * from stock where branch_id = ? and product_id = ?', b, productId), np = price > 0 ? price : s?.price || p.price || 0;
    if (s) run('update stock set in_qty = in_qty + ?, price = ? where branch_id = ? and product_id = ?', inQty, np, b, productId);
    else run('insert into stock (branch_id, product_id, in_qty, price) values (?,?,?,?)', b, productId, inQty, np);
  }
  const productOut = (p, mgr) => ({ id: p.id, code: p.code, name: p.name, unit: p.unit, category: p.category, barcode: p.barcode, market: !!p.market, source: p.source, own: p.branch_id != null, ...(mgr ? { price: p.price } : {}) });
  const minMap = ids => new Map(q(`select * from min_stock where branch_id in (${inList(ids)})`).map(m => [m.branch_id + ':' + m.product_id, m.min_qty]));
  // Hàng đang dưới tồn min (so với tồn hiện tại sau kiểm kho và nhập hàng). Hàng chưa từng nhập coi như tồn 0.
  function lowItems(ids) {
    const br = activeBranches();
    return q(`select m.*, p.code, p.name, p.unit, p.category, p.branch_id pb, (select open_qty + in_qty - huy_qty from stock s where s.branch_id = m.branch_id and s.product_id = m.product_id) cur, (select qty from buy_plan bp where bp.branch_id = m.branch_id and bp.product_id = m.product_id) plan from min_stock m join products p on p.id = m.product_id where m.branch_id in (${inList(ids)}) and m.min_qty > 0 and p.active = 1 order by ${PORD}, m.branch_id`)
      .map(r => ({ branch_id: r.branch_id, branch: br.find(b => b.id === r.branch_id)?.name || '', product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, source: r.pb == null ? 'tong' : 'cn', qty: r3(r.cur ?? 0), min: r.min_qty, plan: r.plan ?? null }))
      .filter(r => r.qty < r.min);
  }
  function stockRows(ids, mgr) {
    const mins = minMap(ids);
    const rows = q(`select s.*, p.code, p.name, p.unit, p.category, p.price pprice from stock s join products p on p.id = s.product_id where s.branch_id in (${inList(ids)}) and p.active = 1 order by ${PORD}, s.branch_id`);
    return rows.map(r => { const qn = avail(r), mn = mins.get(r.branch_id + ':' + r.product_id) || 0; return { branch_id: r.branch_id, product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, qty: qn, min: mn, low: mn > 0 && qn < mn, ...(mgr ? { price: priceOf(r), value: Math.round(qn * priceOf(r)), no_price: !priceOf(r) } : {}) }; });
  }

  // ---------- phiếu nhập ----------
  function addReceipt(b, user, { source, code = '', note = '', items }) {
    return tx(() => {
      const id = Number(run('insert into receipts (branch_id, date, source, code, note, user_id, created_at) values (?,?,?,?,?,?,?)', b, todayStr(), source, code, note, user.id, now().toISOString()).lastInsertRowid);
      for (const it of items) { run('delete from buy_plan where branch_id = ? and product_id = ?', b, it.product_id); /* đã nhập hàng thì hết dự kiến */ run('insert into receipt_items (receipt_id, product_id, qty, price) values (?,?,?,?)', id, it.product_id, it.qty, it.price); upsertStock(b, it.product_id, { inQty: it.qty, price: it.price }); }
      return id;
    });
  }
  function parseBill(text, b) {
    let bill; try { bill = JSON.parse(String(text)); } catch { throw bad('Mã QR không phải bill của Kho Tổng'); }
    if (!bill || typeof bill !== 'object' || !Array.isArray(bill.items) || !bill.items.length || bill.items.length > 300) throw bad('Mã QR không phải bill của Kho Tổng');
    if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET nên chưa nhận được bill QR', 503);
    const clean = { code: str(bill.code, 'mã bill', 60), branch_id: int(bill.branch_id, 'chi nhánh', { min: 1 }), date: date(bill.date, 'ngày bill'),
      items: bill.items.map(i => ({ code: str(i.code, 'mã hàng', 40), name: str(i.name, 'tên hàng', 120, false) || String(i.code), unit: str(i.unit, 'đơn vị', 20, false), qty: qty(i.qty, 'số lượng'), price: money(i.price) })) };
    if (!sameSecret(bill.sig, signBill(syncSecret, clean))) throw bad('Bill không hợp lệ (sai chữ ký). Hãy quét lại mã QR do Kho Tổng xuất.', 403);
    if (clean.branch_id !== b) { const o = q1('select name from branches where id = ?', clean.branch_id), me = q1('select name from branches where id = ?', b); throw bad(`SAI CHI NHÁNH: bill ${clean.code} xuất cho ${o ? o.name : 'chi nhánh số ' + clean.branch_id}, không phải ${me ? me.name : 'chi nhánh của bạn'}. Không nhập kho.`, 403); }
    return clean;
  }
  function productByCode(b, code, mk) {
    return q1('select * from products where active = 1 and code = ? and (branch_id is null or branch_id = ?) order by branch_id is null desc', code, b) || mk();
  }

  // ---------- phiếu kiểm kho cuối ngày ----------
  const checkOf = (b, d) => q1('select * from checks where branch_id = ? and date = ?', b, d);
  function checkView(user, b, d) {
    const mgr = isMgr(user), ck = checkOf(b, d), done = ck?.status === 'chot';
    if (done) {
      const rows = q(`select c.*, p.code, p.name, p.unit, p.category from closes c join products p on p.id = c.product_id where c.check_id = ? order by ${PORD}`, ck.id);
      return { date: d, branch_id: b, status: 'chot', closed_at: ck.closed_at, closed_by: q1('select name from users where id = ?', ck.closed_by)?.name || '',
        lines: rows.map(r => ({ product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, actual: r.actual_qty, ...(mgr ? { open: r.open_qty, in: r.in_qty, huy: r.huy_qty, book: r3(r.open_qty + r.in_qty - r.huy_qty), used: r.used_qty, price: r.price, used_value: Math.round(r.used_qty * r.price) } : {}) })) };
    }
    const draft = new Map(ck ? q('select product_id, actual from check_lines where check_id = ?', ck.id).map(r => [r.product_id, r.actual]) : []);
    const rows = q(`select s.*, p.code, p.name, p.unit, p.category, p.price pprice from stock s join products p on p.id = s.product_id where s.branch_id = ? and p.active = 1 order by ${PORD}`, b);
    const mins = minMap([b]);
    return { date: d, branch_id: b, status: 'mo', lines: rows.map(r => ({ product_id: r.product_id, code: r.code, name: r.name, unit: r.unit, category: r.category, min: mins.get(b + ':' + r.product_id) || 0, actual: draft.get(r.product_id) ?? null, ...(mgr ? { book: avail(r) } : {}) })) }; // nhân viên kiểm "mù": không thấy sổ sách nên không suy ra được lượng xuất dùng
  }

  // ---------- API ----------
  const routes = [];
  const R = (method, pattern, fn, open = false) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn, open });
  const kkHint = () => (demo ? 'Tài khoản demo: admin (TỔNG, xem tất cả chi nhánh), ql1 (quản lý Q1), lead1 (leader Q1), nv1 (nhân viên Q1), ql2, nv2 (Quận 3), ql3 (Quận 7 mới mở, thử tồn đầu kỳ) · Mật khẩu: demo1234' : '');
  const kkMe = user => ({ user: pub(user), chain: isChain(user), mgr: isMgr(user), demo, branches: user.branch_id ? activeBranches().filter(b => b.id === user.branch_id) : activeBranches() });
  R('GET', '/api/auth/hint', () => ({ hint: kkHint() }), true);
  R('GET', '/api/auth/session', ({ user }) => (user ? { authenticated: true, ...kkMe(user) } : { authenticated: false, user: null, hint: kkHint() }), true);
  R('POST', '/api/auth/login', ({ body }, res) => {
    const u = q1('select * from users where username = ?', String(body.username ?? '').trim().toLowerCase());
    if (!u || !u.active || !checkPw(String(body.password ?? ''), u.pass)) throw bad('Sai tên đăng nhập hoặc mật khẩu', 401);
    const token = crypto.randomBytes(24).toString('hex'); run('insert into sessions values (?, ?, ?)', token, u.id, now().toISOString());
    res.setHeader('Set-Cookie', `sid_kk=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}`); return { ok: true };
  }, true);
  R('POST', '/api/auth/logout', ({ req }, res) => { const t = parseCookie(req.headers.cookie).sid_kk; if (t) run('delete from sessions where token = ?', t); res.setHeader('Set-Cookie', 'sid_kk=; HttpOnly; Path=/; Max-Age=0'); return { ok: true }; }, true);
  R('GET', '/api/auth/me', ({ user }) => kkMe(user));
  R('POST', '/api/auth/password', ({ user, body }) => {
    if (!checkPw(String(body.old_password ?? ''), user.pass)) throw bad('Mật khẩu hiện tại không đúng', 403); const n = String(body.new_password ?? ''); if (n.length < 6) throw bad('Mật khẩu mới tối thiểu 6 ký tự');
    run('update users set pass = ? where id = ?', hashPw(n), user.id); return { ok: true };
  });

  // tổng quan: trạng thái từng chi nhánh hôm nay
  R('GET', '/api/overview', ({ user, req, query }) => {
    needMgr(user); const ids = scopeIds(user, req, query), t = todayStr(), mgr = isMgr(user), br = activeBranches().filter(b => ids.includes(b.id));
    return { today: t, branches: br.map(b => {
      const ck = checkOf(b.id, t), st = stockRows([b.id], mgr), out = { id: b.id, name: b.name, check: ck?.status === 'chot' ? 'chot' : 'mo', items: st.length, low_count: lowItems([b.id]).length, receipts_today: q1('select count(*) n from receipts where branch_id = ? and date = ?', b.id, t).n, waste_pending: q1("select count(*) n from waste where branch_id = ? and status = 'cho'", b.id).n };
      if (isChain(user)) { out.stock_value = st.reduce((s, r) => s + r.value, 0); // dashboard tổng (tiền, tổng chuỗi): chỉ quản lý chuỗi out.no_price = st.filter(r => r.no_price).length;
        out.used_7d = q1('select ifnull(sum(used_qty * price), 0) v from closes where branch_id = ? and date between ? and ?', b.id, addDays(t, -6), t).v; }
      return out; }) };
  });

  // phân loại: nhóm của Kho Tổng (chỉ đọc) và nhóm chi nhánh tự thêm (chỉ quản lý, leader)
  const catExists = (b, name) => q1('select 1 from categories where name = ?', name) || q1('select 1 from branch_categories where branch_id = ? and name = ?', b, name);
  R('GET', '/api/categories', ({ user, req, query }) => { const ids = scopeIds(user, req, query), cnt = n => q1("select count(*) n from products where active = 1 and category = ? and branch_id in (" + inList(ids) + ')', n).n;
    return [...q('select name from categories order by sort_order, name').map(c => ({ name: c.name, own: false })), ...q(`select distinct name from branch_categories where branch_id in (${inList(ids)}) order by name`).map(c => ({ name: c.name, own: true }))].map(c => ({ ...c, own_products: c.own ? cnt(c.name) : 0 })); });
  R('POST', '/api/categories', ({ user, body }) => { needMgr(user); const b = writeBranch(user), name = str(body.name, 'tên phân loại', 40); if (catExists(b, name)) throw bad('Phân loại này đã có'); run('insert into branch_categories (branch_id, name) values (?,?)', b, name); return { ok: true }; });
  R('POST', '/api/categories/delete', ({ user, body }) => { needMgr(user); const b = writeBranch(user), name = str(body.name, 'tên phân loại', 40); if (!q1('select 1 from branch_categories where branch_id = ? and name = ?', b, name)) throw bad('Chỉ xóa được phân loại do chi nhánh tự thêm', 403);
    if (q1('select 1 from products where active = 1 and branch_id = ? and category = ?', b, name)) throw bad('Còn sản phẩm thuộc phân loại này, hãy chuyển sản phẩm sang phân loại khác trước', 409); run('delete from branch_categories where branch_id = ? and name = ?', b, name); return { ok: true }; });

  // sản phẩm
  R('GET', '/api/products', ({ user, req, query }) => {
    const ids = scopeIds(user, req, query), mgr = isMgr(user), mins = minMap(ids); // tồn min chỉ hiện khi xem một chi nhánh
    const bp = new Map(ids.length === 1 ? (q('select product_id, price from branch_price where branch_id = ?', ids[0])).map(x => [x.product_id, x.price]) : []);
    return q(`select p.* from products p where p.active = 1 and (p.branch_id is null or p.branch_id in (${inList(ids)})) order by ${PORD}`).map(p => ({ ...productOut(p, mgr), ...(mgr && bp.has(p.id) ? { price: bp.get(p.id), branch_price: true } : {}), ...(ids.length === 1 ? { min: mins.get(ids[0] + ':' + p.id) || 0 } : {}) }));
  });
  R('POST', '/api/min', ({ user, body }) => { // quản lý/leader đặt tồn tối thiểu cho sản phẩm ở chi nhánh mình; 0 là bỏ cảnh báo
    needMgr(user); const b = writeBranch(user), pid = int(body.product_id, 'hàng', { min: 1 }), mn = qty(body.min_qty, 'tồn min', { min: 0 }); if (!visible(b, pid)) throw bad('Không tìm thấy hàng', 404);
    if (mn === 0) run('delete from min_stock where branch_id = ? and product_id = ?', b, pid);
    else run('insert into min_stock (branch_id, product_id, min_qty) values (?,?,?) on conflict(branch_id, product_id) do update set min_qty = excluded.min_qty', b, pid, mn);
    return { ok: true };
  });
  R('POST', '/api/plan', ({ user, body }) => { // lưu số lượng dự kiến mua; dòng nào để trống hoặc 0 thì xóa, không bắt buộc nhập đủ
    needMgr(user); const b = writeBranch(user), items = Array.isArray(body.items) ? body.items : []; if (items.length > 500) throw bad('Quá nhiều dòng');
    return tx(() => { let saved = 0, cleared = 0; for (const i of items) { const pid = int(i.product_id, 'hàng', { min: 1 }); if (!visible(b, pid)) throw bad('Có mặt hàng không tồn tại', 404);
      if (i.qty === '' || i.qty === null || i.qty === undefined || Number(i.qty) === 0) { run('delete from buy_plan where branch_id = ? and product_id = ?', b, pid); cleared++; }
      else { run('insert into buy_plan (branch_id, product_id, qty, user_id, updated_at) values (?,?,?,?,?) on conflict(branch_id, product_id) do update set qty = excluded.qty, user_id = excluded.user_id, updated_at = excluded.updated_at', b, pid, qty(i.qty, 'số lượng dự kiến'), user.id, now().toISOString()); saved++; } }
      return { ok: true, saved, cleared }; });
  });
  R('GET', '/api/low', ({ user, req, query }) => { needMgr(user); return lowItems(scopeIds(user, req, query)); });
  R('POST', '/api/products', ({ user, body }) => {
    needMgr(user); const b = writeBranch(user), code = str(body.code, 'mã hàng', 40).toUpperCase(), name = str(body.name, 'tên hàng', 120), unit = str(body.unit, 'đơn vị', 20), price = money(body.price), category = str(body.category, 'phân loại', 40, false), id = Number(body.id) || 0; if (category && !catExists(b, category)) throw bad('Phân loại chưa có. Hãy bấm "Thêm phân loại" trước.');
    if (id) { const p = q1('select * from products where id = ? and branch_id = ?', id, b); if (!p) throw bad('Chỉ sửa được hàng do chi nhánh tự thêm', 403);
      if (q1('select 1 from products where branch_id = ? and code = ? and id <> ?', b, code, id)) throw bad('Mã hàng đã có'); run('update products set code = ?, name = ?, unit = ?, price = ?, category = ? where id = ?', code, name, unit, price, category, id); return { id }; }
    if (q1('select 1 from products where active = 1 and code = ? and (branch_id is null or branch_id = ?)', code, b)) throw bad('Mã hàng đã có (có thể trùng hàng đồng bộ từ Kho Tổng)');
    return { id: Number(run("insert into products (branch_id, code, name, unit, price, category, source) values (?,?,?,?,?,?,'cn')", b, code, name, unit, price, category).lastInsertRowid) };
  });
  R('POST', '/api/products/:id/delete', ({ user, params }) => { needMgr(user); const b = writeBranch(user); if (!q1('select 1 from products where id = ? and branch_id = ?', int(params.id, 'hàng', { min: 1 }), b)) throw bad('Chỉ xóa được hàng do chi nhánh tự thêm', 403); run('update products set active = 0 where id = ?', Number(params.id)); return { ok: true }; });
  R('POST', '/api/stock/price', ({ user, body }) => { // quản lý/leader đặt giá nhập hiện tại của một mặt hàng ở chi nhánh
    needMgr(user); const b = writeBranch(user), pid = int(body.product_id, 'hàng', { min: 1 }); if (!visible(b, pid)) throw bad('Không tìm thấy hàng', 404);
    upsertStock(b, pid, { price: money(body.price) }); run('update stock set price = ? where branch_id = ? and product_id = ?', money(body.price), b, pid); return { ok: true };
  });
  R('GET', '/api/stock', ({ user, req, query }) => {
    const ids = scopeIds(user, req, query), mgr = isMgr(user), rows = stockRows(ids, mgr), br = activeBranches();
    // nhân viên chỉ cần danh sách hàng để báo hủy: không trả số tồn (giữ kiểm kho "mù")
    if (!mgr) return { rows: rows.map(({ qty, min, low, ...r }) => r) };
    return { rows, ...(mgr ? { by_branch: br.filter(b => ids.includes(b.id)).map(b => { const r = rows.filter(x => x.branch_id === b.id); return { id: b.id, name: b.name, items: r.length, value: r.reduce((s, x) => s + x.value, 0) }; }), total_value: rows.reduce((s, x) => s + x.value, 0) } : {}) };
  });

  // nhập hàng
  const receiptOut = (r, mgr) => { const items = q('select i.*, p.code, p.name, p.unit from receipt_items i join products p on p.id = i.product_id where i.receipt_id = ?', r.id);
    return { id: r.id, branch_id: r.branch_id, date: r.date, source: r.source, code: r.code, note: r.note, by: q1('select name from users where id = ?', r.user_id)?.name || '', created_at: r.created_at,
      items: items.map(i => ({ product_id: i.product_id, code: i.code, name: i.name, unit: i.unit, qty: i.qty, ...(mgr ? { price: i.price, value: Math.round(i.qty * i.price) } : {}) })) }; };
  R('GET', '/api/receipts', ({ user, req, query }) => {
    const ids = scopeIds(user, req, query), from = date(query.from, 'từ ngày'), to = date(query.to, 'đến ngày'), br = activeBranches(), mgr = isMgr(user);
    return q(`select * from receipts where branch_id in (${inList(ids)}) and date between ? and ? order by id desc limit 300`, from, to).map(r => ({ ...receiptOut(r, mgr), branch: br.find(b => b.id === r.branch_id)?.name || '' }));
  });
  R('POST', '/api/receipts', ({ user, body }) => {
    const b = writeBranch(user), mgr = isMgr(user), list = Array.isArray(body.items) ? body.items : []; if (!list.length || list.length > 300) throw bad('Chưa có mặt hàng nào để nhập');
    const seen = new Set(), items = list.map(i => { const pid = int(i.product_id, 'hàng', { min: 1 }); if (!visible(b, pid)) throw bad('Có mặt hàng không tồn tại', 404); if (seen.has(pid)) throw bad('Một mặt hàng bị nhập hai dòng'); seen.add(pid);
      return { product_id: pid, qty: qty(i.qty, 'số lượng'), price: mgr && i.price !== undefined && i.price !== '' ? money(i.price) : 0 }; }); // nhân viên không nhập giá: dùng giá gần nhất
    return { id: addReceipt(b, user, { source: 'tay', note: str(body.note, 'ghi chú', 300, false), items }) };
  });
  // ---------- phiếu giao từ Kho Tổng: nhận không cần quét; lệch thì quản lý/leader xác nhận rồi gửi về Kho ----------
  async function kho(path, body) {
    if (!khoUrl || !syncSecret) throw bad('Chưa nối với Kho Tổng (thiếu địa chỉ hoặc SYNC_SECRET)', 503);
    let r; try { r = await fetchFn(khoUrl.replace(/\/$/, '') + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Sync-Secret': syncSecret }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) }); }
    catch { throw bad('Không kết nối được tới Kho Tổng, thử lại sau', 502); }
    const d = await r.json().catch(() => ({})); if (!r.ok) throw bad('Kho Tổng từ chối: ' + (d.error || r.status), 502);
    return d;
  }
  const received = (b, code) => !!q1('select 1 from receipts where branch_id = ? and code = ?', b, code);
  const diffRows = b => (q('select d.id, d.code, d.items, d.note, u.name by_name from bill_diffs d left join users u on u.id = d.created_by where d.branch_id = ? order by d.id', b)).map(r => ({ ...r, items: JSON.parse(r.items) }));
  const noPrice = (user, items) => isMgr(user) ? items : items.map(({ price, ...i }) => i);
  const findBill = async (b, code) => { const bill = (await kho('/internal/bills?branch=' + b)).bills.find(x => x.code === code); if (!bill) throw bad('Không còn phiếu giao này ở Kho Tổng', 404); return bill; };
  const withActual = (lines, list) => { const m = new Map((Array.isArray(list) ? list : []).map(i => [String(i.code), i.actual])); return lines.map(l => ({ ...l, actual: m.has(l.code) ? qty(m.get(l.code), 'số lượng thực nhận', { min: 0 }) : l.actual })); };
  const differs = l => Math.abs(l.actual - l.ordered) > 1e-9;
  const stockIn = (b, user, code, lines, note = '') => {
    const items = [];
    for (const l of lines.filter(l => l.actual > 0)) { const p = productByCode(b, l.code, () => ({ id: Number((run("insert into products (branch_id, code, name, unit, price, source) values (null,?,?,?,?,'tong')", l.code, l.name || l.code, l.unit || '', l.price || 0)).lastInsertRowid) })); items.push({ product_id: p.id, qty: l.actual, price: l.price || 0 }); }
    return addReceipt(b, user, { source: 'qr', code, note, items });
  };
  R('GET', '/api/bills', async ({ user }) => {
    if (!user.branch_id) return { waiting: [], pending: [], results: [] };
    const b = writeBranch(user), pending = (diffRows(b)).map(r => ({ ...r, items: noPrice(user, r.items) }));
    let bills; try { bills = (await kho('/internal/bills?branch=' + b)).bills; } catch (e) { return { waiting: [], pending, results: [], error: e.message }; }
    const waiting = [];
    for (const x of bills) if (!pending.some(p => p.code === x.code) && !(received(b, x.code))) waiting.push({ code: x.code, date: x.date, status: x.status, items: noPrice(user, x.items) });
    return { waiting, pending, results: bills.filter(x => x.diff).map(x => ({ code: x.code, status: x.diff.status, reason: x.diff.reason, items: noPrice(user, x.diff.items || []) })) };
  });
  R('POST', '/api/bills/receive', async ({ user, body }) => {
    const b = writeBranch(user), code = str(body.code, 'mã phiếu', 60), bill = await findBill(b, code);
    if (received(b, code)) throw bad(`Phiếu ${code} đã nhập kho rồi`, 409);
    if (q1('select 1 from bill_diffs where branch_id = ? and code = ?', b, code)) throw bad(`Phiếu ${code} đang chờ quản lý xác nhận lệch`, 409);
    const lines = withActual(bill.items.map(i => ({ code: i.code, name: i.name, unit: i.unit, price: i.price, ordered: i.qty, actual: i.qty })), body.items);
    if (!lines.some(differs)) { stockIn(b, user, code, lines); return { received: true }; }
    run('insert into bill_diffs (branch_id, code, items, note, created_by, created_at) values (?,?,?,?,?,?)', b, code, JSON.stringify(lines), str(body.note, 'ghi chú', 300, false), user.id, now().toISOString());
    return { pending: true };
  });
  R('POST', '/api/bills/diffs/:id/confirm', async ({ user, params, body }) => {
    needMgr(user); const b = writeBranch(user), row = (diffRows(b)).find(r => r.id === Number(params.id)); if (!row) throw bad('Không tìm thấy phiếu chờ xác nhận', 404);
    const lines = withActual(row.items, body.items), off = lines.filter(differs);
    if (received(b, row.code)) throw bad(`Phiếu ${row.code} đã nhập kho rồi`, 409);
    // gửi Kho trước: Kho không nhận thì không đổi gì ở đây; gửi lại lần nữa Kho không tạo thêm
    if (off.length) await kho('/internal/lech', { code: row.code, branch_id: b, items: off.map(l => ({ code: l.code, actual: l.actual })), note: row.note, by: [row.by_name, user.name].filter(Boolean).join(', xác nhận: ') });
    stockIn(b, user, row.code, lines, off.length ? 'Thực nhận lệch phiếu, đã gửi Kho Tổng' : '');
    run('delete from bill_diffs where id = ?', row.id);
    return { received: true, sent: off.length };
  });
  R('POST', '/api/bills/diffs/:id/cancel', ({ user, params }) => { needMgr(user); const b = writeBranch(user); run('delete from bill_diffs where id = ? and branch_id = ?', int(params.id, 'phiếu', { min: 1 }), b); return { ok: true }; });

  // Kho từ chối báo lệch: chi nhánh đồng ý (bù kho theo phiếu giao) hoặc gửi lại kèm ghi chú.
  const rejected = async (b, code) => { const x = await findBill(b, code); if (x.diff?.status !== 'tu_choi') throw bad('Phiếu này không có báo lệch bị Kho Tổng từ chối', 409); return x.diff; };
  R('POST', '/api/bills/agree', async ({ user, body }) => {
    needMgr(user); const b = writeBranch(user), code = str(body.code, 'mã phiếu', 60), d = await rejected(b, code);
    const short = d.items.filter(l => l.ordered > l.actual), over = d.items.filter(l => l.actual > l.ordered);
    if (short.length && !(received(b, code + '-BU'))) stockIn(b, user, code + '-BU', short.map(l => ({ ...l, actual: Math.round((l.ordered - l.actual) * 1000) / 1000 })), 'Bù theo phiếu giao (đồng ý với Kho Tổng)');
    const rc = over.length && q1('select id from receipts where branch_id = ? and code = ?', b, code);
    if (rc) {
      const edits = [];
      for (const l of over) { const p = productByCode(b, l.code, () => null); if (p && q1('select 1 from receipt_items where receipt_id = ? and product_id = ?', rc.id, p.id)) edits.push({ product_id: p.id, qty: l.ordered }); }
      if (edits.length) changeReceipt(user, rc.id, edits, 'Sửa theo phiếu giao (đồng ý với Kho Tổng)');
    }
    await kho('/internal/lech-dong-y', { code, branch_id: b });
    return { ok: true };
  });
  R('POST', '/api/bills/resend', async ({ user, body }) => {
    needMgr(user); const b = writeBranch(user), code = str(body.code, 'mã phiếu', 60), note = str(body.note, 'ghi chú gửi lại', 300), d = await rejected(b, code);
    await kho('/internal/lech', { code, branch_id: b, items: d.items.map(l => ({ code: l.code, actual: l.actual })), note, by: user.name });
    return { ok: true };
  });

  R('POST', '/api/receipts/scan', ({ user, body }) => {
    const b = writeBranch(user), bill = parseBill(body.text, b);
    if (q1('select 1 from receipts where branch_id = ? and code = ?', b, bill.code)) throw bad(`Bill ${bill.code} đã nhập kho rồi, không nhập lại được`, 409);
    if (q1('select 1 from bill_diffs where branch_id = ? and code = ?', b, bill.code)) throw bad(`Bill ${bill.code} đang chờ quản lý xác nhận lệch`, 409);
    const items = bill.items.map(i => { const p = productByCode(b, i.code, () => ({ id: Number(run("insert into products (branch_id, code, name, unit, price, source) values (null,?,?,?,?,'tong')", i.code, i.name, i.unit, i.price).lastInsertRowid) })); return { product_id: p.id, qty: i.qty, price: i.price }; });
    return { id: addReceipt(b, user, { source: 'qr', code: bill.code, items }), code: bill.code, count: items.length };
  });
  if (demo) R('GET', '/api/demo/bill', ({ user }) => { const b = writeBranch(user), code = 'XK-DEMO-' + Date.now().toString(36).toUpperCase(), bill = { code, branch_id: b, date: todayStr(), items: [
    { code: 'BC01', name: 'Ba chỉ bò Mỹ', unit: 'kg', qty: 12, price: 295000 }, { code: 'RAU01', name: 'Rau xà lách', unit: 'kg', qty: 6, price: 28000 }, { code: 'NEW01', name: 'Sườn heo non', unit: 'kg', qty: 8, price: 165000 }] };
    return { text: JSON.stringify({ ...bill, sig: signBill(syncSecret, bill) }) }; });

  // ---------- quản lý, leader sửa số liệu cũ (mọi lần sửa đều ghi lịch sử) ----------
  const audit = (b, user, what, before, after) => run('insert into audit (branch_id, user_id, at, what, before_text, after_text) values (?,?,?,?,?,?)', b, user.id, now().toISOString(), what, before, after);
  const mine = (user) => { needMgr(user); return writeBranch(user); };
  // Phiếu nhập/hủy phát sinh lúc ts đã được tính vào lần chốt đầu tiên sau đó (nếu có), chưa thì còn nằm ở tồn hiện tại.
  const absorbing = (b, pid, ts) => q1("select c.* from closes c join checks k on k.id = c.check_id where c.branch_id = ? and c.product_id = ? and k.closed_at >= ? order by k.closed_at limit 1", b, pid, ts);
  const stockOk = (b, pid) => { const s = q1('select * from stock where branch_id = ? and product_id = ?', b, pid); if (s && avail(s) < 0) throw bad('Sửa như vậy thì tồn kho bị âm (đã có hàng hủy lấy từ số này)', 409); };
  const shift = (b, pid, ts, col, delta) => { // col: 'in_qty' (nhập) hoặc 'huy_qty' (hủy); số đếm thực tế giữ nguyên nên chỉ xuất dùng của lần chốt đó đổi
    if (!delta) return; const c = absorbing(b, pid, ts);
    if (c) run('update closes set ' + col + ' = ?, used_qty = ? where check_id = ? and product_id = ?', r3(c[col] + delta), r3(c.used_qty + (col === 'in_qty' ? delta : -delta)), c.check_id, pid);
    else { const s = q1('select * from stock where branch_id = ? and product_id = ?', b, pid); if (!s) return; run('update stock set ' + col + ' = ? where branch_id = ? and product_id = ?', r3(s[col] + delta), b, pid); stockOk(b, pid); }
  };
  const reprice = (b, pid, ts, from, to) => { // đổi giá thì đổi các lần chốt đang dùng giá cũ, tới lần nhập hàng kế tiếp
    if (from === to) return; const next = (q1('select min(r.created_at) t from receipts r join receipt_items i on i.receipt_id = r.id where r.branch_id = ? and i.product_id = ? and r.created_at > ?', b, pid, ts)).t;
    run('update closes set price = ? where branch_id = ? and product_id = ? and price = ? and check_id in (select id from checks where branch_id = ? and closed_at >= ? and closed_at < ?)', to, b, pid, from, b, ts, next || '9999');
    if (!next) run('update stock set price = ? where branch_id = ? and product_id = ? and price = ?', to, b, pid, from);
  };

  // phiếu nhập: sửa số lượng, giá (số lượng 0 là bỏ dòng) hoặc xóa cả phiếu
  const changeReceipt = (user, id, edits, note) => {
    const b = mine(user), r = q1('select * from receipts where id = ? and branch_id = ?', int(id, 'phiếu', { min: 1 }), b); if (!r) throw bad('Không tìm thấy phiếu', 404);
    return tx(() => {
      const rows = q('select i.*, p.name, p.unit from receipt_items i join products p on p.id = i.product_id where i.receipt_id = ?', r.id), old = new Map();
      for (const x of rows) { const o = old.get(x.product_id); old.set(x.product_id, { qty: r3((o?.qty || 0) + x.qty), price: x.price, name: x.name, unit: x.unit }); }
      const text = list => list.map(x => `${x.name}: ${x.qty} ${x.unit}, giá ${x.price}`).join('; '), after = [];
      for (const e of edits || []) if (!old.has(Number(e.product_id))) throw bad('Chỉ sửa được mặt hàng đã có trong phiếu. Hàng thiếu thì nhập phiếu mới.');
      for (const [pid, o] of old) {
        const e = edits ? edits.find(x => Number(x.product_id) === pid) : { qty: 0 };
        const n = e ? qty(e.qty, `số lượng ${o.name}`, { min: 0 }) : o.qty, price = e && e.price !== undefined && e.price !== '' && edits ? money(e.price) : o.price;
        shift(b, pid, r.created_at, 'in_qty', r3(n - o.qty)); reprice(b, pid, r.created_at, o.price, price);
        run('delete from receipt_items where receipt_id = ? and product_id = ?', r.id, pid);
        if (n > 0) { run('insert into receipt_items (receipt_id, product_id, qty, price) values (?,?,?,?)', r.id, pid, n, price); after.push({ ...o, qty: n, price }); }
      }
      if (!after.length) run('delete from receipts where id = ?', r.id); else run('update receipts set note = ? where id = ?', note ?? r.note, r.id);
      audit(b, user, `${after.length ? 'Sửa' : 'Xóa'} phiếu nhập ngày ${r.date}${r.code ? ' (bill ' + r.code + ')' : ''}`, text([...old.values()]), text(after));
      return { ok: true };
    });
  };
  R('POST', '/api/receipts/:id/edit', ({ user, params, body }) => { if (!Array.isArray(body.items)) throw bad('Thiếu danh sách hàng'); return changeReceipt(user, params.id, body.items, str(body.note, 'ghi chú', 300, false)); });
  R('POST', '/api/receipts/:id/delete', ({ user, params }) => changeReceipt(user, params.id, null));

  // sửa số đếm của một ngày đã chốt: xuất dùng ngày đó và tồn đầu của lần kế tiếp tự tính lại
  R('POST', '/api/check/edit', ({ user, body }) => {
    const b = mine(user), d = date(body.date, 'ngày'), pid = int(body.product_id, 'hàng', { min: 1 }), n = qty(body.actual, 'số đếm thực tế', { min: 0 });
    const c = q1("select c.*, k.closed_at, p.name from closes c join checks k on k.id = c.check_id join products p on p.id = c.product_id where c.branch_id = ? and c.date = ? and c.product_id = ?", b, d, pid);
    if (!c) throw bad('Không có số đã chốt của mặt hàng này trong ngày đó', 404);
    return tx(() => {
      const delta = r3(n - c.actual_qty); if (!delta) return { ok: true };
      run('update closes set actual_qty = ?, used_qty = ? where check_id = ? and product_id = ?', n, r3(c.used_qty - delta), c.check_id, pid);
      const nx = q1('select c.* from closes c join checks k on k.id = c.check_id where c.branch_id = ? and c.product_id = ? and k.closed_at > ? order by k.closed_at limit 1', b, pid, c.closed_at);
      if (nx) run('update closes set open_qty = ?, used_qty = ? where check_id = ? and product_id = ?', r3(nx.open_qty + delta), r3(nx.used_qty + delta), nx.check_id, pid);
      else { const s = q1('select * from stock where branch_id = ? and product_id = ?', b, pid); run('update stock set open_qty = ? where branch_id = ? and product_id = ?', r3(s.open_qty + delta), b, pid); stockOk(b, pid); }
      audit(b, user, `Sửa số đếm ngày ${d}: ${c.name}`, String(c.actual_qty), String(n));
      return { ok: true };
    });
  });

  // phiếu hủy: sửa số lượng, lý do hoặc xóa, kể cả phiếu đã duyệt
  const changeWaste = (user, id, body) => {
    const b = mine(user), x = q1('select w.*, p.name, p.unit from waste w join products p on p.id = w.product_id where w.id = ? and w.branch_id = ?', int(id, 'phiếu', { min: 1 }), b); if (!x) throw bad('Không tìm thấy phiếu', 404);
    const n = body ? qty(body.qty, 'số lượng') : 0, reason = body ? str(body.reason, 'lý do', 500) : '';
    return tx(() => {
      if (x.status === 'duyet') shift(b, x.product_id, x.decided_at, 'huy_qty', r3(n - x.qty));
      if (body) run('update waste set qty = ?, reason = ? where id = ?', n, reason, x.id); else run('delete from waste where id = ?', x.id);
      audit(b, user, `${body ? 'Sửa' : 'Xóa'} phiếu hủy: ${x.name}`, `${x.qty} ${x.unit}, ${x.reason}`, body ? `${n} ${x.unit}, ${reason}` : '');
      return { ok: true };
    });
  };
  R('POST', '/api/waste/:id/edit', ({ user, params, body }) => changeWaste(user, params.id, body));
  R('POST', '/api/waste/:id/delete', ({ user, params }) => changeWaste(user, params.id, null));

  // giá mặc định riêng của chi nhánh cho hàng Kho Tổng (để trống hoặc 0 là về lại giá Kho Tổng)
  R('POST', '/api/products/price', ({ user, body }) => {
    const b = mine(user), pid = int(body.product_id, 'hàng', { min: 1 }), p = visible(b, pid); if (!p || p.branch_id != null) throw bad('Chỉ đặt giá riêng cho hàng Kho Tổng', 400);
    const old = (q1('select price from branch_price where branch_id = ? and product_id = ?', b, pid))?.price ?? p.price, v = body.price === '' || body.price === null || body.price === undefined ? 0 : money(body.price);
    return tx(() => {
      if (v) run('insert into branch_price (branch_id, product_id, price) values (?,?,?) on conflict(branch_id, product_id) do update set price = excluded.price', b, pid, v); else run('delete from branch_price where branch_id = ? and product_id = ?', b, pid);
      run('update stock set price = ? where branch_id = ? and product_id = ? and price = ?', v || p.price, b, pid, old); // tồn đang tính theo giá mặc định cũ thì đổi theo
      audit(b, user, `Giá mặc định: ${p.name}`, String(old), String(v || p.price));
      return { ok: true };
    });
  });

  R('GET', '/api/audit', ({ user, req, query }) => { needMgr(user); const ids = scopeIds(user, req, query), br = activeBranches();
    return (q(`select a.*, u.name by_name from audit a left join users u on u.id = a.user_id where a.branch_id in (${inList(ids)}) order by a.id desc limit 200`)).map(x => ({ at: x.at, by: x.by_name || '', branch: br.find(b => b.id === x.branch_id)?.name || '', what: x.what, before: x.before_text, after: x.after_text })); });

  // tồn đầu kỳ: nhập được cả sau khi đã chốt, khi đó chỉ xuất dùng của lần chốt đầu tiên tính lại
  const hasClosed = b => !!q1("select 1 from checks where branch_id = ? and status = 'chot'", b);
  const firstClose = (b, pid) => q1('select c.* from closes c join checks k on k.id = c.check_id where c.branch_id = ? and c.product_id = ? order by k.closed_at limit 1', b, pid);
  R('GET', '/api/opening', ({ user, req, query }) => {
    needMgr(user); const b = checkBranch(user, req, query);
    return { branch_id: b, closed: hasClosed(b), rows: q(`select p.id product_id, p.code, p.name, p.unit, p.category, coalesce((select price from branch_price bp where bp.branch_id = ? and bp.product_id = p.id), p.price) default_price, o.qty, o.price, o.updated_at, u.name by_name from products p left join opening o on o.product_id = p.id and o.branch_id = ? left join users u on u.id = o.user_id where p.active = 1 and (p.branch_id is null or p.branch_id = ?) order by ${PORD}`, b, b, b) };
  });
  R('POST', '/api/opening', ({ user, body }) => { // lưu từng phần: chỉ gửi dòng đã đổi; để trống số lượng là bỏ dòng đó
    const b = mine(user), items = Array.isArray(body.items) ? body.items : []; if (items.length > 1000) throw bad('Quá nhiều dòng');
    const blank = v => v === '' || v === null || v === undefined;
    return tx(() => { let saved = 0, cleared = 0; const closed = hasClosed(b);
      for (const i of items) {
        const pid = int(i.product_id, 'hàng', { min: 1 }), p = visible(b, pid); if (!p) throw bad('Có mặt hàng không tồn tại', 404);
        const s = q1('select * from stock where branch_id = ? and product_id = ?', b, pid), o = q1('select * from opening where branch_id = ? and product_id = ?', b, pid);
        if (blank(i.qty)) {
          if (!blank(i.price)) throw bad(`${p.name}: có giá vốn nhưng chưa nhập số lượng`);
          if (closed) throw bad(`${p.name}: đã chốt kiểm kho nên không bỏ dòng được. Đầu kỳ không có hàng thì nhập 0.`, 409);
          run('delete from opening where branch_id = ? and product_id = ?', b, pid);
          if (s) { run('update stock set open_qty = 0 where branch_id = ? and product_id = ?', b, pid);
            if (!s.in_qty && !s.huy_qty && !q1("select 1 from waste where branch_id = ? and product_id = ? and status = 'cho'", b, pid)) run('delete from stock where branch_id = ? and product_id = ?', b, pid); }
          cleared++; continue;
        }
        const n = qty(i.qty, `số lượng ${p.name}`, { min: 0 }), price = blank(i.price) ? 0 : money(i.price), first = firstClose(b, pid);
        run('insert into opening (branch_id, product_id, qty, price, user_id, updated_at) values (?,?,?,?,?,?) on conflict(branch_id, product_id) do update set qty = excluded.qty, price = excluded.price, user_id = excluded.user_id, updated_at = excluded.updated_at', b, pid, n, price, user.id, now().toISOString());
        const def = (q1('select price from branch_price where branch_id = ? and product_id = ?', b, pid))?.price ?? p.price;
        if (first) { // đã qua lần chốt đầu: sửa lần chốt đó, tồn hiện tại không đổi
          run('update closes set open_qty = ?, used_qty = ? where check_id = ? and product_id = ?', n, r3(first.used_qty + n - first.open_qty), first.check_id, pid);
          if (price) reprice(b, pid, '', first.price, price);
          audit(b, user, `Sửa tồn đầu kỳ: ${p.name}`, `${first.open_qty} ${p.unit}, giá ${first.price}`, `${n} ${p.unit}, giá ${price || first.price}`);
        } else {
          const np = price || (s?.in_qty ? s.price : def) || 0; // giá trống: giữ giá đã nhập hàng, chưa có thì giá mặc định
          if (s) run('update stock set open_qty = ?, price = ? where branch_id = ? and product_id = ?', n, np, b, pid);
          else run('insert into stock (branch_id, product_id, open_qty, price) values (?,?,?,?)', b, pid, n, np);
          stockOk(b, pid);
          if (o) audit(b, user, `Sửa tồn đầu kỳ: ${p.name}`, `${o.qty} ${p.unit}`, `${n} ${p.unit}`);
        }
        saved++;
      }
      return { ok: true, saved, cleared }; });
  });

  // kiểm kho cuối ngày
  const checkBranch = (user, req, query) => { if (user.branch_id) return user.branch_id; const ids = scopeIds(user, req, query); if (ids.length !== 1) throw bad('Hãy chọn một chi nhánh để xem'); return ids[0]; };
  R('GET', '/api/check', ({ user, req, query }) => checkView(user, checkBranch(user, req, query), query.date ? date(query.date) : todayStr()));
  R('GET', '/api/check/history', ({ user, req, query }) => { needMgr(user); const ids = scopeIds(user, req, query), br = activeBranches();
    return q(`select c.id, c.branch_id, c.date, c.closed_at, ifnull(sum(l.used_qty * l.price), 0) used_value, count(l.product_id) items from checks c left join closes l on l.check_id = c.id where c.branch_id in (${inList(ids)}) and c.status = 'chot' group by c.id order by c.date desc, c.id desc limit 60`).map(r => ({ ...r, used_value: Math.round(r.used_value), branch: br.find(b => b.id === r.branch_id)?.name || '' })); });
  R('POST', '/api/check/save', ({ user, body }) => {
    const b = writeBranch(user), t = todayStr(); let ck = checkOf(b, t); if (ck?.status === 'chot') throw bad('Hôm nay đã chốt kiểm kho', 409);
    const lines = Array.isArray(body.lines) ? body.lines : [];
    return tx(() => { if (!ck) ck = { id: Number(run('insert into checks (branch_id, date) values (?,?)', b, t).lastInsertRowid) };
      for (const l of lines) { const pid = int(l.product_id, 'hàng', { min: 1 }); if (!q1('select 1 from stock where branch_id = ? and product_id = ?', b, pid)) throw bad('Có mặt hàng chưa có trong kho', 404);
        if (l.actual === null || l.actual === '' || l.actual === undefined) run('delete from check_lines where check_id = ? and product_id = ?', ck.id, pid);
        else run('insert into check_lines (check_id, product_id, actual) values (?,?,?) on conflict(check_id, product_id) do update set actual = excluded.actual', ck.id, pid, qty(l.actual, 'số đếm thực tế', { min: 0 })); }
      return { ok: true }; });
  });
  R('POST', '/api/check/close', ({ user }) => {
    const b = writeBranch(user), t = todayStr(), ck = checkOf(b, t); if (ck?.status === 'chot') throw bad('Hôm nay đã chốt kiểm kho', 409);
    const rows = q('select s.*, p.price pprice from stock s join products p on p.id = s.product_id where s.branch_id = ? and p.active = 1', b); if (!rows.length) throw bad('Kho chưa có hàng nào để kiểm');
    const draft = new Map(ck ? q('select product_id, actual from check_lines where check_id = ?', ck.id).map(r => [r.product_id, r.actual]) : []), miss = rows.filter(r => !draft.has(r.product_id));
    if (miss.length) throw bad(`Còn ${miss.length} mặt hàng chưa nhập số đếm. Hàng hết thì nhập 0.`);
    tx(() => {
      for (const r of rows) { const act = draft.get(r.product_id), pr = priceOf(r);
        run('insert into closes (check_id, branch_id, date, product_id, open_qty, in_qty, huy_qty, actual_qty, used_qty, price) values (?,?,?,?,?,?,?,?,?,?)', ck.id, b, t, r.product_id, r.open_qty, r.in_qty, r.huy_qty, act, r3(avail(r) - act), pr);
        run('update stock set open_qty = ?, in_qty = 0, huy_qty = 0, price = ? where branch_id = ? and product_id = ?', act, pr, b, r.product_id); }
      run("update checks set status = 'chot', closed_by = ?, closed_at = ? where id = ?", user.id, now().toISOString(), ck.id);
    });
    return { ok: true, low: isMgr(user) ? lowItems([b]) : [] }; // báo ngay những hàng dưới tồn min sau khi chốt
  });
  R('POST', '/api/check/reopen', ({ user }) => { // mở lại chỉ khi là phiếu chốt gần nhất và chưa có nhập/hủy nào phát sinh sau đó
    needMgr(user); const b = writeBranch(user), ck = q1("select * from checks where branch_id = ? and status = 'chot' order by date desc, id desc limit 1", b); if (!ck) throw bad('Chưa có phiếu nào đã chốt');
    if (q1('select 1 from receipts where branch_id = ? and created_at > ?', b, ck.closed_at) || q1("select 1 from waste where branch_id = ? and status = 'duyet' and decided_at > ?", b, ck.closed_at)) throw bad('Đã có nhập hàng hoặc duyệt hủy sau khi chốt nên không mở lại được', 409);
    return tx(() => { for (const c of q('select * from closes where check_id = ?', ck.id)) run('update stock set open_qty = ?, in_qty = ?, huy_qty = ? where branch_id = ? and product_id = ?', c.open_qty, c.in_qty, c.huy_qty, b, c.product_id);
      run('delete from closes where check_id = ?', ck.id); run("update checks set status = 'mo', closed_by = null, closed_at = null where id = ?", ck.id); return { ok: true, date: ck.date }; });
  });

  // báo cáo xuất dùng (chỉ quản lý, leader, tổng)
  R('GET', '/api/report/usage', ({ user, req, query }) => {
    needMgr(user); const ids = scopeIds(user, req, query), from = date(query.from, 'từ ngày'), to = date(query.to, 'đến ngày'); if (from > to) throw bad('Khoảng ngày không hợp lệ');
    const br = activeBranches(), rows = q(`select c.branch_id, c.product_id, p.code, p.name, p.unit, sum(c.used_qty) used, sum(c.used_qty * c.price) value, sum(c.in_qty) nhap, sum(c.huy_qty) huy from closes c join products p on p.id = c.product_id where c.branch_id in (${inList(ids)}) and c.date between ? and ? group by c.branch_id, c.product_id order by value desc`, from, to);
    const days = q(`select date, branch_id, sum(used_qty * price) value from closes where branch_id in (${inList(ids)}) and date between ? and ? group by date, branch_id order by date`, from, to);
    const waste = q(`select branch_id, sum(qty * price) value, count(*) n from waste where branch_id in (${inList(ids)}) and status = 'duyet' and substr(decided_at, 1, 10) between ? and ? group by branch_id`, from, to);
    return { from, to, rows: rows.map(r => ({ ...r, used: r3(r.used), nhap: r3(r.nhap), huy: r3(r.huy), value: Math.round(r.value), branch: br.find(b => b.id === r.branch_id)?.name || '' })),
      days: days.map(d => ({ ...d, value: Math.round(d.value) })), total: Math.round(rows.reduce((s, r) => s + r.value, 0)), waste: waste.map(w => ({ ...w, value: Math.round(w.value) })) };
  });

  // báo hủy hàng
  const wasteOut = (w, mgr, br) => ({ id: w.id, branch_id: w.branch_id, branch: br.find(b => b.id === w.branch_id)?.name || '', product: w.pname, code: w.pcode, unit: w.unit, qty: w.qty, reason: w.reason, status: w.status, solution: w.solution, solution_label: SOLUTIONS[w.solution] || '', response: w.response,
    by: w.by_name || '', created_at: w.created_at, decided_by: w.dec_name || '', decided_at: w.decided_at, ...(mgr ? { value: Math.round(w.qty * (w.price || w.pprice || 0)) } : {}) });
  R('GET', '/api/waste', ({ user, req, query }) => {
    const ids = scopeIds(user, req, query), mgr = isMgr(user), br = activeBranches(), st = ['cho', 'duyet', 'tu_choi'].includes(query.status) ? query.status : '';
    return q(`select w.*, p.name pname, p.code pcode, p.unit, p.price pprice, u.name by_name, d.name dec_name from waste w join products p on p.id = w.product_id left join users u on u.id = w.created_by left join users d on d.id = w.decided_by where w.branch_id in (${inList(ids)}) ${st ? 'and w.status = ?' : ''} order by (w.status = 'cho') desc, w.id desc limit 200`, ...(st ? [st] : [])).map(w => wasteOut(w, mgr, br));
  });
  R('POST', '/api/waste', ({ user, body }) => {
    const b = writeBranch(user), pid = int(body.product_id, 'hàng', { min: 1 }); if (!q1('select 1 from stock where branch_id = ? and product_id = ?', b, pid)) throw bad('Mặt hàng này chưa có trong kho', 404);
    return { id: Number(run('insert into waste (branch_id, product_id, qty, reason, created_by, created_at) values (?,?,?,?,?,?)', b, pid, qty(body.qty, 'số lượng'), str(body.reason, 'lý do', 500), user.id, now().toISOString()).lastInsertRowid) };
  });
  R('POST', '/api/waste/:id/decide', ({ user, params, body }) => {
    needMgr(user); const b = writeBranch(user), w = q1('select * from waste where id = ? and branch_id = ?', int(params.id, 'phiếu', { min: 1 }), b); if (!w) throw bad('Không tìm thấy phiếu', 404); if (w.status !== 'cho') throw bad('Phiếu đã được xử lý rồi', 409);
    const ok = body.decision === 'duyet'; if (!ok && body.decision !== 'tu_choi') throw bad('Quyết định không hợp lệ');
    const solution = ok ? (SOLUTIONS[body.solution] ? body.solution : (() => { throw bad('Hãy chọn phương án xử lý'); })()) : '', response = str(body.response, ok ? 'ghi chú' : 'lý do từ chối', 500, !ok);
    return tx(() => { const s = q1('select s.*, p.price pprice from stock s join products p on p.id = s.product_id where s.branch_id = ? and s.product_id = ?', b, w.product_id);
      if (ok) { if (!s || avail(s) < w.qty) throw bad(`Tồn kho chỉ còn ${s ? avail(s) : 0}, ít hơn số lượng hủy`, 409); run('update stock set huy_qty = huy_qty + ? where branch_id = ? and product_id = ?', w.qty, b, w.product_id); }
      run('update waste set status = ?, solution = ?, response = ?, price = ?, decided_by = ?, decided_at = ? where id = ?', ok ? 'duyet' : 'tu_choi', solution, response, s ? priceOf(s) : 0, user.id, now().toISOString(), w.id); return { ok: true }; });
  });

  // ---------- nhận chi nhánh + tài khoản + hàng từ KẺNG BBQ TỔNG / Kho Tổng ----------
  function sync(body) {
    const branches = (Array.isArray(body.branches) ? body.branches : []).map(b => ({ id: int(b.id, 'chi nhánh', { min: 1 }), name: str(b.name, 'tên chi nhánh', 80), address: str(b.address, 'địa chỉ', 200, false), active: b.active !== false ? 1 : 0 })), a = body.account;
    tx(() => {
      for (const b of branches) run('insert into branches (id, name, address, active) values (?,?,?,?) on conflict(id) do update set name = excluded.name, address = excluded.address, active = excluded.active', b.id, b.name, b.address, b.active);
      if (a) {
        const username = str(a.username, 'tên đăng nhập', 30).toLowerCase(); if (!USERNAME.test(username)) throw bad('Tên đăng nhập 3 đến 30 ký tự, chỉ gồm chữ không dấu, số, . _ -');
        const bid = a.branch_id ? int(a.branch_id, 'chi nhánh', { min: 1 }) : null; if (bid && !q1('select 1 from branches where id = ?', bid)) throw bad('Chi nhánh chưa có ở KIỂM KHO CN');
        const role = ROLES.includes(a.role) ? a.role : 'nhanvien'; if (!bid && role !== 'quanly') throw bad('Leader và nhân viên phải thuộc một chi nhánh');
        const name = str(a.name, 'họ tên', 80), old = q1('select * from users where username = ?', username), active = a.active === false ? 0 : 1;
        if (old) {
          run('update users set name = ?, branch_id = ?, role = ?, active = ? where id = ?', name, bid, role, active, old.id);
          if (a.password) { if (String(a.password).length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); run('update users set pass = ? where id = ?', hashPw(String(a.password)), old.id); }
          if (!active || a.password) run('delete from sessions where user_id = ?', old.id);
        } else { if (String(a.password ?? '').length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); run('insert into users (username, name, role, pass, branch_id, active) values (?,?,?,?,?,?)', username, name, role, hashPw(String(a.password)), bid, active); }
      }
    });
    return { ok: true };
  }
  // Kho Tổng đẩy danh sách sản phẩm (đồng bộ một chiều): thêm mới hoặc cập nhật tên, đơn vị, giá theo mã hàng.
  function syncProducts(body) {
    const list = Array.isArray(body.products) ? body.products : []; if (list.length > 5000) throw bad('Quá nhiều sản phẩm một lần gửi');
    return tx(() => { for (const c of Array.isArray(body.categories) ? body.categories : []) run('insert into categories (name, sort_order) values (?,?) on conflict(name) do update set sort_order = excluded.sort_order', str(c.name, 'phân loại', 40), int(c.sort_order, 'thứ tự', { min: 0, max: 9999 }));
      for (const p of list) { const code = str(p.code, 'mã hàng', 40).toUpperCase(), name = str(p.name, 'tên hàng', 120), unit = str(p.unit, 'đơn vị', 20), price = money(p.price), active = p.active === false ? 0 : 1, category = str(p.category, 'phân loại', 40, false), so = int(p.sort_order ?? 0, 'thứ tự', { min: 0, max: 99999 }), barcode = str(p.barcode, 'mã vạch', 40, false), market = p.market_price ? 1 : 0;
      const old = q1('select id from products where branch_id is null and code = ?', code);
      if (old) run('update products set name = ?, unit = ?, price = ?, active = ?, source = ?, category = ?, sort_order = ?, barcode = ?, market = ? where id = ?', name, unit, price, active, 'tong', category, so, barcode, market, old.id);
      else run("insert into products (branch_id, code, name, unit, price, source, active, category, sort_order, barcode, market) values (null,?,?,?,?,'tong',?,?,?,?,?)", code, name, unit, price, active, category, so, barcode, market); } return { ok: true, count: list.length }; });
  }

  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    const readBody = async (max = 100e3) => { const chunks = []; let size = 0; for await (const c of req) { size += c.length; if (size > max) throw bad('Dữ liệu quá lớn', 413); chunks.push(c); } try { return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}; } catch { throw bad('Dữ liệu gửi lên không đúng dạng'); } };
    try {
      if (url.pathname === '/sso' && req.method === 'GET') { // KẺNG BBQ TỔNG: đăng nhập một lần bằng mã 30 giây ký SYNC_SECRET (xem sso.js); không có tên tài khoản trong mã thì vào bằng tài khoản quản lý chuỗi
        try {
          const p = verifySso(url.searchParams.get('code'), syncSecret, 'kiemkho');
          const u = p.a ? q1("select * from users where username = ? and active = 1", p.a) : q1("select * from users where branch_id is null and role = 'quanly' and active = 1 order by (username = 'admin') desc, id limit 1");
          if (!u) throw Object.assign(new Error('Trang này chưa có tài khoản quản lý chuỗi'), { status: 403 });
          const token = crypto.randomBytes(24).toString('hex'); run('insert into sessions values (?, ?, ?)', token, u.id, now().toISOString());
          res.writeHead(302, { Location: '/', 'Set-Cookie': `sid_kk=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`, 'Cache-Control': 'no-store' }); return res.end();
        } catch (e) { res.writeHead(e.status || 500, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(ssoFail(e.status ? e.message : 'Lỗi máy chủ')); }
      }
      if ((url.pathname === '/internal/sync' || url.pathname === '/internal/products') && req.method === 'POST') {
        if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET cho KIỂM KHO CN', 503);
        if (!sameSecret(req.headers['x-sync-secret'], syncSecret)) throw bad('Khóa bí mật không đúng', 403);
        return send(200, url.pathname === '/internal/sync' ? sync(await readBody()) : syncProducts(await readBody(2e6)));
      }
      if (url.pathname === '/internal/summary' && req.method === 'GET') { // Dashboard Tổng đọc số liệu tổng hợp (chỉ đọc)
        if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET cho KIỂM KHO CN', 503);
        if (!sameSecret(req.headers['x-sync-secret'], syncSecret)) throw bad('Khóa bí mật không đúng', 403);
        return send(200, kkSummary(q, { today: todayStr(), days: Math.min(Math.max(Number(url.searchParams.get('days')) || 7, 1), 90), branch: Number(url.searchParams.get('branch')) || 0 }));
      }
      if (!url.pathname.startsWith('/api/')) {
        const p = decodeURIComponent(url.pathname) === '/' ? '/index.html' : decodeURIComponent(url.pathname), file = path.join(PUBLIC, path.normalize(p));
        if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Không tìm thấy'); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }); return fs.createReadStream(file).pipe(res);
      }
      const route = routes.map(r => r.method === req.method && { r, m: r.re.exec(url.pathname) }).find(x => x && x.m);
      if (!route) throw bad('Không tìm thấy', 404);
      let body = {};
      if (req.method === 'POST') { body = await readBody(); const origin = req.headers.origin; if (origin && new URL(origin).host !== req.headers.host) throw bad('Nguồn gửi không hợp lệ', 403); }
      const user = userFrom(req); if (!route.r.open && !user) throw bad('Vui lòng đăng nhập', 401);
      send(200, (await route.r.fn({ req, user, body, query: Object.fromEntries(url.searchParams), params: route.m.groups || {} }, res)) ?? { ok: true });
    } catch (e) { if (e instanceof HttpError) return send(e.status, { error: e.message }); console.error(e); send(500, { error: 'Lỗi máy chủ' }); }
  });
  return { server, db, firstAdminNote };
}

// ---------- chạy ----------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = process.argv.includes('--demo'), port = Number(process.env.PORT) || (demo ? 3501 : 3511);
  let dbPath = ':memory:'; if (!demo) { fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true }); dbPath = path.join(ROOT, 'data', 'kiemkho.db'); }
  const { seedDemo } = demo ? await import('./demo-data.js') : {}, { readKho } = demo ? await import('./scripts/kho-source.js') : {}, kho = demo ? readKho() : null; // demo: lấy hàng thật từ Kho Tổng (chỉ đọc)
  const { server, firstAdminNote } = createApp({ dbPath, demo, seed: demo ? a => seedDemo({ ...a, kho, newBranch: true }) : undefined, khoUrl: process.env.KHO_URL || (demo ? 'http://localhost:3100' : ''), syncSecret: process.env.SYNC_SECRET || (demo ? 'demo-sync-secret' : '') });
  if (firstAdminNote) { fs.writeFileSync(path.join(ROOT, 'data', 'MAT-KHAU-QUAN-LY.txt'), `Tài khoản: admin (TỔNG, xem tất cả chi nhánh)\nMật khẩu: ${firstAdminNote}\nĐăng nhập xong hãy đổi mật khẩu rồi xóa file này.\n`); console.log('Lần chạy đầu: mật khẩu admin nằm trong data/MAT-KHAU-QUAN-LY.txt'); }
  server.listen(port, () => console.log(`KIỂM KHO CN${demo ? ' (DEMO)' : ''}: http://localhost:${port}`));
}
