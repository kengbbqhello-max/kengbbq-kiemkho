import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudApp } from './cloud-env.js';
import { seedDemo } from '../src/cloud/demo-data.js';

const SEC = 'sec';
const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

async function boot(opts = {}) {
  const { server, db, pg, app, rawDb } = await createCloudApp({ seed: seedDemo, syncSecret: SEC, ...opts });
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const as = async u => {
    const r0 = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: 'demo1234' }) });
    const cookie = r0.headers.get('set-cookie').split(';')[0];
    return async (method, p, body, headers = {}) => {
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
  };
  return { base, as, pg, app, rawDb, close: () => { server.closeAllConnections(); server.close(); db.close(); } };
}

test('P1-8 resolveProducts: tự kích hoạt lại sản phẩm active = 0 khi nhận phiếu Kho Tổng', async () => {
  const fetchFn = async url => {
    if (String(url).includes('/internal/bills')) {
      return {
        ok: true,
        json: async () => ({
          bills: [{
            code: 'DH-INACT-1', date: today, status: 'SHIPPED',
            items: [{ code: 'OLD01', name: 'Hàng từng ẩn', unit: 'kg', qty: 6, price: 120000 }],
          }],
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  const s = await boot({ khoUrl: 'http://kho', fetchFn });
  try {
    await s.app.withDb(s.rawDb, async () => {
      await s.app.tools.run("insert into kk_products (branch_id, code, name, unit, price, source, active) values (null, 'OLD01', 'Hàng từng ẩn', 'kg', 100000, 'tong', 0)");
    });
    const ql1 = await s.as('ql1');
    const r = await ql1('POST', '/api/bills/receive', { code: 'DH-INACT-1', items: [{ code: 'OLD01', actual: 6 }] });
    assert.equal(r.status, 200);
    assert.equal(r.data.received, true);
    const st = (await ql1('GET', '/api/stock')).data.rows.find(x => x.code === 'OLD01');
    assert.ok(st, 'sản phẩm phải có trong tồn kho và đã được active = 1');
    assert.equal(st.qty, 6);
    assert.equal(st.price, 120000);
  } finally { s.close(); }
});

test('Batch POST /api/opening: 50 SP + dedup + clear + 409 âm kho + reprice sau chốt', async () => {
  const s = await boot();
  try {
    const pids = [];
    await s.app.withDb(s.rawDb, async () => {
      // Dọn các phiếu chốt mẫu của CN1 để test được cả giai đoạn trước chốt (clear) lẫn sau chốt (reprice)
      await s.app.tools.run('delete from kk_closes where branch_id = 1');
      await s.app.tools.run('delete from kk_check_lines where check_id in (select id from kk_checks where branch_id = 1)');
      await s.app.tools.run('delete from kk_checks where branch_id = 1');
      for (let i = 1; i <= 50; i++) {
        const res = await s.app.tools.run(
          "insert into kk_products (branch_id, code, name, unit, price, source, active) values (null, ?, ?, 'kg', ?, 'tong', 1)",
          `BK${String(i).padStart(2, '0')}`, `Hàng batch ${i}`, 10000 * i
        );
        pids.push(Number(res.lastInsertRowid));
      }
    });
    const ql1 = await s.as('ql1');
    const items = pids.map((pid, idx) => ({ product_id: pid, qty: idx + 1, price: 20000 + idx * 100 }));
    // Thêm dòng trùng product_id cuối cùng (dòng sau thắng)
    items.push({ product_id: pids[0], qty: 99, price: 55000 });
    const r1 = await ql1('POST', '/api/opening', { items });
    assert.equal(r1.status, 200);
    assert.equal(r1.data.saved, 50);
    assert.equal(r1.data.cleared, 0);

    let st = (await ql1('GET', '/api/stock')).data.rows;
    const p0 = st.find(x => x.product_id === pids[0]);
    assert.equal(p0.qty, 99);
    assert.equal(p0.price, 55000);

    // Xóa 2 dòng trước khi chốt
    const r2 = await ql1('POST', '/api/opening', { items: [{ product_id: pids[48], qty: '' }, { product_id: pids[49], qty: '' }] });
    assert.equal(r2.status, 200);
    assert.equal(r2.data.cleared, 2);
    st = (await ql1('GET', '/api/stock')).data.rows;
    assert.equal(st.find(x => x.product_id === pids[48]), undefined);

    // Tạo phiếu hủy đã duyệt trên pids[1] (qty=2), thử sửa tồn đầu xuống 0 -> 409 và không sửa dòng nào trong batch
    const w = await ql1('POST', '/api/waste', { product_id: pids[1], qty: 2, reason: 'Hỏng test' });
    assert.equal((await ql1('POST', `/api/waste/${w.data.id}/decide`, { decision: 'duyet', solution: 'huy' })).status, 200);
    const rNeg = await ql1('POST', '/api/opening', {
      items: [
        { product_id: pids[2], qty: 77, price: 33000 },
        { product_id: pids[1], qty: 1, price: 20100 },
      ],
    });
    assert.equal(rNeg.status, 409);
    st = (await ql1('GET', '/api/stock')).data.rows;
    assert.equal(st.find(x => x.product_id === pids[2]).qty, 3, 'batch lỗi phải không ghi dở dang');

    // Chốt kiểm kho rồi sửa tồn đầu + giá -> cập nhật kk_closes + reprice kk_stock
    const ck = (await ql1('GET', '/api/check')).data;
    const lines = ck.lines.map(l => ({ product_id: l.product_id, actual: Math.max(0, l.book - 1) }));
    assert.equal((await ql1('POST', '/api/check/save', { lines })).status, 200);
    assert.equal((await ql1('POST', '/api/check/close')).status, 200);

    const rEdit = await ql1('POST', '/api/opening', { items: [{ product_id: pids[0], qty: 105, price: 88000 }] });
    assert.equal(rEdit.status, 200);
    const done = (await ql1('GET', '/api/check')).data;
    const line0 = done.lines.find(l => l.product_id === pids[0]);
    assert.equal(line0.open, 105);
    assert.equal(line0.used, 7); // trước đó open 99, actual 98 -> used 1; tăng open thêm 6 -> used = 7
    assert.equal(line0.price, 88000);
    st = (await ql1('GET', '/api/stock')).data.rows;
    assert.equal(st.find(x => x.product_id === pids[0]).price, 88000);
  } finally { s.close(); }
});

test('kkSummary COUNT(*) OVER(): KPI Mặt hàng hết tồn trả đúng tổng thật > 15', async () => {
  const s = await boot();
  try {
    await s.app.withDb(s.rawDb, async () => {
      for (let i = 1; i <= 20; i++) {
        const res = await s.app.tools.run(
          "insert into kk_products (branch_id, code, name, unit, price, source, active) values (null, ?, ?, 'kg', 10000, 'tong', 1)",
          `ZERO${String(i).padStart(2, '0')}`, `Hết tồn ${i}`
        );
        await s.app.tools.run('insert into kk_stock (branch_id, product_id, open_qty, in_qty, huy_qty, price) values (1, ?, 0, 0, 0, 10000)', Number(res.lastInsertRowid));
      }
    });
    const res = await fetch(s.base + '/internal/summary?days=7&branch=1', { headers: { 'X-Sync-Secret': SEC } });
    assert.equal(res.status, 200);
    const sum = await res.json();
    const kpi = sum.kpis.find(k => k.label === 'Mặt hàng hết tồn');
    const tbl = sum.tables.find(t => t.title === 'Hàng hết tồn');
    assert.ok(kpi.value >= 20, `Kỳ vọng >= 20, nhận ${kpi.value}`);
    assert.equal(tbl.rows.length, 15, 'Bảng vẫn limit 15 dòng');
  } finally { s.close(); }
});

test('Đợt 2B: edgeCacheJson SWR nền chống chạy đúp trong cùng isolate và xả xong trước khi đóng pool', async () => {
  const { edgeCacheJson } = await import('../src/cloud/pg.js');
  const store = new Map(), prev = globalThis.caches;
  globalThis.caches = {
    open: async () => ({
      async match(req) { const v = store.get(req.url); return v ? v.clone() : undefined; },
      async put(req, res) { store.set(req.url, res.clone()); },
    }),
  };
  try {
    const req = new Request('https://kk.test/internal/summary?days=7');
    store.set('https://kk.test/__cache/kk_swr_test', new Response(JSON.stringify({ _t: Date.now() - 40_000, d: { v: 1 } }), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' },
    }));
    let calls = 0, closed = false;
    const bg = [], track = p => bg.push(Promise.resolve(p).catch(() => {}));
    const loader = async () => { calls++; await new Promise(r => setTimeout(r, 15)); assert.equal(closed, false); return { v: 2 }; };
    const [a, b] = await Promise.all([
      edgeCacheJson(req, track, 'kk_swr_test', 300, loader, { swrMs: 30_000 }),
      edgeCacheJson(req, track, 'kk_swr_test', 300, loader, { swrMs: 30_000 }),
    ]);
    assert.equal(a.v, 1); assert.equal(b.v, 1);
    while (bg.length) await Promise.allSettled(bg.splice(0));
    closed = true;
    assert.equal(calls, 1);
    const c = await edgeCacheJson(req, track, 'kk_swr_test', 300, async () => ({ v: 9 }), { swrMs: 30_000 });
    assert.equal(c.v, 2);
  } finally { globalThis.caches = prev; }
});

test('mobile topbar dùng .top-act chuẩn 8px, sửa hover và làm rõ nút xóa dòng .rline', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const style = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const kk = readFileSync(new URL('../public/kk.css', import.meta.url), 'utf8');
  assert.match(app, /<div class="top-act">\$\{noMore \? `<button class="icon-btn" data-pw[^>]*>\$\{ic\('key'\)\}<\/button>` : ''\}<button class="icon-btn" data-logout/);
  assert.match(style, /\.topbar \.top-act\s*\{/);
  assert.match(style, /\.topbar \.icon-btn:hover\s*\{/);
  assert.match(kk, /\.rline button\.icon-btn\s*\{/);
});

test('POST /api/products: thêm lại mã hàng chi nhánh từng xóa (active=0) tự khôi phục 200, không nổ 500 23505', async () => {
  const s = await boot();
  try {
    const ql1 = await s.as('ql1'), ql2 = await s.as('ql2');
    const c1 = await ql1('POST', '/api/products', { code: 'RETEST01', name: 'Hàng CN1 v1', unit: 'kg', price: 50000, category: '' });
    assert.equal(c1.status, 200);
    const oldId = c1.data.id;
    // Ghi thử dòng tồn 0 với giá cũ để kiểm tra khôi phục cập nhật luôn giá mặc định
    await s.app.withDb(s.rawDb, () => s.app.tools.run('insert into kk_stock (branch_id, product_id, open_qty, in_qty, huy_qty, price) values (1, ?, 0, 0, 0, 50000)', oldId));
    const del = await ql1('POST', `/api/products/${oldId}/delete`);
    assert.equal(del.status, 200);
    // CN2 thêm cùng mã RETEST01 vẫn OK
    const c2 = await ql2('POST', '/api/products', { code: 'RETEST01', name: 'Hàng CN2', unit: 'chai', price: 30000, category: '' });
    assert.equal(c2.status, 200);
    // CN1 thêm lại RETEST01 -> tự mở lại (active=1) với tên & giá mới, không nổ 500
    const re = await ql1('POST', '/api/products', { code: 'retest01', name: 'Hàng CN1 v2', unit: 'gói', price: 65000, category: '' });
    assert.equal(re.status, 200);
    assert.equal(re.data.id, oldId);
    const list1 = (await ql1('GET', '/api/products')).data;
    const item = list1.find(x => x.code === 'RETEST01');
    assert.ok(item, 'phải hiện lại trong danh sách sản phẩm CN1');
    assert.equal(item.name, 'Hàng CN1 v2');
    assert.equal(item.unit, 'gói');
    assert.equal(item.price, 65000);
    const stPrice = await s.app.withDb(s.rawDb, () => s.app.tools.q1('select price from kk_stock where branch_id = 1 and product_id = ?', oldId));
    assert.equal(stPrice.price, 65000);
  } finally { s.close(); }
});

test('POST /api/products (sửa): chặn đổi mã trùng hàng Kho Tổng hoặc hàng cũ đã xóa, trả 400/409 rõ ràng', async () => {
  const s = await boot();
  try {
    const ql1 = await s.as('ql1');
    const a = await ql1('POST', '/api/products', { code: 'EDITA', name: 'Hàng A', unit: 'kg', price: 10000, category: '' });
    const b = await ql1('POST', '/api/products', { code: 'EDITB', name: 'Hàng B', unit: 'kg', price: 20000, category: '' });
    assert.equal(a.status, 200); assert.equal(b.status, 200);
    assert.equal((await ql1('POST', `/api/products/${a.data.id}/delete`)).status, 200);
    // Đổi EDITB -> EDITA (hàng cũ đã xóa) -> 409 rõ ràng, không 500
    const r1 = await ql1('POST', '/api/products', { id: b.data.id, code: 'EDITA', name: 'Hàng B', unit: 'kg', price: 20000, category: '' });
    assert.equal(r1.status, 409);
    // Đổi EDITB -> BC01 (hàng Kho Tổng) -> 400 rõ ràng
    const r2 = await ql1('POST', '/api/products', { id: b.data.id, code: 'BC01', name: 'Hàng B', unit: 'kg', price: 20000, category: '' });
    assert.equal(r2.status, 400);
  } finally { s.close(); }
});
