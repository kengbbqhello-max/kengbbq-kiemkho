// Lớp truy cập Postgres dùng chung (node-postgres / pg@^8.23.1).
import { Pool, types } from 'pg';

types.setTypeParser(20, Number);   // bigint -> Number
types.setTypeParser(1700, Number); // numeric -> Number

const toPg = text => { let n = 0; return text.replace(/\?/g, () => '$' + ++n); };

function wrap(exec, transaction) {
  const db = {
    all: async (text, ...p) => (await exec(toPg(text), p)).rows,
    get: async (text, ...p) => (await exec(toPg(text), p)).rows[0],
    run: async (text, ...p) => ({ changes: (await exec(toPg(text), p)).count }),
    insert: async (text, ...p) => (await exec(toPg(text) + ' RETURNING id', p)).rows[0].id,
    tx: fn => {
      if (!transaction) throw new Error('Không lồng transaction');
      return transaction(exec2 => fn(wrap(exec2, null)));
    },
  };
  return db;
}

export function connectPostgres(url, { ssl = !/localhost|127.0.0.1/.test(url), max = 3, pool: customPool } = {}) {
  const stats = { dbMs: 0, queries: 0 };
  const pool = customPool || new Pool({
    connectionString: url,
    max,
    ssl: ssl ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 5_000,
  });
  pool.on?.('error', () => {});
  const exec = s => async (text, params) => {
    const t0 = Date.now();
    const r = await s.query(text, params);
    stats.dbMs += Date.now() - t0;
    stats.queries++;
    return { rows: r.rows, count: r.rowCount ?? 0 };
  };
  const db = wrap(exec(pool), async fn => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(exec(client));
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });
  return { db, stats, close: () => pool.end().catch(() => {}) };
}

export function readCache(db) {
  const seen = new Map();
  const memo = kind => (text, ...p) => {
    const k = kind + text + JSON.stringify(p);
    if (!seen.has(k)) seen.set(k, db[kind](text, ...p));
    return seen.get(k).then(r => Array.isArray(r) ? r.map(x => ({ ...x })) : r && { ...r });
  };
  const write = kind => (...a) => { seen.clear(); return db[kind](...a); };
  return { all: memo('all'), get: memo('get'), run: write('run'), insert: write('insert'), tx: write('tx') };
}

const inflightSwr = new Set();
export async function edgeCacheJson(request, waitUntil, key, ttlSec, loader, { bypass = false, swrMs = 0, swrSec = 0, shouldCache = null } = {}) {
  const hasCache = typeof caches !== 'undefined' && request;
  if (!hasCache) return loader();
  const origin = new URL(request.url).origin;
  const req = new Request(`${origin}/__cache/${encodeURIComponent(key)}`);
  const swr = swrMs > 0 ? swrMs : (swrSec > 0 ? swrSec * 1000 : 0);
  let cache;
  try { cache = await caches.open('keng-v1'); } catch { return loader(); }
  const put = (data, defer = true) => {
    if (data === undefined || data === null) return Promise.resolve();
    if (shouldCache && !shouldCache(data)) return Promise.resolve();
    const res = new Response(JSON.stringify({ _t: Date.now(), d: data }), {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${ttlSec}` },
    });
    const p = cache.put(req, res).catch(() => {});
    if (defer && waitUntil) waitUntil(p);
    return p;
  };
  if (!bypass) {
    const hit = await cache.match(req).catch(() => null);
    if (hit) {
      try {
        const raw = await hit.json();
        const isWrap = raw && typeof raw === 'object' && !Array.isArray(raw) && '_t' in raw && 'd' in raw;
        const ts = isWrap ? raw._t : raw?._at;
        const data = isWrap ? raw.d : raw;
        if (swr > 0 && typeof ts === 'number' && Date.now() - ts > swr && waitUntil && !inflightSwr.has(key)) {
          inflightSwr.add(key);
          waitUntil(Promise.resolve().then(loader).then(fresh => put(fresh, false)).catch(() => {}).finally(() => inflightSwr.delete(key)));
        }
        return data;
      } catch {}
    }
  }
  const fresh = await loader();
  put(fresh, true);
  return fresh;
}

export function wrapPglite(pg) {
  const exec = s => async (text, params) => { const r = await s.query(text, params); return { rows: r.rows, count: r.affectedRows ?? r.rows.length }; };
  return wrap(exec(pg), fn => pg.transaction(tx => fn(exec(tx))));
}
export const pgliteParsers = { 20: Number, 1700: Number };
