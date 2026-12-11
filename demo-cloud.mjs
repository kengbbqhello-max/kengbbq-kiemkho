// Chạy thử bản cloud của KIỂM KHO CN ngay trên máy: npm run demo:cloud → http://localhost:3531 (admin, ql1, lead1, nv1, ql2, nv2 / demo1234)
// Dùng ĐÚNG code của web thật (src/cloud) với Postgres giả lập trong bộ nhớ (PGlite); không đụng Supabase, tắt là mất. Hàng mẫu lấy từ Kho Tổng trên máy (chỉ đọc) nếu có.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { createCloudApp } from './test/cloud-env.js';
import { seedDemo } from './src/cloud/demo-data.js';
import { readKho } from './scripts/kho-source.js';

let kho = null; try { kho = readKho(); } catch {}
const { app, rawDb } = await createCloudApp({ seed: a => seedDemo({ ...a, kho }), syncSecret: 'demo-sync-secret' });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const assets = async r => { const p = new URL(r.url).pathname, f = join('public', normalize(p === '/' ? 'index.html' : decodeURIComponent(p)));
  return f.startsWith('public') && existsSync(f) && statSync(f).isFile() ? new Response(readFileSync(f), { headers: { 'content-type': TYPES[extname(f)] || 'application/octet-stream' } }) : new Response('Không tìm thấy', { status: 404 }); };
http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await app.handle(new Request('http://' + req.headers.host + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), { db: rawDb, assets });
  const headers = {}; r.headers.forEach((v, k) => { headers[k] = k === 'set-cookie' ? r.headers.getSetCookie() : v; });
  res.writeHead(r.status, headers); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(3531, () => console.log('KIỂM KHO CN (bản cloud, DEMO): http://localhost:3531'));
