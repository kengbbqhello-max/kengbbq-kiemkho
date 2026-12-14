import test from 'node:test';
import assert from 'node:assert/strict';
import { connectPostgres } from '../src/cloud/pg.js';

function makeMockPool() {
  const events = new Map();
  const calls = [];
  let released = 0;
  let ended = false;
  const pool = {
    on(ev, fn) { events.set(ev, fn); },
    async query(text, params) {
      calls.push({ scope: 'pool', text, params });
      return { rows: [{ id: 1, ok: 1 }], rowCount: 1 };
    },
    async connect() {
      return {
        async query(text, params) {
          calls.push({ scope: 'tx', text, params });
          if (String(text).includes('BOOM')) throw new Error('boom');
          return { rows: [{ id: 42, val: 'ok' }], rowCount: 1 };
        },
        release() { released++; },
      };
    },
    async end() { ended = true; },
  };
  return { pool, events, calls, get released() { return released; }, get ended() { return ended; } };
}

test('P0-1: connectPostgres đăng ký pool error listener và chạy db.tx() đúng chuẩn', async () => {
  const mock = makeMockPool();
  const { db, close } = connectPostgres('postgres://fake', { pool: mock.pool });
  assert.equal(typeof mock.events.get('error'), 'function', 'phải gắn pool.on("error")');

  const out = await db.tx(async t => {
    const r = await t.run('UPDATE x SET a = ? WHERE id = ?', 1, 2);
    const g = await t.get('SELECT val FROM x WHERE id = ?', 2);
    const a = await t.all('SELECT val FROM x');
    const id = await t.insert('INSERT INTO x(a) VALUES(?)', 9);
    return { r, g, a, id };
  });

  assert.equal(out.r.changes, 1);
  assert.equal(out.g.val, 'ok');
  assert.equal(out.a.length, 1);
  assert.equal(out.id, 42);
  assert.equal(mock.released, 1);
  const txSql = mock.calls.filter(c => c.scope === 'tx').map(c => c.text);
  assert.equal(txSql[0], 'BEGIN');
  assert.equal(txSql.at(-1), 'COMMIT');
  await close();
  assert.equal(mock.ended, true);
});

test('P0-1: db.tx() ROLLBACK khi có lỗi và chặn lồng transaction', async () => {
  const mock = makeMockPool();
  const { db } = connectPostgres('postgres://fake', { pool: mock.pool });

  await assert.rejects(
    db.tx(async t => { await t.run('SELECT BOOM'); }),
    /boom/,
  );
  assert.equal(mock.released, 1);
  const txSql = mock.calls.filter(c => c.scope === 'tx').map(c => c.text);
  assert.equal(txSql[0], 'BEGIN');
  assert.equal(txSql.at(-1), 'ROLLBACK');

  await assert.rejects(
    db.tx(async t => t.tx(async () => {})),
    /Không lồng transaction/,
  );
  assert.equal(mock.released, 2);
});
