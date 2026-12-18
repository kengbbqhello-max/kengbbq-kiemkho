// Signed Session Cookie (HMAC-SHA256 qua Web Crypto) — bỏ 1 vòng truy vấn DB kiểm tra phiên trên mỗi API.
// Fail-closed: thiếu secret, sai chữ ký, hết hạn, lệch scope/token, hoặc user bị thu hồi trong isolate -> trả null (quay về kiểm tra DB).

const ENC = new TextEncoder();
const DEC = new TextDecoder();
const keyCache = new Map(); // secret -> Promise<CryptoKey>
const revokedAt = new Map(); // `${scope}:${userId|*}` -> epochMs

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

export function markRevoked(scope, userId = null) {
  const now = Date.now();
  if (revokedAt.size > 500) {
    const cutoff = now - 600_000;
    for (const [k, v] of revokedAt) if (v < cutoff) revokedAt.delete(k);
  }
  revokedAt.set(`${scope}:${userId == null ? '*' : userId}`, now);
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
