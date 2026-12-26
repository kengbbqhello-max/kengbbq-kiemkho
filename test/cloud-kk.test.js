import test from 'node:test';
import assert from 'node:assert/strict';
import { signBill } from '../src/cloud/app.js';
import { createCloudApp } from './cloud-env.js';
import { seedDemo } from '../src/cloud/demo-data.js';

const SEC = 'sec';
async function boot() {
  const { server, db, pg } = await createCloudApp({ seed: seedDemo, syncSecret: SEC });
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const client = () => { let cookie = ''; return async (method, p, body, headers = {}) => { const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body ? JSON.stringify(body) : undefined }); const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: res.status, data: await res.json().catch(() => ({})) }; }; };
  const as = async u => { const c = client(); await c('POST', '/api/auth/login', { username: u, password: 'demo1234' }); return c; };
  const raw = (p, body, secret = SEC) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sync-Secret': secret }, body: JSON.stringify(body) });
  return { as, raw, sql: q => pg.exec(q), close: () => { server.closeAllConnections(); server.close(); db.close(); } };
}
const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const mkBill = (b, code, items = [{ code: 'BC01', name: 'Ba chỉ bò Mỹ', unit: 'kg', qty: 5, price: 300000 }]) => { const bill = { code, branch_id: b, date: today, items }; return JSON.stringify({ ...bill, sig: signBill(SEC, bill) }); };

test('nhân viên không thấy giá, báo cáo xuất dùng, tồn đầu; leader và quản lý thấy', async () => {
  const s = await boot(); try {
    const nv = await s.as('nv1'), ld = await s.as('lead1');
    assert.equal((await nv('GET', '/api/products')).data[0].price, undefined);
    assert.equal((await nv('GET', '/api/stock')).data.rows[0].price, undefined);
    assert.equal((await nv('GET', '/api/stock')).data.total_value, undefined);
    assert.equal((await nv('GET', `/api/report/usage?from=${today}&to=${today}`)).status, 403);
    assert.equal((await nv('GET', '/api/check')).data.lines[0].book, undefined);
    assert.equal((await nv('GET', `/api/check?date=${today}`)).status, 200);
    assert.ok((await ld('GET', '/api/products')).data[0].price > 0);
    assert.ok((await ld('GET', '/api/stock')).data.total_value > 0);
    assert.ok((await ld('GET', `/api/report/usage?from=${today}&to=${today}`)).status === 200);
    const rs = (await nv('GET', `/api/receipts?from=2000-01-01&to=${today}`)); assert.equal(rs.status, 200);
  } finally { s.close(); }
});

test('chi nhánh khác không xem được; tổng chỉ xem, không thao tác', async () => {
  const s = await boot(); try {
    const q2 = await s.as('ql2'), tong = await s.as('admin');
    const st = (await q2('GET', '/api/stock', null, { 'x-branch': '1' })).data; assert.ok(st.rows.every(r => r.branch_id === 2));
    assert.equal((await tong('GET', '/api/stock')).data.by_branch.length, 2);
    assert.equal((await tong('GET', '/api/stock', null, { 'x-branch': '1' })).data.rows.every(r => r.branch_id === 1), true);
    assert.equal((await tong('POST', '/api/receipts', { items: [{ product_id: 1, qty: 1 }] })).status, 403);
    assert.equal((await tong('POST', '/api/check/close')).status, 403);
  } finally { s.close(); }
});

test('nhập tay: nhân viên bỏ qua giá, leader nhập giá cập nhật giá nhập, tồn tăng', async () => {
  const s = await boot(); try {
    const nv = await s.as('nv1'), ld = await s.as('lead1'), stock = async c => (await c('GET', '/api/stock')).data.rows.find(r => r.product_id === 1 && r.branch_id === 1);
    const before = (await stock(ld)).qty;
    assert.equal((await nv('POST', '/api/receipts', { items: [{ product_id: 1, qty: 4, price: 1 }] })).status, 200);
    let r = await stock(ld); assert.equal(r.qty, before + 4); assert.equal(r.price, 295000);
    assert.equal((await ld('POST', '/api/receipts', { items: [{ product_id: 1, qty: 1, price: 310000 }] })).status, 200);
    r = await stock(ld); assert.equal(r.price, 310000); assert.equal(r.qty, before + 5);
    assert.equal((await nv('POST', '/api/receipts', { items: [{ product_id: 1, qty: 0 }] })).status, 400);
    assert.equal((await nv('POST', '/api/receipts', { items: [{ product_id: 9999, qty: 1 }] })).status, 404);
    assert.equal((await nv('POST', '/api/receipts', { items: [{ product_id: 1, qty: 1 }, { product_id: 1, qty: 2 }] })).status, 400);
  } finally { s.close(); }
});

test('quét QR: đúng chữ ký thì nhập, tạo hàng mới, trùng bill bị chặn, sai chữ ký/chi nhánh bị từ chối', async () => {
  const s = await boot(); try {
    const nv = await s.as('nv1'), ld = await s.as('lead1');
    const items = [{ code: 'BC01', name: 'Ba chỉ bò Mỹ', unit: 'kg', qty: 5, price: 300000 }, { code: 'NEW9', name: 'Hàng mới', unit: 'kg', qty: 2, price: 50000 }];
    const ok = await nv('POST', '/api/receipts/scan', { text: mkBill(1, 'XK-1', items) }); assert.equal(ok.status, 200); assert.equal(ok.data.count, 2);
    const rows = (await ld('GET', '/api/stock')).data.rows; assert.equal(rows.find(r => r.code === 'NEW9').qty, 2); assert.equal(rows.find(r => r.code === 'BC01').price, 300000);
    assert.equal((await nv('POST', '/api/receipts/scan', { text: mkBill(1, 'XK-1', items) })).status, 409);
    assert.equal((await nv('POST', '/api/receipts/scan', { text: mkBill(2, 'XK-2') })).status, 403);
    const fake = JSON.parse(mkBill(1, 'XK-3')); fake.items[0].qty = 500; assert.equal((await nv('POST', '/api/receipts/scan', { text: JSON.stringify(fake) })).status, 403);
    assert.equal((await nv('POST', '/api/receipts/scan', { text: 'xin chào' })).status, 400);
  } finally { s.close(); }
});

test('kiểm kho: phải đếm đủ, chốt tính xuất dùng và đặt tồn mới, không chốt hai lần, mở lại được khi chưa phát sinh', async () => {
  const s = await boot(); try {
    const nv = await s.as('nv1'), ld = await s.as('lead1');
    const ck = (await ld('GET', '/api/check')).data; assert.equal(ck.status, 'mo'); assert.ok(ck.lines.length >= 8);
    assert.equal((await nv('POST', '/api/check/close')).status, 400); // chưa đếm gì
    const lines = ck.lines.map(l => ({ product_id: l.product_id, actual: Math.max(0, l.book - 2) }));
    assert.equal((await nv('POST', '/api/check/save', { lines: lines.slice(0, 3) })).status, 200);
    assert.equal((await nv('POST', '/api/check/close')).status, 400);
    assert.equal((await nv('POST', '/api/check/save', { lines })).status, 200);
    assert.equal((await nv('POST', '/api/check/close')).status, 200);
    assert.equal((await nv('POST', '/api/check/close')).status, 409);
    const done = (await ld('GET', '/api/check')).data; assert.equal(done.status, 'chot'); assert.ok(done.lines.every(l => l.used === 2 || (l.book < 2 && l.used === l.book)));
    assert.equal((await nv('GET', '/api/check')).data.lines[0].used, undefined);
    const rep = (await ld('GET', `/api/report/usage?from=${today}&to=${today}`)).data; assert.ok(rep.total > 0);
    const st = (await ld('GET', '/api/stock')).data.rows.find(r => r.product_id === lines[0].product_id && r.branch_id === 1); assert.equal(st.qty, lines[0].actual);
    assert.equal((await nv('POST', '/api/check/reopen')).status, 403);
    assert.equal((await ld('POST', '/api/check/reopen')).status, 200);
    assert.equal((await ld('GET', '/api/check')).data.status, 'mo');
    assert.equal((await ld('GET', '/api/stock')).data.rows.find(r => r.product_id === lines[0].product_id && r.branch_id === 1).qty, ck.lines[0].book);
    // chốt lại, rồi nhập hàng → không mở lại được nữa
    assert.equal((await nv('POST', '/api/check/close')).status, 200);
    await nv('POST', '/api/receipts', { items: [{ product_id: 1, qty: 1 }] });
    assert.equal((await ld('POST', '/api/check/reopen')).status, 409);
  } finally { s.close(); }
});

test('báo hủy: nhân viên tạo, leader duyệt trừ tồn kèm phương án, từ chối cần lý do, nhân viên không duyệt được', async () => {
  const s = await boot(); try {
    const nv = await s.as('nv1'), ld = await s.as('lead1'), q = async () => (await ld('GET', '/api/stock')).data.rows.find(r => r.product_id === 3 && r.branch_id === 1).qty;
    const before = await q(), w = await nv('POST', '/api/waste', { product_id: 3, qty: 2, reason: 'Gà ôi' }); assert.equal(w.status, 200);
    assert.equal((await nv('POST', `/api/waste/${w.data.id}/decide`, { decision: 'duyet', solution: 'huy' })).status, 403);
    assert.equal((await ld('POST', `/api/waste/${w.data.id}/decide`, { decision: 'duyet' })).status, 400); // thiếu phương án
    assert.equal(await q(), before); // chưa duyệt thì chưa trừ
    assert.equal((await ld('POST', `/api/waste/${w.data.id}/decide`, { decision: 'duyet', solution: 'noibo', response: 'Nấu bữa nhân viên' })).status, 200);
    assert.equal(await q(), before - 2);
    assert.equal((await ld('POST', `/api/waste/${w.data.id}/decide`, { decision: 'tu_choi', response: 'x' })).status, 409);
    const w2 = (await nv('POST', '/api/waste', { product_id: 3, qty: 1, reason: 'Hỏng' })).data.id;
    assert.equal((await ld('POST', `/api/waste/${w2}/decide`, { decision: 'tu_choi' })).status, 400);
    assert.equal((await ld('POST', `/api/waste/${w2}/decide`, { decision: 'tu_choi', response: 'Còn dùng được' })).status, 200);
    assert.equal(await q(), before - 2);
    const big = (await nv('POST', '/api/waste', { product_id: 3, qty: 9999, reason: 'Thử' })).data.id; assert.equal((await ld('POST', `/api/waste/${big}/decide`, { decision: 'duyet', solution: 'huy' })).status, 409);
    const list = (await nv('GET', '/api/waste')).data; assert.equal(list[0].value, undefined);
    assert.ok((await ld('GET', '/api/waste')).data.some(x => x.value !== undefined));
  } finally { s.close(); }
});

test('đồng bộ từ hub và Kho Tổng: cần khóa, vai trò hợp lệ, leader phải có chi nhánh, sản phẩm cập nhật theo mã', async () => {
  const s = await boot(); try {
    assert.equal((await s.raw('/internal/sync', { branches: [] }, 'sai')).status, 403);
    assert.equal((await s.raw('/internal/sync', { branches: [{ id: 3, name: 'CN3' }], account: { username: 'lead3', name: 'L3', password: 'abcdef', branch_id: 3, role: 'leader' } })).status, 200);
    assert.equal((await s.raw('/internal/sync', { account: { username: 'lead9', name: 'L9', password: 'abcdef', role: 'leader' } })).status, 400);
    const c = await s.as('lead1'); assert.equal((await c('POST', '/api/auth/login', { username: 'lead3', password: 'abcdef' })).status, 200);
    assert.equal((await s.raw('/internal/products', { products: [{ code: 'bc01', name: 'Ba chỉ bò (đổi tên)', unit: 'kg', price: 301000 }, { code: 'Z1', name: 'Hàng Z', unit: 'cái', price: 1000 }] })).status, 200);
    const ps = (await c('GET', '/api/products')).data; assert.equal(ps.find(p => p.code === 'BC01').name, 'Ba chỉ bò (đổi tên)'); assert.ok(ps.find(p => p.code === 'Z1'));
    assert.equal((await c('POST', '/api/products', { code: 'Z1', name: 'Trùng', unit: 'kg' })).status, 400);
    assert.equal((await c('POST', '/api/products', { code: 'MOI1', name: 'Hàng chi nhánh', unit: 'kg', price: 5000 })).status, 200);
  } finally { s.close(); }
});

test('phân loại: đồng bộ từ Kho Tổng, danh sách/tồn kho/phiếu kiểm sắp theo thứ tự phân loại', async () => {
  const s = await boot(); try {
    const ld = await s.as('lead1');
    assert.equal((await s.raw('/internal/products', { categories: [{ name: 'Rau', sort_order: 0 }, { name: 'Bò', sort_order: 1 }], products: [
      { code: 'B1', name: 'Bò A', unit: 'kg', price: 1000, category: 'Bò', sort_order: 0 }, { code: 'R1', name: 'Rau Z', unit: 'kg', price: 500, category: 'Rau', sort_order: 0, market_price: true }, { code: 'R2', name: 'Rau A', unit: 'kg', price: 500, category: 'Rau', sort_order: 1 }] })).status, 200);
    const cats = (await ld('GET', '/api/products')).data.filter(p => ['B1', 'R1', 'R2'].includes(p.code)); assert.deepEqual(cats.map(p => p.code), ['R1', 'R2', 'B1']); assert.equal(cats[0].market, true);
    await ld('POST', '/api/receipts', { items: cats.map(p => ({ product_id: p.id, qty: 1 })) });
    const order = rows => rows.filter(r => ['B1', 'R1', 'R2'].includes(r.code)).map(r => r.code);
    assert.deepEqual(order((await ld('GET', '/api/stock')).data.rows), ['R1', 'R2', 'B1']); assert.equal((await ld('GET', '/api/stock')).data.rows.find(r => r.code === 'B1').category, 'Bò');
    assert.deepEqual(order((await ld('GET', '/api/check')).data.lines), ['R1', 'R2', 'B1']);
    assert.equal((await ld('POST', '/api/products', { code: 'X1', name: 'Hàng riêng', unit: 'kg', category: 'Rau' })).status, 200);
    assert.equal((await ld('GET', '/api/products')).data.find(p => p.code === 'X1').category, 'Rau');
  } finally { s.close(); }
});

test('thêm phân loại: chỉ quản lý/leader, chỉ trong chi nhánh mình, sản phẩm phải chọn phân loại có sẵn, xóa được khi trống', async () => {
  const s = await boot(); try {
    const nv = await s.as('nv1'), ld = await s.as('lead1'), q2 = await s.as('ql2'), tong = await s.as('admin');
    assert.equal((await nv('POST', '/api/categories', { name: 'Đồ khô' })).status, 403);
    assert.equal((await tong('POST', '/api/categories', { name: 'Đồ khô' })).status, 403);
    assert.equal((await ld('POST', '/api/categories', { name: 'Đồ khô' })).status, 200);
    assert.equal((await ld('POST', '/api/categories', { name: 'Đồ khô' })).status, 400);
    assert.equal((await ld('POST', '/api/categories', { name: 'Bò' })).status, 400); // trùng nhóm của Kho Tổng
    assert.ok((await ld('GET', '/api/categories')).data.some(c => c.name === 'Đồ khô' && c.own));
    assert.ok(!(await q2('GET', '/api/categories')).data.some(c => c.name === 'Đồ khô')); // chi nhánh khác không thấy
    assert.equal((await ld('POST', '/api/products', { code: 'K1', name: 'Mì', unit: 'gói', category: 'Không có' })).status, 400);
    assert.equal((await ld('POST', '/api/products', { code: 'K1', name: 'Mì', unit: 'gói', category: 'Đồ khô' })).status, 200);
    assert.equal((await nv('POST', '/api/categories/delete', { name: 'Đồ khô' })).status, 403);
    assert.equal((await ld('POST', '/api/categories/delete', { name: 'Đồ khô' })).status, 409);
    const p = (await ld('GET', '/api/products')).data.find(x => x.code === 'K1'); await ld('POST', '/api/products', { id: p.id, code: 'K1', name: 'Mì', unit: 'gói', category: '' });
    assert.equal((await ld('POST', '/api/categories/delete', { name: 'Đồ khô' })).status, 200);
  } finally { s.close(); }
});

test('tồn min: chỉ quản lý/leader đặt, sau chốt kiểm kho báo hàng dưới min, nhập hàng đủ thì hết báo', async () => {
  const s = await boot(); try {
    const nv = await s.as('nv1'), ld = await s.as('lead1'), q2 = await s.as('ql2'), tong = await s.as('admin');
    assert.equal((await nv('POST', '/api/min', { product_id: 1, min_qty: 5 })).status, 403);
    assert.equal((await tong('POST', '/api/min', { product_id: 1, min_qty: 5 })).status, 403);
    assert.equal((await ld('POST', '/api/min', { product_id: 1, min_qty: -1 })).status, 400);
    for (const p of (await ld('GET', '/api/products')).data) if (p.min) await ld('POST', '/api/min', { product_id: p.id, min_qty: 0 }); // bỏ tồn min mẫu của demo
    const ck = (await ld('GET', '/api/check')).data, p1 = ck.lines[0], p2 = ck.lines[1];
    assert.equal((await ld('POST', '/api/min', { product_id: p1.product_id, min_qty: 100 })).status, 200);
    assert.equal((await ld('POST', '/api/min', { product_id: p2.product_id, min_qty: 1 })).status, 200);
    assert.equal((await ld('GET', '/api/products')).data.find(p => p.id === p1.product_id).min, 100);
    assert.notEqual((await q2('GET', '/api/products')).data.find(p => p.id === p1.product_id).min, 100); // chi nhánh khác không bị ảnh hưởng
    assert.equal((await nv('GET', '/api/low')).status, 403); // cần nhập hàng là việc của quản lý, leader
    assert.equal((await ld('GET', '/api/low')).data.length, 1);
    assert.equal((await ld('GET', '/api/stock')).data.rows.find(r => r.product_id === p1.product_id).low, true);
    await nv('POST', '/api/check/save', { lines: ck.lines.map(l => ({ product_id: l.product_id, actual: 3 })) });
    const done = await nv('POST', '/api/check/close'); assert.equal(done.status, 200);
    assert.deepEqual(done.data.low, []); // nhân viên chốt thì không kèm danh sách cần nhập
    assert.deepEqual((await ld('GET', '/api/low')).data.map(l => [l.product_id, l.qty, l.min]), [[p1.product_id, 3, 100]]); // hàng 2 tồn 3 >= min 1 nên không báo
    assert.equal((await ld('GET', '/api/overview')).data.branches[0].low_count, 1);
    await nv('POST', '/api/receipts', { items: [{ product_id: p1.product_id, qty: 100 }] });
    assert.equal((await ld('GET', '/api/low')).data.length, 0);
    assert.equal((await ld('POST', '/api/min', { product_id: p1.product_id, min_qty: 0 })).status, 200);
    // phân nguồn: hàng Kho Tổng và hàng chi nhánh tự mua
    const own = (await ld('POST', '/api/products', { code: 'TM1', name: 'Hàng tự mua', unit: 'kg' })).data.id; await ld('POST', '/api/min', { product_id: own, min_qty: 5 }); await ld('POST', '/api/min', { product_id: p2.product_id, min_qty: 999 });
    const lowNow = (await ld('GET', '/api/low')).data; assert.equal(lowNow.find(x => x.product_id === own).source, 'cn'); assert.equal(lowNow.find(x => x.product_id === p2.product_id).source, 'tong');
  } finally { s.close(); }
});

test('dashboard tổng (số liệu tiền, tổng chuỗi) chỉ quản lý chuỗi xem được', async () => {
  const s = await boot(); try {
    const tong = await s.as('admin'), ql = await s.as('ql1'), ld = await s.as('lead1'), nv = await s.as('nv1');
    const t = (await tong('GET', '/api/overview')).data.branches; assert.equal(t.length, 2); assert.ok(t.every(b => b.stock_value > 0 && b.used_7d > 0));
    assert.equal((await nv('GET', '/api/overview')).status, 403);
    for (const c of [ql, ld]) { const b = (await c('GET', '/api/overview')).data.branches; assert.equal(b.length, 1); assert.equal(b[0].stock_value, undefined); assert.equal(b[0].used_7d, undefined); assert.equal(typeof b[0].low_count, 'number'); }
  } finally { s.close(); }
});

test('dự kiến mua: lưu từng phần, sửa, xóa trắng, nhân viên không, tổng không, nhập hàng thì hết dự kiến', async () => {
  const s = await boot(); try {
    const nv = await s.as('nv1'), ld = await s.as('lead1'), tong = await s.as('admin');
    const low = (await ld('GET', '/api/low')).data; assert.ok(low.length >= 2); const [a, b] = low;
    assert.equal(a.need, undefined); assert.equal(a.plan, null);
    assert.equal((await nv('POST', '/api/plan', { items: [{ product_id: a.product_id, qty: 12.5 }] })).status, 403);
    assert.equal((await ld('POST', '/api/plan', { items: [{ product_id: a.product_id, qty: 12.5 }] })).status, 200); // chỉ điền một dòng vẫn lưu được
    assert.equal((await ld('GET', '/api/low')).data.find(x => x.product_id === a.product_id).plan, 12.5);
    assert.equal((await ld('GET', '/api/low')).data.find(x => x.product_id === b.product_id).plan, null);
    assert.equal((await ld('POST', '/api/plan', { items: [{ product_id: a.product_id, qty: 20 }, { product_id: b.product_id, qty: 3 }] })).status, 200);
    assert.equal((await ld('GET', '/api/low')).data.find(x => x.product_id === a.product_id).plan, 20);
    assert.equal((await ld('POST', '/api/plan', { items: [{ product_id: b.product_id, qty: '' }] })).data.cleared, 1);
    assert.equal((await ld('GET', '/api/low')).data.find(x => x.product_id === b.product_id).plan, null);
    assert.equal((await ld('POST', '/api/plan', { items: [{ product_id: a.product_id, qty: -2 }] })).status, 400);
    assert.equal((await tong('POST', '/api/plan', { items: [{ product_id: a.product_id, qty: 1 }] })).status, 403);
    await nv('POST', '/api/receipts', { items: [{ product_id: a.product_id, qty: 1 }] }); // đã nhập hàng thì dự kiến cũ được xóa
    assert.equal(((await ld('GET', '/api/low')).data.find(x => x.product_id === a.product_id) || { plan: null }).plan, null);
  } finally { s.close(); }
});

test('tồn đầu kỳ: chỉ quản lý/leader, lưu từng phần, giá trống lấy giá Kho Tổng, sửa được sau khi chốt', async () => {
  const s = await boot(); try {
    const ld = await s.as('lead1'), nv = await s.as('nv1'), tong = await s.as('admin');
    assert.equal((await nv('GET', '/api/opening')).status, 403);
    assert.equal((await ld('GET', '/api/opening')).data.closed, true); // dữ liệu mẫu đã chốt 5 ngày
    assert.equal((await tong('POST', '/api/opening', { items: [{ product_id: 1, qty: 5 }] })).status, 403);
    await s.raw('/internal/sync', { branches: [{ id: 3, name: 'Q7' }], account: { username: 'ql3', name: 'QL Q7', role: 'quanly', branch_id: 3, password: 'demo1234' } });
    const q3 = await s.as('ql3'), rows = async () => (await q3('GET', '/api/opening')).data.rows, stock = async () => (await q3('GET', '/api/stock')).data.rows;
    const [a, b] = await rows(); assert.equal((await q3('GET', '/api/opening')).data.closed, false);
    assert.deepEqual((await q3('POST', '/api/opening', { items: [{ product_id: a.product_id, qty: 12.5, price: '' }, { product_id: b.product_id, qty: 0, price: 1000 }] })).data, { ok: true, saved: 2, cleared: 0 });
    let st = await stock(); const x = st.find(r => r.product_id === a.product_id); assert.equal(x.qty, 12.5); assert.equal(x.price, a.default_price); assert.equal(st.find(r => r.product_id === b.product_id).price, 1000);
    assert.equal((await rows()).find(r => r.product_id === a.product_id).by_name, 'QL Q7');
    assert.equal((await q3('POST', '/api/opening', { items: [{ product_id: a.product_id, qty: '', price: 5 }] })).status, 400);
    assert.equal((await q3('POST', '/api/opening', { items: [{ product_id: a.product_id, qty: -1 }] })).status, 400);
    await q3('POST', '/api/opening', { items: [{ product_id: b.product_id, qty: '', price: '' }] }); assert.equal((await stock()).length, 1);
    await q3('POST', '/api/check/save', { lines: [{ product_id: a.product_id, actual: 10 }] }); assert.equal((await q3('POST', '/api/check/close')).status, 200);
    const used = (await q3('GET', `/api/report/usage?from=${today}&to=${today}`)).data.rows[0].used; assert.equal(used, 2.5); // xuất dùng tính từ tồn đầu kỳ
    assert.equal((await q3('POST', '/api/opening', { items: [{ product_id: a.product_id, qty: '' }] })).status, 409);
    assert.equal((await q3('POST', '/api/opening', { items: [{ product_id: a.product_id, qty: 15 }] })).status, 200);
    assert.equal((await q3('GET', `/api/report/usage?from=${today}&to=${today}`)).data.rows[0].used, 5); assert.equal((await stock())[0].qty, 10);
  } finally { s.close(); }
});

test('quản lý và leader sửa phiếu nhập, số đếm đã chốt, phiếu hủy, giá riêng: số tự tính lại và có lịch sử', async () => {
  const s = await boot(); try {
    await s.raw('/internal/sync', { branches: [{ id: 1, name: 'Q1' }, { id: 3, name: 'Q7' }], account: { username: 'ql3', name: 'QL Q7', role: 'leader', branch_id: 3, password: 'demo1234' } });
    const m = await s.as('ql3'), nv = await s.as('nv1'), tong = await s.as('admin'), ql1 = await s.as('ql1');
    const stock = async () => (await m('GET', '/api/stock')).data.rows[0], usage = async () => (await m('GET', `/api/report/usage?from=${today}&to=${today}`)).data.rows[0];
    const receipts = async () => (await m('GET', `/api/receipts?from=${today}&to=${today}`)).data;
    await m('POST', '/api/receipts', { items: [{ product_id: 1, qty: 10, price: 1000 }] });
    const id = (await receipts())[0].id;
    for (const c of [nv, tong, ql1]) assert.ok([403, 404].includes((await c('POST', `/api/receipts/${id}/delete`)).status));
    assert.equal((await m('POST', `/api/receipts/${id}/edit`, { items: [{ product_id: 1, qty: 8, price: 1200 }] })).status, 200);
    assert.equal((await stock()).qty, 8); assert.equal((await stock()).price, 1200);
    await m('POST', '/api/check/save', { lines: [{ product_id: 1, actual: 5 }] }); await m('POST', '/api/check/close');
    assert.equal((await usage()).used, 3);
    await m('POST', `/api/receipts/${id}/edit`, { items: [{ product_id: 1, qty: 9, price: 2000 }] }); // đã chốt: xuất dùng tính lại cả số lượng lẫn giá
    assert.equal((await usage()).used, 4); assert.equal((await usage()).value, 8000); assert.equal((await stock()).qty, 5);
    assert.equal((await m('POST', '/api/check/edit', { date: today, product_id: 1, actual: 7 })).status, 200);
    assert.equal((await usage()).used, 2); assert.equal((await stock()).qty, 7);
    await m('POST', '/api/waste', { product_id: 1, qty: 2, reason: 'hỏng' });
    const w = (await m('GET', '/api/waste')).data[0].id; await m('POST', `/api/waste/${w}/decide`, { decision: 'duyet', solution: 'huy' });
    assert.equal((await stock()).qty, 5);
    await m('POST', `/api/waste/${w}/edit`, { qty: 3, reason: 'hỏng nhiều' }); assert.equal((await stock()).qty, 4);
    assert.equal((await m('POST', `/api/waste/${w}/edit`, { qty: 100, reason: 'x' })).status, 409); assert.equal((await stock()).qty, 4);
    await m('POST', `/api/waste/${w}/delete`); assert.equal((await stock()).qty, 7);
    await m('POST', `/api/receipts/${id}/delete`); assert.equal((await receipts()).length, 0); assert.equal((await usage()).used, -7);
    assert.equal((await m('POST', '/api/products/price', { product_id: 2, price: 555 })).status, 200);
    const p2 = async () => (await m('GET', '/api/products')).data.find(p => p.id === 2);
    assert.equal((await p2()).price, 555); assert.equal((await ql1('GET', '/api/products')).data.find(p => p.id === 2).branch_price, undefined);
    await m('POST', '/api/products/price', { product_id: 2, price: '' }); assert.equal((await p2()).branch_price, undefined);
    assert.ok((await m('GET', '/api/audit')).data.length >= 7); assert.equal((await nv('GET', '/api/audit')).status, 403);
  } finally { s.close(); }
});

test('nhân viên chỉ dùng Nhập hàng, Kiểm kho, Hủy hàng', async () => {
  const s = await boot(); try {
    const nv = await s.as('nv1'), ld = await s.as('lead1');
    for (const p of ['/api/overview', '/api/low', `/api/report/usage?from=${today}&to=${today}`, '/api/opening', '/api/audit']) assert.equal((await nv('GET', p)).status, 403, p);
    assert.equal((await nv('POST', '/api/plan', { items: [] })).status, 403);
    const row = (await nv('GET', '/api/stock')).data.rows[0]; assert.ok(row.name); assert.equal(row.qty, undefined); assert.equal(row.min, undefined);
    assert.equal((await nv('GET', '/api/products')).status, 200); assert.equal((await nv('GET', '/api/waste')).status, 200); assert.equal((await nv('GET', '/api/check')).status, 200);
    assert.equal(typeof (await ld('GET', '/api/stock')).data.rows[0].qty, 'number');
  } finally { s.close(); }
});

test('chống gửi trùng đồng thời (receipts/scan) và gom dòng trùng SKU trong cùng bill', async () => {
  const s = await boot(); try {
    const nv = await s.as('nv1'), qr = mkBill(1, 'XK-RACE-01', [
      { code: 'BC01', name: 'Ba chỉ bò Mỹ', unit: 'kg', qty: 2, price: 300000 },
      { code: 'BC01', name: 'Ba chỉ bò Mỹ', unit: 'kg', qty: 3, price: 310000 },
    ]);
    const res = await Promise.all([0, 1, 2, 3].map(() => nv('POST', '/api/receipts/scan', { text: qr })));
    const statuses = res.map(r => r.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409, 409, 409]);
  } finally { s.close(); }
});

test('chốt bù ngày quên chốt: quản lý, leader, tổng làm được, nhân viên không; nhập hàng sau ngày đó giữ cho hôm nay', async () => {
  const s = await boot(); try {
    await s.raw('/internal/sync', { branches: [{ id: 3, name: 'Q7' }], account: { username: 'ql3', name: 'QL Q7', role: 'quanly', branch_id: 3, password: 'demo1234' } });
    const m = await s.as('ql3'), nv = await s.as('nv1'), tong = await s.as('admin'), ql1 = await s.as('ql1'), T = { 'x-branch': '3' };
    const vn = k => new Date(Date.now() + 7 * 3600e3 - k * 86400e3).toISOString().slice(0, 10), d3 = vn(3), d2 = vn(2), yday = vn(1);
    assert.deepEqual((await ql1('GET', '/api/check/missed')).data.days, []); // Q1 đã chốt tới hôm qua
    assert.equal((await nv('GET', '/api/check/missed')).status, 403);
    const rows = (await m('GET', '/api/opening')).data.rows, [p0, p1] = rows.map(r => r.product_id);
    await m('POST', '/api/opening', { items: [{ product_id: p0, qty: 10, price: 1000 }, { product_id: p1, qty: 4, price: 500 }] });
    assert.deepEqual((await m('GET', '/api/check/missed')).data.days, []); // chưa chốt lần nào thì chưa có ngày để chốt bù
    await s.sql(`insert into kk_checks (branch_id, date, status, closed_at) values (3, '${d3}', 'chot', '${d3}T16:00:00.000Z')`); // coi như đã chốt cách đây 3 ngày, 2 ngày sau quên
    assert.deepEqual((await m('GET', '/api/check/missed')).data.days, [d2, yday]);
    assert.equal((await m('GET', `/api/check?date=${yday}`)).status, 409); // phải chốt ngày cũ nhất trước
    const v = (await m('GET', `/api/check?date=${d2}`)).data; assert.equal(v.retro, true); assert.equal(v.lines.length, 2);
    assert.equal((await nv('POST', '/api/check/close', { date: d2 })).status, 403);
    await m('POST', '/api/receipts', { items: [{ product_id: p0, qty: 5, price: 1000 }] }); // nhập hôm nay, sau ngày cần chốt bù
    assert.equal((await m('GET', `/api/check?date=${d2}`)).data.lines.find(l => l.product_id === p0).book, 10); // sổ sách ngày đó chưa có lô nhập hôm nay
    assert.equal((await m('POST', '/api/check/close', { date: d2 })).status, 400); // chưa có số đếm
    assert.equal((await tong('POST', '/api/check/save', { date: d2, lines: [{ product_id: p0, actual: 8 }] }, T)).status, 200); // tổng nhập số đếm cho chi nhánh đang chọn
    assert.equal((await m('POST', '/api/check/close', { date: d2 })).status, 400); // còn thiếu hàng 2
    await m('POST', '/api/check/save', { date: d2, lines: [{ product_id: p1, actual: 4 }] });
    assert.equal((await m('POST', '/api/check/close', { date: d2 })).status, 200);
    const stock = async () => (await m('GET', '/api/stock')).data.rows.find(r => r.product_id === p0).qty, used = async (d, p) => (await m('GET', `/api/report/usage?from=${d}&to=${d}`)).data.rows.find(r => r.product_id === p).used;
    assert.equal(await used(d2, p0), 2); assert.equal(await stock(), 13); // 8 đếm được + 5 mới nhập hôm nay
    assert.deepEqual((await m('GET', '/api/check/missed')).data.days, [yday]);
    await tong('POST', '/api/check/save', { date: yday, lines: [{ product_id: p0, actual: 7 }, { product_id: p1, actual: 4 }] }, T);
    assert.equal((await tong('POST', '/api/check/close', { date: yday }, T)).status, 200);
    assert.equal(await used(yday, p0), 1); assert.equal(await stock(), 12); assert.deepEqual((await m('GET', '/api/check/missed')).data.days, []);
    // tổng sửa số đã chốt của ngày cũ: xuất dùng ngày đó và tồn đầu ngày kế tiếp tính lại
    assert.equal((await tong('POST', '/api/check/edit', { date: d2, product_id: p0, actual: 9 }, T)).status, 200);
    assert.equal(await used(d2, p0), 1); assert.equal(await used(yday, p0), 2); assert.equal(await stock(), 12);
    assert.ok((await m('GET', '/api/audit')).data.some(a => a.what.includes('Chốt bù')));
  } finally { s.close(); }
});

test('kiểm tra tồn thực tế: đổi tồn, ghi chênh lệch riêng, sửa số cũ không làm lệch', async () => {
  const s = await boot(); try {
    const ld = await s.as('lead1'), nv = await s.as('nv1'), tong = await s.as('admin'), T = { 'x-branch': '1' };
    assert.equal((await nv('GET', '/api/adjust')).status, 403);
    assert.equal((await nv('POST', '/api/adjust', { items: [{ product_id: 1, actual: 1 }] })).status, 403);
    assert.equal((await tong('GET', '/api/adjust')).status, 400); // tổng phải chọn chi nhánh
    const view = (await ld('GET', '/api/adjust')).data.rows, p = view[0], pid = p.product_id;
    const qtyNow = async () => (await ld('GET', '/api/stock')).data.rows.find(r => r.product_id === pid).qty;
    const hist = async () => (await ld('GET', `/api/adjust/history?from=${today}&to=${today}`)).data;
    const usage = async () => (await ld('GET', `/api/report/usage?from=2000-01-01&to=${today}`)).data.total;
    const before = await usage();
    await ld('POST', '/api/receipts', { items: [{ product_id: pid, qty: 5, price: 1000 }] });
    const rid = (await ld('GET', `/api/receipts?from=${today}&to=${today}`)).data[0].id, book = p.book + 5;
    assert.equal((await ld('POST', '/api/adjust', { items: [{ product_id: pid, actual: -1 }] })).status, 400);
    assert.equal((await ld('POST', '/api/adjust', { items: [{ product_id: pid, actual: book - 2, staff: p.staff }] })).status, 200);
    assert.equal(await qtyNow(), book - 2); assert.equal((await hist())[0].diff, -2); assert.equal(await usage(), before);
    // sửa phiếu nhập làm trước lần kiểm: tồn theo số đếm thực tế giữ nguyên, chỉ chênh lệch đổi
    await ld('POST', `/api/receipts/${rid}/edit`, { items: [{ product_id: pid, qty: 3, price: 1000 }] });
    assert.equal(await qtyNow(), book - 2); assert.equal((await hist())[0].diff, 0);
    // chốt kiểm kho sau đó: xuất dùng tính từ số đã chỉnh
    const lines = (await ld('GET', '/api/check')).data.lines;
    await ld('POST', '/api/check/save', { lines: lines.map(l => ({ product_id: l.product_id, actual: l.book })) });
    assert.equal((await ld('POST', '/api/check/close')).status, 200);
    assert.equal(await usage(), before); assert.equal(await qtyNow(), book - 2);
    // kiểm sau khi chốt: không mở lại phiếu được; sửa số đếm cũ không đè số mới kiểm
    assert.equal((await tong('POST', '/api/adjust', { items: [{ product_id: pid, actual: 1 }] }, T)).status, 200);
    assert.equal((await ld('POST', '/api/check/reopen')).status, 409);
    assert.equal((await ld('POST', '/api/check/edit', { date: today, product_id: pid, actual: book })).status, 200);
    assert.equal(await qtyNow(), 1); assert.equal((await hist())[0].diff, 1 - book);
    assert.ok((await ld('GET', '/api/audit')).data.some(a => a.what.startsWith('Kiểm tra tồn')));
  } finally { s.close(); }
});
