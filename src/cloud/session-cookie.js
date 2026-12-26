// Signed Session Cookie (HMAC-SHA256 qua Web Crypto) — bỏ 1 vòng truy vấn DB kiểm tra phiên trên mỗi GET API.
// Fail-closed: thiếu secret, sai chữ ký, hết hạn, lệch scope/token, hoặc user bị thu hồi (local hoặc bảng app_session_revokes) -> trả null (quay về kiểm tra DB).

const ENC = new TextEncoder();
const DEC = new TextDecoder();
const keyCache = new Map(); // secret -> Promise<CryptoKey>
const revokedAt = new Map(); // `${scope}:${userId|*}` -> epochMs
const lastSync = new Map(); // scope -> epochMs
const inflightSync = new Map(); // scope -> Promise<void>
const REVOKE_WINDOW_MS = 200_000; // > TTL 180s của sc_*

function b64uEnc(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64uDec(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getKey(secret) {
  let p = keyCache.get(secret);
  if (!p) {
    p = crypto.subtle.importKey('raw', ENC.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    if (keyCache.size >= 8) keyCache.clear();
    keyCache.set(secret, p);
  }
  return p;
}

const tokTag = token => String(token || '').slice(0, 16);

export function markRevoked(scope, userId = null, ts = Date.now()) {
  const now = Number(ts) || Date.now();
  if (revokedAt.size > 500) {
    const cutoff = now - 600_000;
    for (const [k, v] of revokedAt) if (v < cutoff) revokedAt.delete(k);
  }
  const key = `${scope}:${userId == null ? '*' : userId}`;
  const prev = revokedAt.get(key) || 0;
  const val = Math.max(prev, now);
  revokedAt.set(key, val);
  return val;
}

export function isRevoked(scope, userId, iat) {
  const all = revokedAt.get(`${scope}:*`);
  if (all && iat <= all) return true;
  if (userId != null) {
    const one = revokedAt.get(`${scope}:${userId}`);
    if (one && iat <= one) return true;
  }
  return false;
}

export function clearRevokeCache() {
  revokedAt.clear();
  lastSync.clear();
  inflightSync.clear();
}

// Ghi mốc thu hồi cả vào RAM isolate hiện tại lẫn bảng dùng chung app_session_revokes (xuyên isolate & xuyên web).
// LƯU Ý: luôn gọi NGOÀI transaction (sau khi tx commit) để tránh lỗi 42P01 làm abort transaction trên DB test chưa chạy SQL 08.
export async function persistRevoke(db, scope, userId = null) {
  const ts = markRevoked(scope, userId);
  if (typeof caches !== 'undefined' && caches?.default && scope) {
    try { await caches.default.delete(new Request(`https://sc-revokes.internal/${encodeURIComponent(scope)}`)); } catch {}
  }
  if (!db?.run || !scope) return ts;
  const uid = userId == null ? 0 : Number(userId);
  if (!Number.isInteger(uid) || uid < 0) return ts;
  try {
    await db.run(
      `INSERT INTO app_session_revokes (scope, user_id, revoked_at) VALUES (?, ?, ?)
       ON CONFLICT (scope, user_id) DO UPDATE SET revoked_at = GREATEST(app_session_revokes.revoked_at, EXCLUDED.revoked_at)`,
      scope, uid, ts,
    );
  } catch (e) {
    if (e?.code !== '42P01') console.error('persistRevoke failed:', e?.message || e);
  }
  return ts;
}

// Đồng bộ mốc thu hồi từ bảng app_session_revokes (cache Edge 10 giây trên Cloudflare Workers để giữ 0 DB query trên luồng GET nóng).
export async function syncRevocations(db, scope, { request = null, waitUntil = null, force = false, ttlMs = 10_000 } = {}) {
  if (!db?.all || !scope) return;
  const hasEdgeCache = typeof caches !== 'undefined' && caches?.default;
  if (!force && !hasEdgeCache) return;
  const now = Date.now();
  if (!force && now - (lastSync.get(scope) || 0) < ttlMs) return;
  if (!force && inflightSync.has(scope)) return inflightSync.get(scope);

  const job = (async () => {
    try {
      const cacheKey = hasEdgeCache ? new Request(`https://sc-revokes.internal/${encodeURIComponent(scope)}`) : null;
      let pairs = null;
      if (!force && cacheKey) {
        try {
          const hit = await caches.default.match(cacheKey);
          if (hit) pairs = await hit.json();
        } catch {}
      }
      if (!Array.isArray(pairs)) {
        const rows = await db.all('SELECT user_id, revoked_at FROM app_session_revokes WHERE scope = ? AND revoked_at > ?', scope, now - REVOKE_WINDOW_MS);
        pairs = rows.map(r => [Number(r.user_id) || 0, Number(r.revoked_at) || 0]);
        if (cacheKey) {
          const ttlSec = Math.max(1, Math.round(ttlMs / 1000));
          const putP = caches.default.put(cacheKey, new Response(JSON.stringify(pairs), {
            headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttlSec}` },
          })).catch(() => {});
          if (typeof waitUntil === 'function') waitUntil(putP);
        }
      }
      for (const [uid, ts] of pairs) {
        if (ts > 0) markRevoked(scope, uid === 0 ? null : uid, ts);
      }
      lastSync.set(scope, Date.now());
    } catch (e) {
      if (e?.code !== '42P01') console.error('syncRevocations failed:', e?.message || e);
      lastSync.set(scope, Date.now());
    } finally {
      inflightSync.delete(scope);
    }
  })();
  if (!force) inflightSync.set(scope, job);
  return job;
}

export async function signSession(secret, scope, token, user, ttlSec = 180) {
  if (!secret || !token || !user) return '';
  const allR = revokedAt.get(`${scope}:*`) || 0;
  const oneR = user.id != null ? (revokedAt.get(`${scope}:${user.id}`) || 0) : 0;
  const iat = Math.max(Date.now(), allR + 1, oneR + 1);
  const body = b64uEnc(ENC.encode(JSON.stringify({ s: scope, t: tokTag(token), iat, exp: iat + ttlSec * 1000, u: user })));
  const sig = await crypto.subtle.sign('HMAC', await getKey(secret), ENC.encode(body));
  return `${body}.${b64uEnc(new Uint8Array(sig))}`;
}

export async function verifySession(secret, scope, token, cookieVal) {
  if (!secret || !token || !cookieVal || typeof cookieVal !== 'string') return null;
  const dot = cookieVal.indexOf('.');
  if (dot <= 0 || dot !== cookieVal.lastIndexOf('.')) return null;
  const body = cookieVal.slice(0, dot);
  const sigB64 = cookieVal.slice(dot + 1);
  if (!body || !sigB64 || body.length > 4096) return null;
  try {
    const sig = b64uDec(sigB64);
    const ok = await crypto.subtle.verify('HMAC', await getKey(secret), sig, ENC.encode(body));
    if (!ok) return null;
    const p = JSON.parse(DEC.decode(b64uDec(body)));
    if (!p || p.s !== scope || p.t !== tokTag(token) || typeof p.exp !== 'number' || p.exp < Date.now() || !p.u) return null;
    if (isRevoked(scope, p.u.id, p.iat || 0)) return null;
    return p.u;
  } catch {
    return null;
  }
}

export function cookieStr(name, value, { maxAge, secure = false, sameSite = 'Lax', httpOnly = true } = {}) {
  const parts = [`${name}=${value}`, 'Path=/'];
  if (httpOnly) parts.push('HttpOnly');
  if (sameSite) parts.push(`SameSite=${sameSite}`);
  if (typeof maxAge === 'number') parts.push(`Max-Age=${maxAge}`);
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
