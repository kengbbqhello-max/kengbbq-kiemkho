// Phần dùng chung của hai web nhân sự (QL Nhân Sự và Kẻng NV): hàm tiện ích, phiếu lương, khung trang và đăng nhập.
import { ic, gi } from '/icons.js';
export { ic, gi };

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const vnd = n => Number(n || 0).toLocaleString('vi-VN') + ' ₫';
export const num = n => Number(n || 0).toLocaleString('vi-VN', { maximumFractionDigits: 2 });
export const TZ = 'Asia/Ho_Chi_Minh';
export const hhmm = iso => iso ? new Date(iso).toLocaleTimeString('vi-VN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '';
export const dmy = d => d ? d.slice(8, 10) + '/' + d.slice(5, 7) : '';
export const dmyFull = d => d ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : '';
export const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
export const monday = d => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
export const DOW = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
export const dow = d => DOW[(new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7];
export const monthOf = d => d.slice(0, 7);
export const addMonth = (m, n) => { const [y, mo] = m.split('-').map(Number), t = y * 12 + mo - 1 + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; };
export const monthLabel = m => `Tháng ${m.slice(5)}/${m.slice(0, 4)}`;
export const initials = n => String(n || '?').trim().split(/\s+/).slice(-1)[0][0]?.toUpperCase() || '?';
export const back = ic('arrow').replace('<svg', '<svg style="transform:scaleX(-1)"');

export const REQ = { bu_cong: 'Chấm công bù', ung_luong: 'Ứng lương', nghi_phep: 'Nghỉ phép', tang_ca: 'Tăng ca' }; // 2 loại cũ chỉ để hiển thị lịch sử
export const REQ_ICON = { bu_cong: 'clock', ung_luong: 'wallet', nghi_phep: 'home', tang_ca: 'flame' };
export const STATUS = { cho: 'Chờ duyệt', duyet: 'Đã duyệt', tu_choi: 'Từ chối' };
export const statusBadge = s => `<span class="badge ${s === 'duyet' ? 'ok' : s === 'tu_choi' ? 'bad' : 'warn'}">${STATUS[s] || s}</span>`;
export const PAY = { ca: 'Theo ca', gio: 'Theo giờ', thang: 'Lương tháng' };

// ---------- Client SWR (sessionStorage) & Prefetch ----------
const SWR_PFX = 'swr:v1:';
const SWR_NO_CACHE = /^\/api\/(auth\/|backup|check($|\?)|clock|products\/lookup\/)/;
const swrInflight = new Map(), mutateHooks = new Set();
let swrUid = '', swrPrefetchBusy = 0;

export const setSwrUser = id => { swrUid = id == null ? '' : String(id); };
export const onMutate = fn => { mutateHooks.add(fn); return () => mutateHooks.delete(fn); };
const swrKeyOf = path => {
  const uid = swrUid || ctx.user?.id || (() => { try { return JSON.parse(sessionStorage.getItem('me:v1') || 'null')?.user?.id || ''; } catch { return ''; } })() || '0';
  const br = localStorage.getItem('nv-branch') || 'all';
  return `${SWR_PFX}${uid}:${br}:${path}`;
};
const swrRead = key => {
  try { const raw = sessionStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
};
const swrWrite = (key, data) => {
  try {
    const raw = JSON.stringify({ t: Date.now(), d: data });
    if (raw.length > 250_000) return;
    try { sessionStorage.setItem(key, raw); }
    catch {
      const entries = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k?.startsWith(SWR_PFX)) entries.push([k, swrRead(k)?.t || 0]);
      }
      entries.sort((a, b) => a[1] - b[1]);
      for (const [k] of entries.slice(0, Math.max(1, Math.ceil(entries.length / 2)))) sessionStorage.removeItem(k);
      try { sessionStorage.setItem(key, raw); } catch {}
    }
  } catch {}
};
export function clearSwrCache() {
  swrInflight.clear();
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k?.startsWith(SWR_PFX)) sessionStorage.removeItem(k);
    }
  } catch {}
  try { Object.keys(localStorage).filter(k => k.startsWith('swr:') || k.startsWith('kk:ov:')).forEach(k => localStorage.removeItem(k)); } catch {}
  for (const fn of mutateHooks) { try { fn(); } catch {} }
}
export function clearAllClientCache() {
  clearSwrCache();
  try { sessionStorage.removeItem('me:v1'); sessionStorage.removeItem('alerts:v1'); } catch {}
}
const canPrefetch = () => {
  const c = navigator.connection;
  return !(c && (c.saveData || c.effectiveType === '2g' || c.effectiveType === 'slow-2g'));
};
export async function swrGet(path, { ttlMs = 300e3, freshMs = 0, signal, onData } = {}) {
  if (SWR_NO_CACHE.test(path)) {
    const d = await api(path, { signal });
    onData?.(d, false);
    return d;
  }
  const key = swrKeyOf(path), hit = swrRead(key), age = hit ? Date.now() - (hit.t || 0) : Infinity;
  if (hit && age < ttlMs) {
    if (freshMs > 0 && age < freshMs) { onData?.(hit.d, false); return hit.d; }
    onData?.(hit.d, true);
  }
  let p = swrInflight.get(key);
  if (!p) {
    p = api(path, { signal }).then(d => { swrWrite(key, d); return d; }).finally(() => swrInflight.delete(key));
    swrInflight.set(key, p);
  }
  const fresh = await p;
  if (!signal?.aborted) onData?.(fresh, false);
  return fresh;
}
export function swrPrefetch(path, { freshMs = 10_000 } = {}) {
  if (!path || SWR_NO_CACHE.test(path) || !canPrefetch() || swrPrefetchBusy >= 2) return;
  const key = swrKeyOf(path), hit = swrRead(key);
  if ((hit && Date.now() - (hit.t || 0) < freshMs) || swrInflight.has(key)) return;
  swrPrefetchBusy++;
  const p = api(path).then(d => { swrWrite(key, d); return d; }).catch(() => {}).finally(() => { swrInflight.delete(key); swrPrefetchBusy = Math.max(0, swrPrefetchBusy - 1); });
  swrInflight.set(key, p);
}
export function bindNavPrefetch(resolver) {
  let hoverT = 0;
  const run = a => {
    if (!a || !canPrefetch()) return;
    const spec = resolver(a);
    if (!spec) return;
    for (const imp of (spec.imports || [])) { try { Promise.resolve(imp()).catch(() => {}); } catch {} }
    for (const u of (spec.apis || [])) swrPrefetch(u);
  };
  const match = t => t?.closest?.('.side a[data-id], .tabbar a[data-id], dialog.sheet a[data-id]');
  document.addEventListener('pointerenter', e => {
    const a = match(e.target); if (!a) return;
    clearTimeout(hoverT); hoverT = setTimeout(() => run(a), 65);
  }, true);
  document.addEventListener('pointerleave', e => { if (match(e.target)) clearTimeout(hoverT); }, true);
  document.addEventListener('touchstart', e => { const a = match(e.target); if (a) run(a); }, { passive: true, capture: true });
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const branch = localStorage.getItem('nv-branch'); // quản lý tất cả chi nhánh: chi nhánh đang chọn
  const res = await fetch(path, { method, signal, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(branch ? { 'X-Branch': branch } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/api/auth/')) { clearAllClientCache(); location.reload(); throw Object.assign(new Error('Vui lòng đăng nhập'), { status: 401 }); }
  if (!res.ok) throw Object.assign(new Error(data.error || 'Có lỗi xảy ra'), { status: res.status });
  if (method !== 'GET' && method !== 'HEAD') clearSwrCache();
  return data;
}
export const post = (path, body) => api(path, { method: 'POST', body: body || {} });

export function toast(msg, isError = false) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = msg; t.className = isError ? 'err' : ''; t.style.display = 'block';
  clearTimeout(t._h); t._h = setTimeout(() => (t.style.display = 'none'), isError ? 5000 : 2500);
}
export const safe = fn => {
  let busy = false;
  return async function (...a) {
    const ev = a[0];
    const isEvent = ev && typeof ev === 'object' && ('currentTarget' in ev || 'target' in ev);
    if (isEvent && ev.type === 'submit' && typeof ev.preventDefault === 'function') ev.preventDefault();
    if (busy) return;
    let btn = null;
    if (isEvent) {
      if (ev.type === 'submit') {
        btn = ev.submitter || (ev.target?.tagName === 'FORM'
          ? ev.target.querySelector('button[type="submit"], button:not([type]), button.primary')
          : null);
      } else if (ev.type === 'click' && ev.currentTarget?.tagName === 'BUTTON') {
        btn = ev.currentTarget;
      }
    }
    busy = true;
    const prevDis = btn ? btn.disabled : false;
    if (btn && !prevDis) btn.disabled = true;
    try { return await fn.apply(this, a); }
    catch (e) { if (e?.name !== 'AbortError') toast(e.message, true); }
    finally { busy = false; if (btn && !prevDis) btn.disabled = false; }
  };
};

// Hộp thoại: trả về phần tử <dialog>; nút có data-close đóng hộp.
export function modal(html, cls = '') {
  const d = document.createElement('dialog'); d.className = cls; d.innerHTML = html;
  d.addEventListener('click', e => { if (e.target.closest('[data-close]')) d.close(); });
  d.addEventListener('close', () => d.remove());
  document.body.append(d); d.showModal(); return d;
}
export const confirmBox = msg => new Promise(ok => {
  const d = modal(`<h2>${esc(msg)}</h2><div class="row" style="margin-top:14px"><button data-close>Hủy</button><button class="primary" data-yes>Đồng ý</button></div>`, 'dlg-sm');
  d.querySelector('[data-yes]').onclick = () => { ok(true); d.close(); };
  d.addEventListener('close', () => ok(false));
});
export function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
export const XLSX_T = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const qrImg = (text, size = 220) => `<img class="qr" alt="Mã QR" width="${size}" height="${size}" src="/api/qr.svg?text=${encodeURIComponent(text)}">`;
export const copyText = safe(async (text, what = 'nội dung') => { await navigator.clipboard.writeText(text); toast(`Đã sao chép ${what}`); });

// Các dòng của phiếu lương: dùng chung cho phiếu trên màn hình và phiếu xuất ảnh/PDF. Mỗi chi nhánh một phần, cuối phiếu là tổng.
export function slipLines(p) {
  const L = [], multi = p.sections.length > 1 || !p.full;
  for (const s of p.sections) {
    if (multi) L.push({ label: s.branch_name + (s.position ? ' · ' + s.position : ''), value: '', cls: 'sec' });
    L.push({ label: s.pay_type === 'thang' ? `Lương tháng (${s.days} công)` : s.pay_type === 'gio' ? `Lương giờ (${num(s.hours)} giờ × ${vnd(s.rate)})` : `Lương theo ca (${s.days} ngày, ${num(s.hours)} giờ)`, value: vnd(s.base) });
    for (const a of s.adjustments) L.push({ label: (a.note || (a.kind === 'tru' ? 'Khoản trừ' : a.kind === 'phucap' ? 'Phụ cấp' : 'Thưởng')) + (a.kind === 'tru' ? ' (trừ)' : ''), value: (a.kind === 'tru' ? '− ' : '+ ') + vnd(a.amount), cls: a.kind === 'tru' ? 'minus' : 'plus' });
    if (s.late_fine) L.push({ label: `Phạt đi trễ (${s.late_count || 0} lần)`, value: '− ' + vnd(s.late_fine), cls: 'minus' });
    if (multi) L.push({ label: 'Cộng ' + s.branch_name, value: vnd(s.subtotal), cls: 'sub' });
  }
  L.push({ label: p.full ? 'Tổng lương' : 'Lương tại chi nhánh này', value: vnd(p.total), cls: 'sum' });
  if (p.full) {
    if (p.advance) L.push({ label: 'Đã ứng', value: '− ' + vnd(p.advance), cls: 'minus' });
    if (p.paid) L.push({ label: 'Đã trả', value: '− ' + vnd(p.paid), cls: 'minus' });
    L.push({ label: 'Còn phải trả', value: vnd(p.due), cls: 'sum due' });
  }
  return L;
}
export const payslipHtml = p => `<table class="slip"><tbody>${slipLines(p).map(l => l.cls === 'sec' ? `<tr class="sec"><td colspan="2">${esc(l.label)}</td></tr>` : `<tr class="${l.cls?.includes('sum') || l.cls === 'sub' ? l.cls : ''}"><td>${esc(l.label)}</td><td class="num ${l.cls?.includes('sum') || l.cls === 'sub' ? '' : l.cls || ''}">${esc(l.value)}</td></tr>`).join('')}</tbody></table>`;
export const bankLine = p => p.bank_acc ? `${p.bank_name ? p.bank_name + ' · ' : ''}${p.bank_acc}${p.bank_holder ? ' · ' + p.bank_holder : ''}` : '';

// ---------- khung trang ----------
export const ctx = { user: null, shop: null, roles: {} };
const currentId = () => (location.hash.replace(/^#\/?/, '').split('?')[0]) || '';

/* cfg: { brand, sub, tag, bullets: [[icon, chữ]], join, items: [{id,label,short,icon}], tabOrder, pages: {id: fn(view)}, home, pending: true|false, onReady } */
export async function bootApp(cfg) {
  let items = cfg.items, pageIds = new Set(items.map(i => i.id));
  const brandHtml = () => `<a class="brand" href="#/"><img src="/logo.png" width="46" height="46" alt="Logo Kẻng BBQ"><span><b>${esc(cfg.brand)}</b><small>${esc(ctx.shop.name)} · ${esc(cfg.sub)}</small></span></a>`;
  let me;
  try { me = await api('/api/auth/me'); } catch { return renderAuth(cfg, (await api('/api/auth/hint').catch(() => ({}))).hint); }
  Object.assign(ctx, { user: me.user, shop: me.shop, roles: me.roles });
  items = items.filter(i => (!i.chain || (me.user.role === 'admin' && !me.user.branch_id)) && (!i.lead || me.shop.lead?.length)); pageIds = new Set(items.map(i => i.id)); // mục chain: chỉ admin quản lý chuỗi
  const maxTabs = cfg.maxTabs || 4, noMore = items.length <= maxTabs; // thanh dưới điện thoại: tối đa maxTabs mục, nhiều hơn thì thêm nút "Thêm"

  const link = it => `<a href="#/${it.id}" data-id="${it.id}"><span class="ic">${gi(it.icon)}</span><span class="lbl">${esc(it.short || it.label)}</span></a>`;
  const tabs = (cfg.tabOrder || items.map(i => i.id)).map(id => items.find(i => i.id === id)).filter(Boolean).slice(0, maxTabs);
  const meHtml = `<span class="av" aria-hidden="true">${esc(initials(ctx.user.name))}</span><div><b>${esc(ctx.user.name)}</b>${esc(ctx.user.position || ctx.roles[ctx.user.role])}</div>`;
  document.body.className = 'has-side';
  document.body.innerHTML = `<aside class="side">${brandHtml()}<nav aria-label="Menu chính">${items.map(link).join('')}</nav>
      ${cfg.pending ? '<a class="alert" id="pendAlert" href="#/duyet" hidden></a>' : ''}
      <div class="me">${meHtml}<div class="btns"><button class="sm" data-pw>Đổi mật khẩu</button><button class="sm" data-logout>Đăng xuất</button></div></div></aside>
    <header class="topbar">${brandHtml()}${cfg.pending ? `<a class="icon-btn" href="#/duyet" style="margin-left:auto" aria-label="Việc chờ duyệt" id="bell" hidden>${ic('bell')}<span class="dot" id="bellCount"></span></a>` : `<button class="icon-btn" style="margin-left:auto" data-logout aria-label="Đăng xuất">${ic('x')}</button>`}</header>
    ${cfg.branchBar || ctx.shop.lead?.length > 1 ? '<div id="branchBar" class="branch-bar"></div>' : ''}<main id="view" aria-live="polite"></main>
    <nav class="tabbar" aria-label="Menu nhanh">${tabs.map(link).join('')}${noMore ? '' : `<button type="button" data-more><span class="ic">${gi('menu')}</span><span class="lbl">Thêm</span></button>`}</nav>
    ${noMore ? '' : `<dialog class="sheet"><div style="display:flex;gap:12px;align-items:center">${meHtml}</div><nav aria-label="Toàn bộ menu">${items.map(link).join('')}</nav>
      <div class="row"><button data-pw>${ic('key')} Đổi mật khẩu</button><button data-logout class="danger">Đăng xuất</button></div><p style="margin-bottom:0"><button data-close style="width:100%">Đóng</button></p></dialog>`}`;
  const sheet = $('.sheet');
  if ($('#branchBar')) renderBranchBar();
  document.body.onclick = safe(async e => {
    const t = e.target.closest('[data-pw],[data-logout],[data-more],[data-close]'); if (!t) return;
    if (t.hasAttribute('data-more')) return sheet.showModal();
    if (t.hasAttribute('data-close') && t.closest('.sheet')) return sheet.close();
    if (t.hasAttribute('data-logout')) { await post('/api/auth/logout'); location.hash = ''; location.reload(); return; }
    if (t.hasAttribute('data-pw')) { sheet?.open && sheet.close(); changePassword(); }
  });
  sheet?.addEventListener('click', e => { if (e.target.closest('a')) sheet.close(); });

  const refreshPending = async () => {
    if (!cfg.pending) return;
    const { n } = await api('/api/pending').catch(() => ({ n: 0 })), a = $('#pendAlert'), b = $('#bell'); if (!a) return;
    a.hidden = !n; b.hidden = !n; $('#bellCount').textContent = n; a.innerHTML = `${ic('bell')} <b>${n}</b> việc đang chờ duyệt`;
  };
  async function route() {
    let id = currentId();
    if (!pageIds.has(id)) { if (id) return (location.hash = '#/' + cfg.home); id = cfg.home; }
    $$('[data-id]').forEach(a => a.classList.toggle('on', a.dataset.id === id));
    $('.tabbar [data-more]')?.classList.toggle('on', !$$('.tabbar a').some(a => a.dataset.id === id));
    const view = $('#view'); view.innerHTML = '<p class="muted">Đang tải…</p>';
    try { await cfg.pages[id](view); } catch (e) { view.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
    scrollTo(0, 0); refreshPending();
  }
  addEventListener('hashchange', route);
  setInterval(refreshPending, 60000);
  route();
}

// Thanh chi nhánh: tài khoản chi nhánh thấy tên chi nhánh của mình; tài khoản tất cả chi nhánh chọn chi nhánh đang làm việc.
function renderBranchBar() {
  const bar = $('#branchBar'), s = ctx.shop;
  if (ctx.user.role !== 'admin') { // Leader làm Leader ở nhiều chi nhánh: chọn chi nhánh đang làm việc
    bar.innerHTML = `<label class="bb-label" for="branchSel">${gi('store')} Leader tại</label><select id="branchSel" aria-label="Chọn chi nhánh">${s.lead.map(b => `<option value="${b.id}" ${b.id === s.lead_bid ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>`;
    return ($('#branchSel').onchange = e => { localStorage.setItem('nv-branch', e.target.value); location.reload(); });
  }
  if (!s.all) return (bar.innerHTML = `<span class="bb-label">${gi('store')} <b>${esc(s.name)}</b></span>`);
  bar.innerHTML = `<label class="bb-label" for="branchSel">${gi('store')} Chi nhánh</label><select id="branchSel" aria-label="Chọn chi nhánh">${s.branches.map(b => `<option value="${b.id}" ${b.id === s.bid ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>`;
  $('#branchSel').onchange = e => { localStorage.setItem('nv-branch', e.target.value); location.reload(); };
}

function changePassword() {
  const d = modal(`<h2>Đổi mật khẩu</h2><form id="f"><p><label>Mật khẩu hiện tại</label><input id="a" type="password" autocomplete="current-password" required></p>
    <p><label>Mật khẩu mới (tối thiểu 6 ký tự)</label><input id="b" type="password" autocomplete="new-password" minlength="6" required></p>
    <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
  $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post('/api/auth/password', { old_password: $('#a', d).value, new_password: $('#b', d).value }); d.close(); toast('Đã đổi mật khẩu'); });
}

function renderAuth(cfg, hint) {
  const code = new URLSearchParams(location.search).get('join') || '';
  document.body.className = 'auth';
  document.body.innerHTML = `<section class="auth-hero"><img src="/logo.png" width="46" height="46" alt="Logo Kẻng BBQ — Hệ thống lẩu nướng"><div class="name">${esc(cfg.brand)}</div>
    <div class="sub">${esc(cfg.tag)}</div><ul>${cfg.bullets.map(([i, t]) => `<li>${gi(i)} ${esc(t)}</li>`).join('')}</ul></section>
    <section class="auth-pane"><div style="width:min(400px,100%)">
    <form class="card" id="f" style="padding:30px"><h1>Đăng nhập</h1><p class="muted" style="margin-top:0">${esc(cfg.authSub)}</p>
      <p><label for="u">Tên đăng nhập hoặc số điện thoại</label><input id="u" autocomplete="username" required autofocus></p>
      <p><label for="p">Mật khẩu</label><input id="p" type="password" autocomplete="current-password" required></p>
      <button class="primary" style="width:100%;padding:14px;margin-top:6px">Đăng nhập</button>
      ${cfg.join ? '<p style="text-align:center;margin:14px 0 0"><a href="#" id="toJoin">Tôi có mã nhóm, muốn tham gia</a></p>' : ''}
      ${hint ? `<p class="demo-hint">${ic('alert')} ${esc(hint)}</p>` : ''}</form>
    ${cfg.join ? `<form class="card" id="j" style="padding:30px" hidden><h1>Tham gia nhóm</h1><p class="muted" style="margin-top:0">Quản lý sẽ duyệt trước khi bạn đăng nhập được</p>
      <p><label>Mã nhóm</label><input id="jc" value="${esc(code)}" required style="text-transform:uppercase"></p>
      <p><label>Họ tên</label><input id="jn" required></p><p><label>Số điện thoại</label><input id="jp" inputmode="tel" placeholder="0901234567"></p>
      <p><label>Tên đăng nhập (chữ không dấu, để trống thì dùng số điện thoại)</label><input id="ju" autocomplete="username"></p>
      <p><label>Mật khẩu (tối thiểu 6 ký tự)</label><input id="jw" type="password" autocomplete="new-password" minlength="6" required></p>
      <button class="primary" style="width:100%;padding:14px">Gửi yêu cầu tham gia</button>
      <p style="text-align:center;margin:14px 0 0"><a href="#" id="toLogin">Quay lại đăng nhập</a></p></form>` : ''}</div></section>`;
  $('#f').onsubmit = safe(async e => { e.preventDefault(); await post('/api/auth/login', { username: $('#u').value, password: $('#p').value }); location.hash = ''; location.reload(); });
  if (!cfg.join) return;
  const show = j => { $('#f').hidden = j; $('#j').hidden = !j; };
  if (code) show(true);
  $('#toJoin').onclick = e => { e.preventDefault(); show(true); }; $('#toLogin').onclick = e => { e.preventDefault(); show(false); };
  $('#j').onsubmit = safe(async e => {
    e.preventDefault();
    await post('/api/auth/join', { code: $('#jc').value, name: $('#jn').value, phone: $('#jp').value, username: $('#ju').value, password: $('#jw').value });
    toast('Đã gửi. Chờ quản lý duyệt rồi đăng nhập nhé.'); show(false);
  });
}

// ---------- hiển thị đánh giá nhân sự (dùng chung cho nhân viên xem của mình và quản lý xem từng nhân viên) ----------
export const scl = v => v >= 95 ? 'sc-a' : v >= 85 ? 'sc-b' : v >= 70 ? 'sc-c' : 'sc-d';
export const f2 = v => Number(v).toLocaleString('vi-VN', { maximumFractionDigits: 2 });
export const critBars = list => `<div class="hbars crit">${list.map(c => `<div class="hb" title="${esc(c.name)}"><span>${esc(c.name)}</span><div class="track"><i style="width:${c.avg}%"></i></div><b>${f2(c.avg)}</b></div>`).join('')}</div>`;
// ev: { count, avg, criteria: [{name, avg}], by_branch?: [{branch_name, avg}], list: [{id, date, branch_name, position, total, scores: [{name, score}]}] }
export function evalBody(ev) {
  if (!ev.count) return '<p class="empty">Chưa có đánh giá nào trong khoảng này.</p>';
  const multi = (ev.by_branch || []).length > 1, asc = [...ev.list].reverse();
  const line = (() => { if (asc.length < 2) return ''; const W = 320, H = 90, lo = Math.min(50, ...asc.map(e => e.total)), x = i => 8 + i * (W - 16) / (asc.length - 1), y = v => 8 + (H - 16) * (1 - (v - lo) / (100 - lo));
    return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Điểm theo ngày"><line x1="8" x2="${W - 8}" y1="${y(100)}" y2="${y(100)}" stroke="#e3d6c8" stroke-dasharray="4 4"/><polyline fill="none" stroke="#a0602a" stroke-width="2.5" stroke-linejoin="round" points="${asc.map((e, i) => x(i) + ',' + y(e.total)).join(' ')}"/>${asc.map((e, i) => `<circle cx="${x(i)}" cy="${y(e.total)}" r="3.5" fill="#e08a3c"><title>${dmy(e.date)}: ${f2(e.total)}</title></circle>`).join('')}</svg>`; })();
  return `<p><span class="big ${scl(ev.avg)}" style="padding:2px 12px;border-radius:14px">${f2(ev.avg)}</span> <span class="muted">trung bình · ${ev.count} ngày</span></p>${multi ? `<p class="muted">${ev.by_branch.map(b => esc(b.branch_name) + ': ' + f2(b.avg)).join(' · ')}</p>` : ''}${line}${critBars(ev.criteria)}
    <h2 style="margin-top:16px">Từng ngày</h2><ul class="list">${ev.list.map(e => `<li class="click" data-ed="${e.id}"><div><b>${dow(e.date)} ${dmy(e.date)}</b><div class="muted">${esc(e.position)}${multi ? ' · ' + esc(e.branch_name) : ''}</div></div><span class="ev-total ${scl(e.total)}">${f2(e.total)}</span></li><div class="ev-sub" id="ed${e.id}" hidden>${e.scores.map(s => `<div class="hb"><span title="${esc(s.name)}">${esc(s.name)}</span><div class="track"><i style="width:${s.score}%"></i></div><b>${s.score}</b></div>`).join('')}</div>`).join('')}</ul>`;
}
// bấm một ngày để mở điểm từng tiêu chí của ngày đó
export const bindEvalBody = root => $$('[data-ed]', root).forEach(li => li.onclick = () => { const p = $('#ed' + li.dataset.ed, root); p.hidden = !p.hidden; });
