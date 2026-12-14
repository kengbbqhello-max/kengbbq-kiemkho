import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudApp } from './cloud-env.js';
import { seedDemo } from '../src/cloud/demo-data.js';
import { signSso } from '../sso.js';

const SEC = 'sec', SITE = 'kiemkho';
async function boot() {
  const { server, db } = await createCloudApp({ seed: seedDemo, syncSecret: SEC });
  await new Promise(r => server.listen(0, r));
  return { base: `http://localhost:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); db.close(); } };
}

test('đăng nhập một lần từ KẺNG BBQ TỔNG: mã đúng vào thẳng, mã sai/hết hạn/dùng lại/của trang khác bị từ chối', async () => {
  const { base, close } = await boot(); try {
    const go = code => fetch(base + '/sso?code=' + encodeURIComponent(code), { redirect: 'manual' });
    const code = signSso(SEC, SITE), r = await go(code);
    assert.equal(r.status, 302); const cookie = r.headers.get('set-cookie').split(';')[0];
    const me = await fetch(base + '/api/auth/me', { headers: { cookie } }); assert.equal(me.status, 200);
    const u = (await me.json()).user; assert.equal(u.branch_id ?? null, null, 'vào bằng tài khoản quản lý chuỗi'); assert.equal(u.role, 'quanly');
    assert.equal((await go(code)).status, 403, 'dùng lại mã');
    assert.equal((await go(signSso(SEC, 'trang-khac'))).status, 403, 'mã của trang khác');
    assert.equal((await go(signSso('sai-khoa', SITE))).status, 403, 'sai chữ ký');
    assert.equal((await go(signSso(SEC, SITE, '', Date.now() - 60_000))).status, 403, 'hết hạn');
    assert.equal((await go('rac')).status, 403);
    assert.equal((await go(signSso(SEC, SITE, 'ql1'))).status, 302, 'mã gắn tài khoản cụ thể');
    assert.equal((await go(signSso(SEC, SITE, 'khong-co'))).status, 403, 'tài khoản không tồn tại');
  } finally { close(); }
});

test('Đợt 2B: /sso trả 200 HTML trực tiếp khi Accept: text/html (bỏ 302, chèn replaceState + me:v1, Referrer-Policy)', async () => {
  const { db, app, rawDb } = await createCloudApp({ seed: seedDemo, syncSecret: SEC });
  try {
    const htmlAssets = async () => new Response('<!DOCTYPE html><html><head><title>KK</title></head><body>ok</body></html>', {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
    const code = signSso(SEC, SITE);
    const r = await app.handle(new Request('https://kk.test/sso?code=' + encodeURIComponent(code), {
      headers: { Accept: 'text/html,application/xhtml+xml' },
    }), { db: rawDb, assets: htmlAssets });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const sc = r.headers.get('set-cookie') || '';
    assert.match(sc, /^sid_kk=[0-9a-f]{48}; HttpOnly; SameSite=Lax; Path=\//);
    const token = sc.split(';')[0].split('=')[1];
    const html = await r.text();
    assert.ok(html.includes('history.replaceState(null,"","/")'));
    assert.ok(html.includes('sessionStorage.setItem("me:v1"'));
    assert.ok(!html.includes(token));
    const me = await app.handle(new Request('https://kk.test/api/auth/me', { headers: { Cookie: 'sid_kk=' + token } }), { db: rawDb });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.role, 'quanly');
  } finally { db.close(); }
});
