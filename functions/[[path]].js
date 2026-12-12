// Cloudflare Pages Functions cho KIỂM KHO CN. Bí mật (SYNC_SECRET) đặt trên Cloudflare, không để trong code.
import { createApp } from '../src/cloud/app.js';
import { connectPostgres, readCache } from '../src/cloud/pg.js';

let app; // dựng 1 lần mỗi isolate
export async function onRequest({ request, env, waitUntil }) {
  const url = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
  if (!url) return Response.json({ error: 'Chưa cấu hình kết nối database (Hyperdrive hoặc DATABASE_URL)' }, { status: 500 });
  app ||= createApp({ syncSecret: env.SYNC_SECRET || '', khoUrl: env.KHO_URL || 'https://kengbbq-tongkho.pages.dev' });
  const { db: raw, close } = connectPostgres(url, { ssl: !env.HYPERDRIVE }), db = request.method === 'GET' ? readCache(raw) : raw;
  try { return await app.handle(request, { db, assets: r => env.ASSETS.fetch(r) }); } finally { waitUntil(close()); }
}
