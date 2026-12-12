// Nhận phiếu giao không cần quét; lệch thì quản lý/leader xác nhận rồi gửi Kho Tổng. Chạy trên cả bản máy và bản cloud.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { seedDemo } from '../demo-data.js';
import { createCloudApp } from './cloud-env.js';
import { seedDemo as seedCloud } from '../src/cloud/demo-data.js';

const sent = []; let khoOk = true, rej = null; const agreed = [];
const BILL = code => ({ code, date: '2026-12-12', status: 'dang_giao', diff: null, items: [{ code: 'BC01', name: 'Ba chỉ bò Mỹ', unit: 'kg', qty: 5, price: 300000 }, { code: 'NEW9', name: 'Hàng mới', unit: 'kg', qty: 2, price: 1000 }] });
const fetchFn = async (url, opt) => {
  assert.equal(opt.headers['X-Sync-Secret'], 'sec');
  if (url.includes('/internal/bills')) return Response.json({ bills: [BILL('PG1'), { ...BILL('PG2'), diff: rej }] });
  if (!khoOk) return Response.json({ error: 'Đơn đã hủy' }, { status: 409 });
  (url.endsWith('/lech-dong-y') ? agreed : sent).push(JSON.parse(opt.body)); return Response.json({ ok: true });
};
const opts = { syncSecret: 'sec', khoUrl: 'http://kho.test', fetchFn };

for (const [name, boot] of [
  ['máy', async () => createApp({ demo: true, seed: seedDemo, ...opts }).server],
  ['cloud', async () => (await createCloudApp({ seed: seedCloud, ...opts })).server],
]) test(`phiếu giao (${name}): nhận đúng thì nhập luôn; lệch thì chờ xác nhận, gửi Kho rồi mới nhập`, async () => {
  sent.length = 0; agreed.length = 0; khoOk = true; rej = null;
  const server = await boot(); await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const as = async u => { let cookie = ''; const c = async (p, body) => { const res = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) }); const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: res.status, data: await res.json().catch(() => null) }; }; await c('/api/auth/login', { username: u, password: 'demo1234' }); return c; };
  try {
    const nv = await as('nv1'), ld = await as('lead1');
    let d = (await nv('/api/bills')).data; assert.deepEqual(d.waiting.map(x => x.code), ['PG1', 'PG2']); assert.equal(d.waiting[0].items[0].price, undefined, 'nhân viên không thấy giá');
    assert.deepEqual((await nv('/api/bills/receive', { code: 'PG1' })).data, { received: true });
    assert.equal((await nv('/api/bills/receive', { code: 'PG1' })).status, 409, 'không nhập hai lần');
    assert.deepEqual((await nv('/api/bills/receive', { code: 'PG2', items: [{ code: 'BC01', actual: 4 }], note: 'thiếu 1kg' })).data, { pending: true });
    d = (await ld('/api/bills')).data; assert.deepEqual(d.waiting, []); assert.equal(d.pending[0].items[0].actual, 4);
    const id = d.pending[0].id;
    assert.equal((await nv(`/api/bills/diffs/${id}/confirm`, {})).status, 403, 'nhân viên không tự xác nhận');
    khoOk = false; assert.equal((await ld(`/api/bills/diffs/${id}/confirm`, {})).status, 502);
    assert.equal((await ld('/api/bills')).data.pending.length, 1, 'Kho không nhận thì giữ nguyên');
    khoOk = true; assert.deepEqual((await ld(`/api/bills/diffs/${id}/confirm`, { items: [{ code: 'BC01', actual: 3.5 }] })).data, { received: true, sent: 1 });
    assert.deepEqual(sent[0].items, [{ code: 'BC01', actual: 3.5 }]); assert.equal(sent[0].code, 'PG2');
    const rs = (await ld('/api/receipts?from=2000-01-01&to=2099-01-01')).data.filter(r => r.code === 'PG2');
    assert.equal(rs[0].items.find(i => i.name === 'Ba chỉ bò Mỹ').qty, 3.5);
    assert.equal((await ld('/api/bills')).data.pending.length, 0);
    assert.equal((await ld('/api/bills/agree', { code: 'PG2' })).status, 409, 'chưa bị từ chối');
    rej = { status: 'tu_choi', reason: 'đủ hàng', items: [{ code: 'BC01', name: 'Ba chỉ bò Mỹ', unit: 'kg', price: 300000, ordered: 5, actual: 3.5 }] };
    assert.equal((await nv('/api/bills/agree', { code: 'PG2' })).status, 403);
    assert.equal((await ld('/api/bills/resend', { code: 'PG2', note: 'có ảnh cân' })).status, 200);
    assert.deepEqual([sent.at(-1).items, sent.at(-1).note], [[{ code: 'BC01', actual: 3.5 }], 'có ảnh cân']);
    assert.equal((await ld('/api/bills/agree', { code: 'PG2' })).status, 200);
    assert.equal((await ld('/api/bills/agree', { code: 'PG2' })).status, 200, 'bấm lại không bù hai lần');
    const bu = (await ld('/api/receipts?from=2000-01-01&to=2099-01-01')).data.filter(r => r.code === 'PG2-BU');
    assert.equal(bu.length, 1); assert.equal(bu[0].items[0].qty, 1.5); assert.equal(agreed[0].code, 'PG2');
  } finally { server.closeAllConnections(); server.close(); }
});
