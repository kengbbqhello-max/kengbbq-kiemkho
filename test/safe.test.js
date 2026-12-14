import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function loadSafe() {
  const src = readFileSync(join(ROOT, 'public/core.js'), 'utf8');
  const start = src.indexOf('export const safe = fn =>');
  assert.ok(start >= 0, 'không tìm thấy export const safe trong public/core.js');
  let depth = 0, end = -1, inBody = false;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') { depth++; inBody = true; }
    else if (src[i] === '}') { depth--; if (inBody && depth === 0) { end = i + 1; break; } }
  }
  assert.ok(end > start, 'không trích được khối safe()');
  const snippet = src.slice(start, end).replace(/^export\s+/, '');
  const toasts = [];
  const toast = (msg, err) => toasts.push({ msg, err: !!err });
  const safe = new Function('toast', `${snippet}; return safe;`)(toast);
  return { safe, toasts };
}

test('P0-3: safe() không khóa nút submit khi click nổi lên document/body/main', async () => {
  const { safe } = loadSafe();
  const submitBtn = { tagName: 'BUTTON', disabled: false };
  const doc = { tagName: undefined, querySelector: () => submitBtn };
  let disabledDuringCall = null;
  const handler = safe(async () => { disabledDuringCall = submitBtn.disabled; });
  await handler({ type: 'click', currentTarget: doc, target: submitBtn });
  assert.equal(disabledDuringCall, false);
  assert.equal(submitBtn.disabled, false);
});

test('P0-3: safe() khóa đúng nút button trực tiếp và bảo toàn prevDis', async () => {
  const { safe } = loadSafe();
  const btn = { tagName: 'BUTTON', disabled: false };
  let inside = null;
  const h1 = safe(async () => { inside = btn.disabled; });
  await h1({ type: 'click', currentTarget: btn, target: btn });
  assert.equal(inside, true);
  assert.equal(btn.disabled, false);

  const preDisabled = { tagName: 'BUTTON', disabled: true };
  const h2 = safe(async () => {});
  await h2({ type: 'click', currentTarget: preDisabled, target: preDisabled });
  assert.equal(preDisabled.disabled, true);
});

test('P0-3: safe() xử lý submit (kể cả lúc busy), bỏ qua change và AbortError', async () => {
  const { safe, toasts } = loadSafe();
  const btn = { tagName: 'BUTTON', disabled: false };
  const form = { tagName: 'FORM', querySelector: () => btn };
  let resolvePending, ran = 0;
  const h = safe(async () => { ran++; await new Promise(r => { resolvePending = r; }); });

  let p1 = 0, p2 = 0;
  const first = h({ type: 'submit', currentTarget: form, target: form, submitter: btn, preventDefault() { p1++; } });
  assert.equal(p1, 1);
  assert.equal(btn.disabled, true);

  await h({ type: 'submit', currentTarget: form, target: form, submitter: btn, preventDefault() { p2++; } });
  assert.equal(p2, 1, 'submit lúc busy vẫn phải preventDefault()');
  assert.equal(ran, 1);

  resolvePending();
  await first;
  assert.equal(btn.disabled, false);

  const sel = { tagName: 'SELECT', querySelector: () => btn };
  let chDis = null;
  await safe(async () => { chDis = btn.disabled; })({ type: 'change', currentTarget: sel, target: sel });
  assert.equal(chDis, false);

  await safe(async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; })();
  assert.equal(toasts.length, 0);
  await safe(async () => { throw new Error('lỗi thật'); })();
  assert.deepEqual(toasts, [{ msg: 'lỗi thật', err: true }]);
});
