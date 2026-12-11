// Đăng nhập một lần từ KẺNG BBQ TỔNG, bản chạy trên Cloudflare (Web Crypto). Cùng định dạng mã với sso.js ở các trang khác: base64url(JSON {s, a, exp, n}) + '.' + HMAC-SHA256(SYNC_SECRET, 'sso:' + phần đầu).
const enc = new TextEncoder(), TTL = 30_000;
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fail = (m, status = 403) => Object.assign(new Error(m), { status });
const used = new Map(); // shortcut: nonce đã dùng nhớ trong RAM của một isolate; Cloudflare có thể chạy nhiều isolate nên trong 30 giây mã có thể dùng lại ở isolate khác, khi đó chuyển sang lưu ở DB
export async function verifySsoWeb(code, secret, site, now = Date.now()) {
  if (!secret) throw fail('Chưa cài khóa bí mật SYNC_SECRET', 503);
  const [body, sig] = String(code || '').split('.');
  if (!body || !sig) throw fail('Mã đăng nhập không hợp lệ');
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = b64u(await crypto.subtle.sign('HMAC', key, enc.encode('sso:' + body)));
  let diff = want.length ^ sig.length; for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ (sig.charCodeAt(i) || 0);
  if (diff) throw fail('Mã đăng nhập không hợp lệ');
  let p; try { p = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/'))); } catch { throw fail('Mã đăng nhập không hợp lệ'); }
  if (p.s !== site) throw fail('Mã đăng nhập không dành cho trang này');
  if (!(p.exp > now) || p.exp - now > TTL) throw fail('Mã đăng nhập đã hết hạn');
  for (const [n, e] of used) if (e < now) used.delete(n);
  if (used.has(p.n)) throw fail('Mã đăng nhập đã được dùng');
  used.set(p.n, p.exp);
  return p;
}
export const ssoFail = msg => `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Không vào được</title><body style="font-family:system-ui;max-width:420px;margin:15vh auto;padding:0 20px;color:#47382b"><h2>Không đăng nhập tự động được</h2><p>${msg.replace(/[<>&]/g, '')}.</p><p>Hãy quay lại KẺNG BBQ TỔNG và bấm vào trang cần vào một lần nữa, hoặc <a href="/">đăng nhập thường</a>.</p></body>`;
