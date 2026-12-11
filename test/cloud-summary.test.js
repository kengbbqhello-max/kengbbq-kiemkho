import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudApp } from './cloud-env.js';
import { seedDemo } from '../src/cloud/demo-data.js';

test('KIỂM KHO CN /internal/summary: cần khóa, trả đúng định dạng chung, lọc được theo chi nhánh', async () => {
  const { server, db } = await createCloudApp({ seed: seedDemo, syncSecret: 'sec' });
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`, get = (p, secret) => fetch(base + p, { headers: secret ? { 'X-Sync-Secret': secret } : {} });
  try {
    assert.equal((await get('/internal/summary')).status, 403);
    const all = await (await get('/internal/summary?days=7', 'sec')).json();
    assert.equal(all.site, 'kiemkho'); assert.ok(all.kpis.length >= 5 && all.charts.length >= 2 && all.tables.length >= 3);
    for (const c of all.charts) for (const s of c.series) assert.equal(s.data.length, c.labels.length);
    const need = all.tables.find(t => t.title.startsWith('Hàng cần nhập')); assert.ok(need && need.cols.length === 6 && need.rows.length > 0, 'demo có hàng dưới tồn min'); assert.ok(all.kpis.some(k => k.label === 'Hàng cần nhập'));
    const one = await (await get('/internal/summary?days=30&branch=1', 'sec')).json();
    assert.equal(one.tables.at(-1).rows.length, 1);
    assert.equal((await get('/internal/summary?branch=1%20or%201%3D1', 'sec')).status, 200);
  } finally { server.closeAllConnections(); server.close(); db.close(); }
});
