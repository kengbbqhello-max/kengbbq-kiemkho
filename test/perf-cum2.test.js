import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudApp } from './cloud-env.js';
import { seedDemo } from '../src/cloud/demo-data.js';
import { clearRevokeCache, syncRevocations } from '../src/cloud/session-cookie.js';

test('Cụm 2 Kiểm Kho: sc_kk giảm 1 DB query & lowItems() LEFT JOIN bắt cả SP có min_qty > 0 chưa có dòng kk_stock', async () => {
  const { db, app, pg, rawDb } = await createCloudApp({ seed: seedDemo, syncSecret: 'sec-kk-perf' });
  try {
    // Tạo 1 SP mới đặt tồn min = 5 nhưng chưa có bản ghi kk_stock nào ở chi nhánh 1
    const pid = await rawDb.insert("insert into kk_products (branch_id, code, name, unit, price, source, active) values (null, 'LOWNOSTOCK', 'Hàng chưa nhập tồn', 'kg', 100000, 'tong', 1)");
    await rawDb.run('insert into kk_min_stock (branch_id, product_id, min_qty) values (1, ?, 5)', pid);

    let qCount = 0;
    const countedDb = {
      all: (...a) => { qCount++; return rawDb.all(...a); },
      get: (...a) => { qCount++; return rawDb.get(...a); },
      run: (...a) => { qCount++; return rawDb.run(...a); },
      insert: (...a) => { qCount++; return rawDb.insert(...a); },
      tx: fn => rawDb.tx(fn),
    };
    const loginRes = await app.handle(new Request('https://kk.test/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ql1', password: 'demo1234' }),
    }), { db: countedDb });
    assert.equal(loginRes.status, 200);
    const cookies = loginRes.headers.getSetCookie();
    const sidC = cookies.find(c => c.startsWith('sid_kk='))?.split(';')[0];
    const scC = cookies.find(c => c.startsWith('sc_kk='))?.split(';')[0];
    assert.ok(sidC && scC, 'login phải cấp cả sid_kk và sc_kk');

    qCount = 0;
    const oNoSc = await app.handle(new Request('https://kk.test/api/overview', { headers: { Cookie: sidC } }), { db: countedDb });
    assert.equal(oNoSc.status, 200);
    const qWithout = qCount;

    qCount = 0;
    const oWithSc = await app.handle(new Request('https://kk.test/api/overview', { headers: { Cookie: `${sidC}; ${scC}` } }), { db: countedDb });
    assert.equal(oWithSc.status, 200);
    const qWith = qCount;
    assert.equal(qWith, qWithout - 1, `có sc_kk phải giảm đúng 1 DB query (${qWithout} -> ${qWith})`);

    const ov = await oWithSc.json();
    assert.ok(ov.branches.some(b => b.id === 1 && b.low_count >= 1), 'overview phải đếm được SP dưới min');

    const lowRes = await app.handle(new Request('https://kk.test/api/low', { headers: { Cookie: `${sidC}; ${scC}` } }), { db: countedDb });
    assert.equal(lowRes.status, 200);
    const lowList = await lowRes.json();
    assert.ok(lowList.some(x => x.code === 'LOWNOSTOCK' && x.qty === 0 && x.min === 5), 'lowItems() LEFT JOIN phải thấy SP có min_qty > 0 khi chưa có kk_stock');

    // CTE /api/receipts cũng chỉ 1 DB query (hoặc 2 nếu cần activeBranches) với sc_kk
    qCount = 0;
    const recRes = await app.handle(new Request('https://kk.test/api/receipts?from=2026-12-01&to=2026-12-31', { headers: { Cookie: `${sidC}; ${scC}` } }), { db: countedDb });
    assert.equal(recRes.status, 200);
    assert.ok(qCount <= 2, `/api/receipts CTE với sc_kk phải <= 2 DB query, thực tế ${qCount}`);

    // Thu hồi phiên xuyên isolate: /internal/sync khóa ql1 -> POST chặn ngay 401, GET chặn sau sync
    await pg.exec('create table if not exists app_session_revokes (scope text not null, user_id int not null default 0, revoked_at bigint not null, primary key (scope, user_id))');
    const synRes = await app.handle(new Request('https://kk.test/internal/sync', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sync-Secret': 'sec-kk-perf' },
      body: JSON.stringify({ branches: [], account: { username: 'ql1', name: 'QL1', role: 'quanly', branch_id: 1, active: false } }),
    }), { db: rawDb });
    assert.equal(synRes.status, 200);
    clearRevokeCache();
    const postRev = await app.handle(new Request('https://kk.test/api/waste', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `${sidC}; ${scC}` },
      body: JSON.stringify({ product_id: pid, qty: 1, reason: 'test' }),
    }), { db: rawDb });
    assert.equal(postRev.status, 401);
    await syncRevocations(rawDb, 'kk', { force: true });
    const getRev = await app.handle(new Request('https://kk.test/api/overview', {
      headers: { Cookie: `${sidC}; ${scC}` },
    }), { db: rawDb });
    assert.equal(getRev.status, 401);
  } finally {
    await db.close();
  }
});
