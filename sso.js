// Đăng nhập một lần từ KẺNG BBQ TỔNG sang các trang quản trị. File này giống hệt nhau ở hub và các trang con (sửa một nơi thì sửa hết).
// Mã = base64url(JSON {s: trang, a: tài khoản, exp, n}) + '.' + HMAC-SHA256(SYNC_SECRET, 'sso:' + phần đầu). Sống 30 giây, mỗi mã chỉ dùng một lần, chỉ dùng được cho đúng trang được cấp.
import crypto from 'node:crypto';
const mac = (body, secret) => crypto.createHmac('sha256', secret).update('sso:' + body).digest('base64url');
export const SSO_TTL = 30_000;

export function signSso(secret, site, account = '', now = Date.now()) { // account trống = tài khoản quản lý chuỗi của trang
  const body = Buffer.from(JSON.stringify({ s: site, a: account, exp: now + SSO_TTL, n: crypto.randomBytes(12).toString('hex') })).toString('base64url');
  return body + '.' + mac(body, secret);
}

const used = new Map(); // shortcut: nonce đã dùng nhớ trong RAM của một tiến trình; chạy nhiều bản sao cùng lúc thì mã có thể dùng lại trong 30 giây, khi đó chuyển sang lưu ở DB
export function verifySso(code, secret, site, now = Date.now()) {
  if (!secret) throw Object.assign(new Error('Chưa cài khóa bí mật SYNC_SECRET'), { status: 503 });
  const [body, sig] = String(code || '').split('.'), want = Buffer.from(mac(String(body), secret)), got = Buffer.from(String(sig));
  if (!body || got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw Object.assign(new Error('Mã đăng nhập không hợp lệ'), { status: 403 });
  let p; try { p = JSON.parse(Buffer.from(body, 'base64url').toString()); } catch { throw Object.assign(new Error('Mã đăng nhập không hợp lệ'), { status: 403 }); }
  if (p.s !== site) throw Object.assign(new Error('Mã đăng nhập không dành cho trang này'), { status: 403 });
  if (!(p.exp > now) || p.exp - now > SSO_TTL) throw Object.assign(new Error('Mã đăng nhập đã hết hạn'), { status: 403 });
  for (const [n, e] of used) if (e < now) used.delete(n);
  if (used.has(p.n)) throw Object.assign(new Error('Mã đăng nhập đã được dùng'), { status: 403 });
  used.set(p.n, p.exp);
  return p;
}

// Trang lỗi gọn khi mã sai: người dùng quay lại hub bấm lại.
export const ssoFail = msg => `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Không vào được</title><body style="font-family:system-ui;max-width:420px;margin:15vh auto;padding:0 20px;color:#47382b"><h2>Không đăng nhập tự động được</h2><p>${msg.replace(/[<>&]/g, '')}.</p><p>Hãy quay lại KẺNG BBQ TỔNG và bấm vào trang cần vào một lần nữa, hoặc <a href="/">đăng nhập thường</a>.</p></body>`;
