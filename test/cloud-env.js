// Dựng KIỂM KHO CN bản Cloudflare trên Postgres thật trong bộ nhớ (PGlite), bọc bằng máy chủ http để dùng lại bộ test cũ.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { wrapPglite, pgliteParsers } from '../src/cloud/pg.js';
import { createApp } from '../src/cloud/app.js';

export async function newPg() {
  const pg = new PGlite({ extensions: { pgcrypto }, parsers: pgliteParsers });
  await pg.exec('create schema extensions; set search_path = public, extensions;');
  await pg.exec(readFileSync(new URL('../supabase/01-tao-bang-kk.sql', import.meta.url), 'utf8'));
  await pg.exec(readFileSync(new URL('../supabase/02-ton-dau-ky.sql', import.meta.url), 'utf8'));
  await pg.exec(readFileSync(new URL('../supabase/03-bao-lech.sql', import.meta.url), 'utf8'));
  await pg.exec(readFileSync(new URL('../supabase/04-kiem-ton.sql', import.meta.url), 'utf8'));
  return pg;
}
export const toHttp = (app, db) => http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await app.handle(new Request('http://' + req.headers.host + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), { db, assets: null });
  const headers = {}; r.headers.forEach((v, k) => { headers[k] = k === 'set-cookie' ? r.headers.getSetCookie() : v; });
  res.writeHead(r.status, headers); res.end(Buffer.from(await r.arrayBuffer()));
});
// seed: hàm async nhận { run, q, q1, hashPw, addDays, today, signBill }. Luôn có tài khoản admin (TỔNG, demo1234) như bản chạy trên máy.
export async function createCloudApp({ seed, demo = true, syncSecret = '', khoUrl, fetchFn } = {}) {
  const pg = await newPg(), db = wrapPglite(pg), app = createApp({ demo, syncSecret, khoUrl, fetchFn });
  await app.withDb(db, async () => {
    const { run, hashPw } = app.tools;
    await run("insert into kk_users (username, name, role, pass) values ('admin', 'Quản lý chuỗi', 'quanly', ?)", await hashPw('demo1234'));
    if (seed) await seed(app.tools);
  });
  return { server: toHttp(app, db), db: { close: () => pg.close() }, pg, app, rawDb: db };
}
