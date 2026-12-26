// KIỂM KHO CN (Kẻng BBQ): nhập hàng, kiểm kho cuối ngày, tồn kho, xuất dùng, hủy hàng. Giao diện dùng chung bộ style của Kẻng.
import { $, $$, api, post, esc, vnd, num, today, addDays, dmy, dmyFull, dow, toast, safe, modal, confirmBox, ic, gi, initials, download, XLSX_T, swrGet, clearSwrCache, clearAllClientCache, setSwrUser, bindNavPrefetch } from '/core.js';

const xlsx = async (file, sheets) => { const { buildXlsx } = await import('/xlsx-lite.js'); download(new Blob([buildXlsx(sheets)], { type: XLSX_T }), file); };

const me = { user: null, chain: false, mgr: false, demo: false, branches: [] };
const ROLE = { quanly: 'Quản lý', leader: 'Leader', nhanvien: 'Nhân viên' };
const SOL = { huy: 'Hủy bỏ', doitra: 'Đổi trả nhà cung cấp', giamgia: 'Giảm giá bán nhanh', noibo: 'Dùng nội bộ' };
const WST = { cho: ['Chờ duyệt', 'warn'], duyet: ['Đã duyệt', 'ok'], tu_choi: ['Từ chối', 'bad'] };
const multi = () => me.branches.length > 1 && !me.user.branch_id;
const canWrite = () => !!me.user.branch_id;
const hm = ts => new Date(ts).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const sheet = (name, cols, rows) => ({ name, columns: cols.map(([label, type]) => ({ label, type })), header: cols.map(c => c[0]), rows });
const canFix = () => canWrite() && me.mgr; // quản lý, leader của chi nhánh
const viewOnly = () => canWrite() ? '' : `<div class="notice">${ic('alert')} Tài khoản tổng chỉ xem. Muốn thao tác, hãy đăng nhập tài khoản của chi nhánh.</div>`;
const CAT = c => c || 'Chưa phân loại';
// Chèn dòng tiêu đề phân loại mỗi khi nhóm đổi (danh sách đã được server sắp theo phân loại). wrap(tiêu đề) trả về HTML của dòng tiêu đề.
const grouped_ = (list, row, head) => { let last = null; return list.map(x => { const h = x.category !== last ? head(CAT(x.category)) : ''; last = x.category; return h + row(x); }).join(''); };
const opts = (list, sel) => list.map(p => `<option value="${p.id ?? p.product_id}" ${String(p.id ?? p.product_id) === String(sel) ? 'selected' : ''}>${p.category ? esc(p.category) + ' · ' : ''}${esc(p.name)} (${esc(p.unit)})</option>`).join('');

// ================= TỔNG QUAN =================
async function tongQuan(el, signal) {
  const mgr = me.chain;
  let lastD = null, lastLow = null;
  const paint = (d, low) => {
    if (!d || !low) return;
    const card = b => `<div class="card"><h2>${gi('store')} ${esc(b.name)}</h2>
      <ul class="list"><li><div><b>Kiểm kho hôm nay</b></div><span class="badge ${b.check === 'chot' ? 'ok' : 'warn'}">${b.check === 'chot' ? 'Đã chốt' : 'Chưa chốt'}</span></li>
      <li><div><b>Phiếu nhập hôm nay</b></div><b>${b.receipts_today}</b></li>
      <li><div><b>Phiếu hủy chờ duyệt</b></div><span class="badge ${b.waste_pending ? 'bad' : ''}">${b.waste_pending}</span></li>
      <li><div><b>Số mặt hàng trong kho</b></div><b>${b.items}</b></li>
      ${mgr ? `<li><div><b>Trị giá tồn kho</b><div class="muted">tính bằng giá nhập${b.no_price ? ` · ${b.no_price} mặt hàng chưa có giá` : ''}</div></div><b>${vnd(b.stock_value)}</b></li><li><div><b>Xuất dùng 7 ngày qua</b></div><b>${vnd(b.used_7d)}</b></li>` : ''}</ul></div>`;
    el.innerHTML = `<div class="page-head"><div><h1>Tổng quan kho</h1><div class="upd">Hôm nay ${dmyFull(d.today)}</div></div></div>${viewOnlyTong()}
      ${mgr && d.branches.length > 1 ? `<div class="kpis"><div class="tile accent"><div class="kh">${gi('cash')}<span>Tổng trị giá tồn kho</span></div><div class="big">${vnd(d.branches.reduce((s, b) => s + b.stock_value, 0))}</div><div class="muted">${d.branches.length} chi nhánh · giá nhập</div></div>
        <div class="tile"><div class="kh">${gi('table')}<span>Xuất dùng 7 ngày</span></div><div class="big">${vnd(d.branches.reduce((s, b) => s + b.used_7d, 0))}</div></div>
        <div class="tile ${d.branches.some(b => b.check !== 'chot') ? 'warn' : ''}"><div class="kh">${gi('checkc')}<span>Đã chốt kiểm kho hôm nay</span></div><div class="big">${d.branches.filter(b => b.check === 'chot').length}/${d.branches.length}</div></div></div>` : ''}
      ${lowCard(low)}
      <div class="grid2">${d.branches.map(card).join('') || '<div class="card empty">Chưa có chi nhánh nào. Hãy tạo chi nhánh ở KẺNG BBQ TỔNG.</div>'}</div>`;
  };
  await Promise.all([
    swrGet('/api/overview', { freshMs: 10_000, signal, onData: d => { lastD = d; paint(lastD, lastLow); } }),
    swrGet('/api/low', { freshMs: 10_000, signal, onData: low => { lastLow = low; paint(lastD, lastLow); } }),
  ]);
}
const lowTable = list => `<div class="table-wrap"><table><thead><tr>${new Set(list.map(x => x.branch_id)).size > 1 ? '<th>Chi nhánh</th>' : ''}<th>Mặt hàng</th><th class="num">Tồn</th><th class="num">Tồn min</th></tr></thead><tbody>${list.map(x => `<tr>${new Set(list.map(y => y.branch_id)).size > 1 ? `<td>${esc(x.branch)}</td>` : ''}<td><b>${esc(x.name)}</b></td><td class="num">${num(x.qty)} ${esc(x.unit)}</td><td class="num">${num(x.min)}</td></tr>`).join('')}</tbody></table></div>`;
const lowCard = list => list.length ? `<div class="card" style="border-color:rgba(192,86,42,.6)"><h2>${gi('alert')} Cần nhập hàng (${list.length} mặt hàng dưới tồn min)</h2>${lowTable(list)}<p style="margin:10px 0 0"><a href="#/can-nhap">Xem danh sách cần nhập, chia theo nguồn</a></p></div>` : '';
const viewOnlyTong = () => me.chain ? '<div class="notice">Tài khoản tổng chỉ xem. Dùng ô "Chi nhánh" phía trên để xem từng chi nhánh hoặc cả chuỗi.</div>' : '';

// ================= NHẬP HÀNG =================
async function nhapHang(el, signal) {
  const [from, to] = [addDays(today(), -13), today()], draw = async (sig) => {
    const [list, bills] = await Promise.all([
      api(`/api/receipts?from=${from}&to=${to}`, { signal: sig }),
      canWrite() ? api('/api/bills', { signal: sig }).catch(e => { if (e?.name === 'AbortError') throw e; return { waiting: [], pending: [], results: [], error: e.message }; }) : null,
    ]);
    el.innerHTML = `<div class="page-head"><div><h1>Nhập hàng</h1><div class="upd">Nhận phiếu giao từ Kho Tổng, quét QR hoặc nhập tay. Phiếu 14 ngày gần nhất.</div></div>
      ${canWrite() ? `<div class="row" style="flex:0 0 auto"><button id="qr">${ic('qr')} Quét QR bill</button><button class="primary" id="hand">${ic('plus')} Nhập tay</button></div>` : ''}</div>${viewOnly()}<div id="bills"></div>
      ${list.length ? list.map(r => `<div class="card"><div class="row" style="align-items:center"><div><b>${dow(r.date)} ${dmyFull(r.date)} · ${hm(r.created_at)}</b> <span class="badge ${r.source === 'qr' ? 'ok' : ''}">${r.source === 'qr' ? 'Bill ' + esc(r.code) : 'Nhập tay'}</span>${multi() ? ` <span class="badge">${esc(r.branch)}</span>` : ''}<div class="muted">Người nhập: ${esc(r.by)}${r.note ? ' · ' + esc(r.note) : ''}</div></div>
        ${me.mgr ? `<div style="text-align:right"><b>${vnd(r.items.reduce((s, i) => s + i.value, 0))}</b>${canFix() ? ` <button class="sm" data-re="${r.id}">Sửa</button> <button class="sm danger" data-rx="${r.id}">Xóa</button>` : ''}</div>` : ''}</div>
        <div class="table-wrap"><table><thead><tr><th>Mặt hàng</th><th class="num">Số lượng</th>${me.mgr ? '<th class="num">Giá nhập</th><th class="num">Thành tiền</th>' : ''}</tr></thead><tbody>${r.items.map(i => `<tr><td>${esc(i.name)}</td><td class="num">${num(i.qty)} ${esc(i.unit)}</td>${me.mgr ? `<td class="num">${vnd(i.price)}</td><td class="num">${vnd(i.value)}</td>` : ''}</tr>`).join('')}</tbody></table></div></div>`).join('') : '<div class="card empty">Chưa có phiếu nhập nào.</div>'}`;
    $$('[data-re]', el).forEach(b => b.onclick = () => receiptForm(list.find(r => r.id === Number(b.dataset.re)), () => draw()));
    $$('[data-rx]', el).forEach(b => b.onclick = safe(async () => { if (await confirmBox('Xóa phiếu nhập này? Tồn kho và xuất dùng sẽ tính lại.')) { await post(`/api/receipts/${b.dataset.rx}/delete`); toast('Đã xóa phiếu'); draw(); } }));
    $('#hand', el)?.addEventListener('click', () => handForm(() => draw())); $('#qr', el)?.addEventListener('click', () => scanBox(() => draw()));
    if (canWrite()) billsBox($('#bills', el), () => draw(), bills).catch(e => { if (e?.name !== 'AbortError') toast(e.message, true); });
  };
  await draw(signal);
}
// Phiếu giao từ Kho Tổng đang chờ nhận / chờ quản lý xác nhận lệch
const KHO_STATUS = { cho_duyet: 'chờ Kho Tổng duyệt', da_duyet: 'Kho Tổng đã duyệt, bill đã tính lại', tu_choi: 'Kho Tổng từ chối', cn_dong_y: 'chi nhánh đã đồng ý theo phiếu giao' };
async function billsBox(box, done, preloaded = null) {
  const data = preloaded ?? await api('/api/bills');
  const rows = items => `<div class="table-wrap"><table><thead><tr><th>Mặt hàng</th><th class="num">Phiếu giao</th><th class="num">Thực nhận</th></tr></thead><tbody>${items.map(i => `<tr><td>${esc(i.name)}</td><td class="num">${num(i.ordered ?? i.qty)} ${esc(i.unit)}</td><td class="num">${i.actual === undefined ? '' : i.actual !== i.ordered ? `<b>${num(i.actual)}</b>` : num(i.actual)}</td></tr>`).join('')}</tbody></table></div>`;
  box.innerHTML = (data.error ? `<div class="notice">Chưa lấy được phiếu giao: ${esc(data.error)}</div>` : '')
    + data.waiting.map(b => `<div class="card"><div class="row" style="align-items:center"><div><b>Phiếu giao ${esc(b.code)}</b> <span class="badge">chờ nhận</span><div class="muted">${dmyFull(b.date)} · ${b.items.length} mặt hàng</div></div><div style="flex:0 0 auto"><button class="primary" data-in="${esc(b.code)}">Nhận hàng</button></div></div></div>`).join('')
    + data.pending.map(p => `<div class="card"><b>Phiếu ${esc(p.code)}</b> <span class="badge bad">lệch, chờ quản lý/leader xác nhận</span><div class="muted">${esc(p.by_name || '')}${p.note ? ' · ' + esc(p.note) : ''}</div>${rows(p.items)}${me.mgr ? `<div class="row"><button data-no="${p.id}">Trả lại để đếm lại</button><button class="primary" data-ok="${p.id}">Xác nhận lệch</button></div>` : ''}</div>`).join('')
    + (data.results.length ? `<div class="card"><h2>Báo lệch đã gửi Kho Tổng</h2>${data.results.map(r => `<div style="margin-bottom:10px"><b>${esc(r.code)}</b>: ${KHO_STATUS[r.status] || esc(r.status)}${r.reason ? ' (' + esc(r.reason) + ')' : ''}${r.status === 'tu_choi' ? rows(r.items) + (me.mgr ? `<div class="row"><button data-agree="${esc(r.code)}">Đồng ý với Kho</button><button class="primary" data-again="${esc(r.code)}">Gửi lại</button></div>` : '') : ''}</div>`).join('')}</div>` : '');
  const form = (title, note, items, submit) => {
    const d = modal(`<h2>${title}</h2><p class="muted">Đếm hàng thực tế. Số nào khác phiếu giao thì sửa lại.</p><form id="f">${items.map(i => `<div class="row" data-c="${esc(i.code)}" style="align-items:center;margin-bottom:8px"><div><b>${esc(i.name)}</b><div class="muted">Phiếu giao: ${num(i.ordered ?? i.qty)} ${esc(i.unit)}</div></div><input type="number" step="any" min="0" inputmode="decimal" value="${i.actual ?? i.qty}" required></div>`).join('')}
      <p><label>Ghi chú (nếu lệch)</label><input id="n" maxlength="300" value="${esc(note)}"></p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Đồng ý</button></div></form>`);
    $('#f', d).onsubmit = safe(async e => { e.preventDefault(); const r = await submit($$('[data-c]', d).map(x => ({ code: x.dataset.c, actual: $('input', x).value })), $('#n', d).value); d.close(); toast(r.pending ? 'Đã ghi số lệch, chờ quản lý/leader xác nhận' : r.sent ? 'Đã nhập kho và gửi Kho Tổng duyệt phần lệch' : 'Đã nhập kho'); done(); });
  };
  $$('[data-in]', box).forEach(x => x.onclick = () => { const b = data.waiting.find(y => y.code === x.dataset.in); form('Nhận phiếu ' + esc(b.code), '', b.items, (items, note) => post('/api/bills/receive', { code: b.code, items, note })); });
  $$('[data-ok]', box).forEach(x => x.onclick = () => { const p = data.pending.find(y => y.id === Number(x.dataset.ok)); form('Xác nhận lệch phiếu ' + esc(p.code), p.note, p.items, items => post(`/api/bills/diffs/${p.id}/confirm`, { items })); });
  $$('[data-agree]', box).forEach(x => x.onclick = safe(async () => { if (await confirmBox('Đồng ý theo phiếu giao? Tồn kho chi nhánh sẽ được chỉnh đúng theo số trên phiếu.')) { await post('/api/bills/agree', { code: x.dataset.agree }); toast('Đã chỉnh kho theo phiếu giao'); done(); } }));
  $$('[data-again]', box).forEach(x => x.onclick = () => { const d = modal(`<h2>Gửi lại báo lệch ${esc(x.dataset.again)}</h2><form id="f"><p><label>Giải thích cho Kho Tổng</label><input id="n" maxlength="300" required></p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Gửi lại</button></div></form>`);
    $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post('/api/bills/resend', { code: x.dataset.again, note: $('#n', d).value }); d.close(); toast('Đã gửi lại cho Kho Tổng'); done(); }); });
  $$('[data-no]', box).forEach(x => x.onclick = safe(async () => { if (await confirmBox('Trả phiếu này về danh sách chờ nhận để đếm lại?')) { await post(`/api/bills/diffs/${x.dataset.no}/cancel`); done(); } }));
}
function receiptForm(r, done) {
  const d = modal(`<h2>Sửa phiếu nhập ${dmyFull(r.date)}</h2><form id="f">${r.items.map(i => `<div data-p="${i.product_id}" style="margin-bottom:10px"><b>${esc(i.name)}</b><div class="row"><div><label>Số lượng (${esc(i.unit)})</label><input class="q" type="number" step="any" min="0" value="${i.qty}" required></div><div><label>Giá nhập</label><input class="p" type="number" step="1" min="0" value="${i.price}" required></div></div></div>`).join('')}
    <p><label>Ghi chú</label><input id="n" maxlength="300" value="${esc(r.note)}"></p><p class="muted">Số lượng 0 là bỏ mặt hàng khỏi phiếu.</p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`);
  $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post(`/api/receipts/${r.id}/edit`, { note: $('#n', d).value, items: $$('[data-p]', d).map(x => ({ product_id: Number(x.dataset.p), qty: $('.q', x).value, price: $('.p', x).value })) }); d.close(); toast('Đã sửa phiếu'); done(); });
}
async function handForm(done) {
  const products = await api('/api/products'); if (!products.length) return toast('Chưa có sản phẩm nào để nhập', true);
  const d = modal(`<h2>Nhập hàng tay</h2><form id="f"><div id="ls"></div><p><button type="button" id="add">${ic('plus')} Thêm dòng</button></p>
    <p><label>Ghi chú</label><input id="n" maxlength="300" placeholder="Ví dụ: hàng chợ, nhà cung cấp…"></p>${me.mgr ? '<p class="muted">Để trống giá thì dùng giá nhập gần nhất. Điền giá để cập nhật giá nhập.</p>' : ''}
    <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Nhập kho</button></div></form>`);
  const line = () => { const r = document.createElement('div'); r.className = 'rline' + (me.mgr ? '' : ' nv');
    r.innerHTML = `<select class="s">${opts(products)}</select><input class="q" type="number" step="any" min="0" placeholder="Số lượng" inputmode="decimal" required>${me.mgr ? '<input class="p" type="number" step="1" min="0" placeholder="Giá nhập" inputmode="numeric">' : ''}<button type="button" class="icon-btn" aria-label="Xóa dòng">${ic('x')}</button>`;
    $('button', r).onclick = () => { if ($$('.rline', d).length > 1) r.remove(); }; $('#ls', d).append(r); };
  line(); $('#add', d).onclick = line;
  $('#f', d).onsubmit = safe(async e => { e.preventDefault();
    const items = $$('.rline', d).map(r => ({ product_id: Number($('.s', r).value), qty: $('.q', r).value, ...(me.mgr ? { price: $('.p', r).value } : {}) }));
    await post('/api/receipts', { items, note: $('#n', d).value }); d.close(); toast('Đã nhập kho'); done(); });
}
function scanBox(done) {
  const d = modal(`<h2>Quét QR bill nhập hàng</h2><video class="vid" id="v" playsinline muted hidden></video><p class="muted" id="msg">Đang mở camera…</p>
    <p><label>Hoặc chụp ảnh mã QR trên phiếu</label><input type="file" id="ph" accept="image/*" capture="environment"></p>
    <p><label>Hoặc dán nội dung mã QR của bill</label><textarea id="t" placeholder='{"code":"XK-…"}'></textarea></p>
    ${me.demo ? '<p><button type="button" id="demo">Lấy bill mẫu (chỉ bản demo)</button></p>' : ''}
    <div class="row"><button type="button" data-close>Đóng</button><button class="primary" id="ok">Nhập từ nội dung dán</button></div>`);
  let stream, timer, busy = false;
  const stop = () => { clearInterval(timer); stream?.getTracks().forEach(t => t.stop()); };
  d.addEventListener('close', stop);
  const send = safe(async text => { if (busy) return; busy = true; try { const r = await post('/api/receipts/scan', { text }); stop(); d.close(); toast(`Đã nhập bill ${r.code} (${r.count} mặt hàng)`); done(); } catch (e) { toast(e.message, true); setTimeout(() => (busy = false), 2500); } });
  $('#ok', d).onclick = () => send($('#t', d).value);
  $('#demo', d)?.addEventListener('click', safe(async () => { $('#t', d).value = (await api('/api/demo/bill')).text; }));
  const msg = $('#msg', d);
  $('#ph', d).onchange = safe(async e => { const f = e.target.files[0]; if (!f) return; msg.textContent = 'Đang đọc ảnh…'; const text = await (await qrReader())(await createImageBitmap(f)); e.target.value = ''; if (!text) { msg.textContent = 'Không đọc được mã QR trong ảnh. Chụp gần, đủ sáng, thấy trọn mã.'; return; } msg.textContent = 'Đã đọc được mã.'; await send(text); });
  (async () => {
    if (!navigator.mediaDevices?.getUserMedia) return (msg.textContent = 'Máy này không mở được camera. Hãy chụp ảnh mã QR hoặc dán nội dung mã.');
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } } }); const v = $('#v', d); v.srcObject = stream; v.hidden = false; await v.play(); msg.textContent = 'Đưa mã QR trên bill vào khung hình.';
      const read = await qrReader(); let reading = false; timer = setInterval(async () => { if (reading || busy) return; reading = true; try { const text = await read(v); if (text) send(text); } catch {} reading = false; }, 400);
    } catch { msg.textContent = 'Không mở được camera (chưa cho phép hoặc không có camera). Hãy chụp ảnh mã QR hoặc dán nội dung mã.'; }
  })();
}
// Trả hàm đọc QR từ video/ảnh: dùng BarcodeDetector của máy, không có thì zxing WASM (vendor/).
let qrFn;
async function qrReader() {
  if (qrFn) return qrFn;
  if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('qr_code')) { const det = new BarcodeDetector({ formats: ['qr_code'] }); return (qrFn = async src => (await det.detect(src))[0]?.rawValue); }
  await new Promise((ok, fail) => { const s = document.createElement('script'); s.src = '/vendor/zxing-wasm-reader.js'; s.onload = ok; s.onerror = () => fail(new Error('Không tải được bộ quét mã')); document.head.append(s); });
  await window.ZXingWASM.prepareZXingModule({ overrides: { locateFile: (p, prefix) => (p.endsWith('.wasm') ? '/vendor/zxing_reader.wasm' : prefix + p) }, fireImmediately: true });
  const c = document.createElement('canvas'), ctx = c.getContext('2d', { willReadFrequently: true });
  return (qrFn = async src => { const w = src.videoWidth || src.width, h = src.videoHeight || src.height; if (!w || !h) return; const k = Math.min(1, 1600 / Math.max(w, h)); c.width = Math.round(w * k); c.height = Math.round(h * k); ctx.drawImage(src, 0, 0, c.width, c.height);
    return (await window.ZXingWASM.readBarcodes(ctx.getImageData(0, 0, c.width, c.height), { formats: ['QRCode'], tryHarder: true }))[0]?.text; });
}

// ================= CẦN NHẬP HÀNG =================
async function canNhap(el, signal) {
  const list = await api('/api/low', { signal }), multiB = new Set(list.map(x => x.branch_id)).size > 1;
  const sect = (title, icon, note, items) => `<div class="card"><h2>${gi(icon)} ${title} <span class="badge ${items.length ? 'bad' : 'ok'}">${items.length} mặt hàng</span></h2><p class="muted" style="margin-top:-4px">${note}</p>
    ${items.length ? `<div class="table-wrap"><table><thead><tr>${multiB ? '<th>Chi nhánh</th>' : ''}<th>Mặt hàng</th><th class="num">Tồn</th><th class="num">Tồn min</th><th class="num">Dự kiến mua</th></tr></thead><tbody>${grouped_(items, x => `<tr>${multiB ? `<td>${esc(x.branch)}</td>` : ''}<td><b>${esc(x.name)}</b> <span class="muted">${esc(x.code)}</span></td><td class="num">${num(x.qty)} ${esc(x.unit)}</td><td class="num">${num(x.min)}</td><td class="num"><input class="q plan" type="number" step="any" min="0" inputmode="decimal" data-p="${x.product_id}" data-v="${x.plan ?? ''}" value="${x.plan ?? ''}" placeholder="Số lượng" ${canWrite() ? '' : 'disabled'} aria-label="Dự kiến mua ${esc(x.name)}"> <span class="muted">${esc(x.unit)}</span></td></tr>`, c => `<tr class="cat"><td colspan="5">${esc(c)}</td></tr>`)}</tbody></table></div>` : '<p class="empty">Không có hàng nào cần nhập.</p>'}</div>`;
  el.innerHTML = `<div class="page-head"><div><h1>Cần nhập hàng</h1><div class="upd">Hàng đang dưới tồn min, chia theo nơi lấy hàng. Điền số lượng dự kiến mua rồi bấm Lưu, không cần điền đủ mọi dòng.</div></div>${list.length ? `<div class="row" style="flex:0 0 auto"><button id="xl">Xuất Excel</button>${canWrite() ? `<button class="primary" id="sv">${ic('save')} Lưu dự kiến mua</button>` : ''}</div>` : ''}</div>${viewOnly()}
    ${sect('Nhập từ Kho Tổng', 'truck', 'Hàng của Kho Tổng: đặt hàng ở Kho Tổng, khi có bill thì quét QR để nhập kho.', list.filter(x => x.source === 'tong'))}
    ${sect('Chi nhánh tự mua', 'cart', 'Hàng chi nhánh tự thêm: tự mua ngoài rồi nhập tay vào kho.', list.filter(x => x.source === 'cn'))}`;
  $('#xl', el)?.addEventListener('click', () => xlsx(`can-nhap-hang-${today()}.xlsx`, [sheet('Can_nhap', [['Nguồn', 'text'], ['Chi nhánh', 'text'], ['Phân loại', 'text'], ['Mặt hàng', 'text'], ['Đơn vị', 'text'], ['Tồn', 'qty'], ['Tồn min', 'qty'], ['Dự kiến mua', 'qty']], list.map(x => [x.source === 'tong' ? 'Kho Tổng' : 'Chi nhánh tự mua', x.branch, CAT(x.category), x.name, x.unit, x.qty, x.min, x.plan]))]));
  $('#sv', el)?.addEventListener('click', safe(async () => { // chỉ gửi những ô đã đổi so với lần lưu trước (sửa hoặc xóa trắng đều được)
    const items = $$('.plan', el).filter(i => i.value !== i.dataset.v).map(i => ({ product_id: Number(i.dataset.p), qty: i.value })); if (!items.length) return toast('Chưa có thay đổi nào để lưu');
    const r = await post('/api/plan', { items }); $$('.plan', el).forEach(i => (i.dataset.v = i.value)); toast(`Đã lưu ${r.saved} dòng${r.cleared ? `, xóa ${r.cleared} dòng` : ''}`); }));
}

// ================= KIỂM KHO =================
let kDate = ''; // ngày đang xem (trống là hôm nay); quản lý, leader, tổng chọn được ngày cũ
const checkUrl = () => '/api/check' + (kDate ? '?date=' + kDate : '');
async function kiemKho(el, signal) {
  if (multi() && (localStorage.getItem('nv-branch') || 'all') === 'all') {
    el.innerHTML = `<div class="page-head"><div><h1>Kiểm kho cuối ngày</h1></div></div><div class="card empty">Hãy chọn một chi nhánh ở thanh <b>Chi nhánh</b> phía trên để xem phiếu kiểm kho.</div>`;
    return;
  }
  const soft = p => p.catch(e => { if (e?.name === 'AbortError') throw e; return null; });
  const [past, missed, d] = await Promise.all([
    me.mgr ? soft(api('/api/check/history', { signal })).then(r => r || []) : [],
    me.mgr ? soft(api('/api/check/missed', { signal })).then(r => r?.days || []) : [],
    api(checkUrl(), { signal }),
  ]), done = d.status === 'chot', edit = (kDate ? me.mgr : canWrite()) && !done, bu = !!d.retro, mgr = me.mgr, vals = new Map(d.lines.map(l => [l.product_id, l.actual]));
  const counted = () => [...vals.values()].filter(v => v !== null && v !== '').length;
  el.innerHTML = `<div class="page-head"><div><h1>Kiểm kho cuối ngày</h1><div class="upd">${dow(d.date)} ${dmyFull(d.date)} · ${done ? `đã chốt lúc ${hm(d.closed_at)} bởi ${esc(d.closed_by)}` : 'đếm số thực tế từng mặt hàng, hết hàng thì nhập 0. Nhiều người cùng đếm được: bấm Lưu nháp thì người khác thấy'}</div></div>
    <div class="row" style="flex:0 0 auto">${past.length || missed.length ? `<select id="kd" aria-label="Chọn ngày kiểm"><option value="">Hôm nay</option>${missed.map(x => `<option value="${x}" ${x === kDate ? 'selected' : ''}>${dow(x)} ${dmyFull(x)} · chưa chốt</option>`).join('')}${[...new Set(past.map(x => x.date))].filter(x => x !== today()).map(x => `<option value="${x}" ${x === kDate ? 'selected' : ''}>${dow(x)} ${dmyFull(x)}</option>`).join('')}</select>` : ''}${done && mgr && d.date === past[0]?.date ? `<button id="reopen">${ic('undo')} Mở lại phiếu</button>` : ''}${edit ? `<button id="save">Lưu nháp</button><button class="primary" id="close">${ic('checkc')} Chốt kiểm kho</button>` : ''}${done && mgr ? `<button id="xl">Xuất Excel</button>` : ''}</div></div>${mgr && kDate ? '' : viewOnly()}
    ${bu && edit ? `<div class="notice">${ic('alert')} Chốt bù ngày ${dmyFull(d.date)}: nhập số đếm thực tế lúc cuối ngày đó. Phiếu nhập, hủy làm sau ngày này vẫn được giữ cho các ngày sau. Chốt bù từ ngày cũ nhất trước.</div>` : ''}
    ${edit ? `<p class="muted" id="prog"></p>` : ''}
    ${d.lines.length ? '<input type="search" id="find" placeholder="Tìm sản phẩm theo tên hoặc mã…" aria-label="Tìm sản phẩm" autocomplete="off" enterkeyhint="search" style="position:sticky;z-index:20;margin:0 0 10px"><div class="card empty" id="none" hidden>Không tìm thấy sản phẩm.</div>' : ''}
    ${d.lines.length ? (done && mgr ? `<div class="card"><div class="table-wrap"><table><thead><tr><th>Mặt hàng</th><th class="num">Tồn đầu</th><th class="num">Nhập</th><th class="num">Hủy</th><th class="num">Thực tế</th><th class="num">Xuất dùng</th><th class="num">Giá trị dùng</th></tr></thead>
      <tbody>${grouped_(d.lines, l => `<tr><td><b>${esc(l.name)}</b></td><td class="num">${num(l.open)}</td><td class="num">${num(l.in)}</td><td class="num">${num(l.huy)}</td><td class="num">${num(l.actual)} ${esc(l.unit)}</td><td class="num ${l.used < 0 ? 'diff neg' : ''}"><b>${num(l.used)}</b></td><td class="num">${vnd(l.used_value)}${mgr ? ` <button class="sm" data-fix="${l.product_id}" aria-label="Sửa số đếm ${esc(l.name)}">${ic('pencil')}</button>` : ''}</td></tr>`, c => `<tr class="cat"><td colspan="7">${esc(c)}</td></tr>`)}</tbody>
      <tfoot><tr><th colspan="8">Tổng giá trị xuất dùng</th><th class="num">${vnd(d.lines.reduce((s, l) => s + l.used_value, 0))}</th></tr></tfoot></table></div></div>`
      : grouped_(d.lines, l => `<div class="cnt ${done || vals.get(l.product_id) !== null ? 'done' : ''}" data-p="${l.product_id}"><div><div class="nm">${esc(l.name)}</div><div class="sub">${esc(l.code)} · đơn vị ${esc(l.unit)}${l.min ? ` · tồn min ${num(l.min)}` : ''}${mgr && !done ? ` · sổ sách ${num(l.book)}` : ''}</div></div>
        <input type="number" step="any" min="0" inputmode="decimal" placeholder="Thực tế" value="${l.actual ?? ''}" ${edit ? '' : 'disabled'} aria-label="Số đếm ${esc(l.name)}"><div class="diff" hidden></div></div>`, c => `<h3 class="cat">${esc(c)}</h3>`)) : '<div class="card empty">Kho chưa có hàng nào. Hãy nhập hàng trước.</div>'}`;
  $('#kd', el)?.addEventListener('change', e => { kDate = e.target.value; kiemKho(el); });
  $$('[data-fix]', el).forEach(b => b.onclick = () => { const l = d.lines.find(x => x.product_id === Number(b.dataset.fix));
    const dl = modal(`<h2>Sửa số đếm ${dmyFull(d.date)}</h2><form id="f"><p><label>${esc(l.name)} (${esc(l.unit)})</label><input id="a" type="number" step="any" min="0" value="${l.actual}" required></p><p class="muted">Xuất dùng ngày này và lần kiểm kế tiếp sẽ tự tính lại.</p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    $('#f', dl).onsubmit = safe(async e => { e.preventDefault(); await post('/api/check/edit', { date: d.date, product_id: l.product_id, actual: $('#a', dl).value }); dl.close(); toast('Đã sửa số đếm'); kiemKho(el); }); });
  const find = $('#find', el);
  if (find) { // chỉ ẩn/hiện dòng: số đã nhập và nút Lưu/Chốt không đổi
    const rows = $$(done && mgr ? 'tbody tr:not(.cat)' : '.cnt', el), bare = s => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd');
    find.style.top = ($(".topbar")?.offsetHeight || 0) + 6 + "px";
    find.oninput = () => { const q = bare(find.value.trim());
      rows.forEach((r, i) => { r.hidden = !bare(`${d.lines[i].name} ${d.lines[i].code}`).includes(q); });
      $$('.cat', el).forEach(h => { let n = h.nextElementSibling; while (n && !n.matches('.cat') && n.hidden) n = n.nextElementSibling; h.hidden = !n || n.matches('.cat'); });
      $('#none', el).hidden = rows.some(r => !r.hidden); };
  }
  if (done && mgr) $('#xl', el).onclick = () => xlsx(`kiem-kho-${d.date}.xlsx`, [sheet('Kiem_kho', [['Mặt hàng', 'text'], ['Đơn vị', 'text'], ['Tồn đầu', 'qty'], ['Nhập', 'qty'], ['Hủy', 'qty'], ['Thực tế', 'qty'], ['Xuất dùng', 'qty'], ['Giá nhập', 'money'], ['Giá trị dùng', 'money']], d.lines.map(l => [l.name, l.unit, l.open, l.in, l.huy, l.actual, l.used, l.price, l.used_value]))]);
  $('#reopen', el)?.addEventListener('click', safe(async () => { if (await confirmBox('Mở lại phiếu kiểm kho vừa chốt?')) { await post('/api/check/reopen'); toast('Đã mở lại phiếu'); kiemKho(el); } }));
  if (!edit) return;
  const refresh = () => { $('#prog', el).textContent = `Đã đếm ${counted()}/${d.lines.length} mặt hàng`; };
  // Nháp dùng chung cả chi nhánh: chỉ gửi ô mình đã đổi (không xóa số người khác đếm), rồi kéo số mới nhất về các ô mình chưa sửa.
  const saved = new Map(vals), dirty = pid => vals.get(pid) !== saved.get(pid), mark = $('#prog', el);
  let gen = 0;
  const sync = async () => {
    const g = gen, n = await api(checkUrl()); if (g !== gen || !mark.isConnected) return;
    if (n.status === 'chot') { toast('Phiếu kiểm này đã được chốt'); return kiemKho(el); }
    for (const l of n.lines) { const row = $(`.cnt[data-p="${l.product_id}"]`, el), inp = row && $('input', row); if (!inp || inp === document.activeElement) continue;
      const mine = dirty(l.product_id); saved.set(l.product_id, l.actual);
      if (!mine && vals.get(l.product_id) !== l.actual) { inp.value = l.actual ?? ''; inp.oninput(); } }
  };
  const save = async () => {
    const lines = [...vals.keys()].filter(dirty).map(pid => ({ product_id: pid, actual: vals.get(pid) }));
    if (lines.length) { await post('/api/check/save', { date: kDate || undefined, lines }); gen++; for (const l of lines) saved.set(l.product_id, l.actual); }
    await sync();
  };
  const timer = setInterval(() => { if (!mark.isConnected) return clearInterval(timer); if (!document.hidden) sync().catch(() => {}); }, 10000);
  $$('.cnt', el).forEach(row => { const pid = Number(row.dataset.p), l = d.lines.find(x => x.product_id === pid), inp = $('input', row), df = $('.diff', row);
    inp.oninput = () => { const v = inp.value === '' ? null : Number(inp.value); vals.set(pid, v); row.classList.toggle('done', v !== null);
      const lowMsg = l.min && v !== null && v < l.min ? `<b>Dưới tồn min (${num(l.min)})</b>` : '';
      if (mgr && v !== null) { const x = Math.round((l.book - v) * 1000) / 1000; df.hidden = false; df.className = 'diff ' + (x < 0 ? 'neg' : ''); df.textContent = x >= 0 ? `Xuất dùng ${num(x)} ${l.unit}` : `Thừa ${num(-x)} ${l.unit} so với sổ sách`; if (lowMsg) df.innerHTML += ' · ' + lowMsg; } else if (lowMsg) { df.hidden = false; df.className = 'diff neg'; df.innerHTML = lowMsg; } else df.hidden = true; refresh(); }; if (inp.value) inp.oninput(); });
  refresh();
  $('#save', el).onclick = safe(async () => { await save(); toast('Đã lưu nháp'); });
  $('#close', el).onclick = safe(async () => { await save(); if (!(await confirmBox(kDate ? `Chốt bù kiểm kho ngày ${dmyFull(kDate)}?` : 'Chốt kiểm kho hôm nay? Sau khi chốt nhân viên không sửa được nữa.'))) return; const r = await post('/api/check/close', { date: kDate || undefined }); toast('Đã chốt kiểm kho'); if (r.low?.length) { const dl = modal(`<h2>${gi('alert')} Cần nhập hàng</h2><p class="muted">${r.low.length} mặt hàng đang dưới tồn min:</p>${lowTable(r.low)}<div class="row" style="margin-top:14px"><button type="button" data-close>Đã biết</button><a class="primary" href="#/can-nhap" data-close style="text-align:center;padding:12px;border-radius:14px;color:#fff">Xem danh sách cần nhập</a></div>`); dl.querySelector('a').onclick = () => dl.close(); } kiemKho(el); });
}

// ================= TỒN KHO =================
async function tonKho(el, signal) {
  const d = await api('/api/stock', { signal }), mgr = me.mgr, grouped = multi();
  el.innerHTML = `<div class="page-head"><div><h1>Tồn kho</h1><div class="upd">${mgr ? 'Trị giá tính bằng giá nhập (giá bán của Kho Tổng trên bill hoặc nhập tay)' : 'Số lượng tồn theo sổ sách'}</div></div>${mgr ? '<div class="row" style="flex:0 0 auto"><a href="#/ton-dau" class="badge accent" style="align-self:center;padding:10px 14px">Nhập tồn đầu kỳ</a><a href="#/kiem-ton" class="badge accent" style="align-self:center;padding:10px 14px">Kiểm tra tồn</a><a href="#/lich-su" style="align-self:center">Lịch sử sửa</a><button id="xl">Xuất Excel</button></div>' : ''}</div>
    ${mgr ? `<div class="kpis"><div class="tile accent"><div class="kh">${gi('cash')}<span>Tổng trị giá tồn kho</span></div><div class="big">${vnd(d.total_value)}</div><div class="muted">${d.rows.length} dòng hàng</div></div></div>
      ${d.by_branch.length > 1 ? `<div class="card"><h2>${gi('store')} Theo chi nhánh</h2><div class="table-wrap"><table><thead><tr><th>Chi nhánh</th><th class="num">Số mặt hàng</th><th class="num">Trị giá tồn</th></tr></thead><tbody>${d.by_branch.map(b => `<tr><td><b>${esc(b.name)}</b></td><td class="num">${b.items}</td><td class="num">${vnd(b.value)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}` : ''}
    <div class="card"><div class="table-wrap"><table><thead><tr>${grouped ? '<th>Chi nhánh</th>' : ''}<th>Mặt hàng</th><th class="num">Tồn</th><th class="num">Tồn min</th>${mgr ? '<th class="num">Giá nhập</th><th class="num">Trị giá</th>' : ''}</tr></thead>
      <tbody>${grouped_(d.rows, r => `<tr>${grouped ? `<td>${esc(me.branches.find(b => b.id === r.branch_id)?.name || '')}</td>` : ''}<td><b>${esc(r.name)}</b> <span class="muted">${esc(r.code)}</span></td><td class="num">${num(r.qty)} ${esc(r.unit)}${r.low ? ' <span class="badge bad">Cần nhập</span>' : ''}</td><td class="num">${r.min ? num(r.min) : '—'}</td>
        ${mgr ? `<td class="num">${r.no_price ? '<span class="badge bad">Chưa có giá</span>' : vnd(r.price)} ${canWrite() ? `<button class="sm" data-pr="${r.product_id}" data-v="${r.price}" aria-label="Sửa giá">${ic('pencil')}</button>` : ''}</td><td class="num">${vnd(r.value)}</td>` : ''}</tr>`, c => `<tr class="cat"><td colspan="8">${esc(c)}</td></tr>`) || '<tr><td colspan="5" class="empty">Kho chưa có hàng.</td></tr>'}</tbody></table></div></div>`;
  $('#xl', el)?.addEventListener('click', () => xlsx(`ton-kho-${today()}.xlsx`, [sheet('Ton_kho', [['Chi nhánh', 'text'], ['Phân loại', 'text'], ['Mã', 'text'], ['Mặt hàng', 'text'], ['Đơn vị', 'text'], ['Tồn', 'qty'], ['Giá nhập', 'money'], ['Trị giá', 'money']],
    d.rows.map(r => [me.branches.find(b => b.id === r.branch_id)?.name || '', CAT(r.category), r.code, r.name, r.unit, r.qty, r.price, r.value]))]));
  $$('[data-pr]', el).forEach(b => b.onclick = () => { const dlg = modal(`<h2>Giá nhập hiện tại</h2><form id="f"><p><label>Giá nhập (đồng)</label><input id="p" type="number" min="0" step="1" value="${b.dataset.v}" required></p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    $('#f', dlg).onsubmit = safe(async e => { e.preventDefault(); await post('/api/stock/price', { product_id: Number(b.dataset.pr), price: $('#p', dlg).value }); dlg.close(); toast('Đã lưu giá'); tonKho(el); }); });
}

// ================= TỒN ĐẦU KỲ =================
const loadXlsx = () => window.XLSX ? Promise.resolve() : new Promise((ok, fail) => { const s = document.createElement('script'); s.src = '/vendor/xlsx.mini.min.js'; s.onload = ok; s.onerror = () => { s.remove(); fail(new Error('Không tải được bộ đọc Excel')); }; document.head.append(s); });
async function tonDau(el, signal) {
  if (multi() && (localStorage.getItem('nv-branch') || 'all') === 'all') {
    el.innerHTML = `<div class="page-head"><div><h1>Tồn đầu kỳ</h1></div></div><div class="card empty">Hãy chọn một chi nhánh ở thanh <b>Chi nhánh</b> phía trên để xem tồn đầu kỳ.</div>`;
    return;
  }
  const d = await api('/api/opening', { signal }), edit = canWrite();
  const inp = (r, k, v, ph, label) => `<input class="q plan" type="number" min="0" step="${k === 'p' ? 1 : 'any'}" inputmode="decimal" data-k="${k}" data-v="${v}" value="${v}" placeholder="${ph}" ${edit ? '' : 'disabled'} aria-label="${label} ${esc(r.name)}">`;
  el.innerHTML = `<div class="page-head"><div><h1>Tồn đầu kỳ</h1><div class="upd">Số hàng đang có khi chi nhánh bắt đầu dùng web. Điền dòng nào lưu dòng đó, giá vốn để trống thì lấy giá Kho Tổng.</div></div>
      <div class="row wrap" style="flex:0 0 auto"><a href="#/ton-kho" style="align-self:center">← Tồn kho</a><button id="xl">Xuất Excel</button>${edit ? `<button id="im">Nhập Excel</button><input type="file" id="file" accept=".xlsx,.xls,.csv" hidden><button class="primary" id="sv">${ic('save')} Lưu tồn đầu kỳ</button>` : ''}</div></div>${viewOnly()}
    ${d.closed && edit ? `<div class="notice">${ic('alert')} Chi nhánh đã chốt kiểm kho: sửa ở đây sẽ tính lại xuất dùng của lần chốt đầu tiên, tồn hiện tại không đổi.</div>` : ''}
    <div class="card"><div class="table-wrap"><table class="opening"><thead><tr><th>Mặt hàng</th><th class="num">Số lượng</th><th class="num">Giá vốn</th></tr></thead><tbody>${grouped_(d.rows, r => `<tr data-p="${r.product_id}" data-code="${esc(r.code)}"><td><b>${esc(r.name)}</b> <span class="muted">${esc(r.code)} · ${esc(r.unit)}</span>${r.by_name ? `<div class="muted">${esc(r.by_name)} nhập ${dmyFull(new Date(r.updated_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }))} ${hm(r.updated_at)}</div>` : ''}</td>
      <td class="num" data-l="Số lượng">${inp(r, 'q', r.qty ?? '', 'Số lượng', 'Số lượng')}</td><td class="num" data-l="Giá vốn">${inp(r, 'p', r.price || '', r.default_price || 'Chưa có giá', 'Giá vốn')}</td></tr>`, c => `<tr class="cat"><td colspan="3">${esc(c)}</td></tr>`) || '<tr><td colspan="3" class="empty">Chưa có sản phẩm.</td></tr>'}</tbody></table></div></div>`;
  const box = (tr, k) => $(`[data-k="${k}"]`, tr), trs = () => $$('tr[data-p]', el);
  $('#xl', el).onclick = () => xlsx(`ton-dau-ky-${today()}.xlsx`, [sheet('Ton_dau', [['Mã', 'text'], ['Phân loại', 'text'], ['Mặt hàng', 'text'], ['Đơn vị', 'text'], ['Số lượng', 'qty'], ['Giá vốn', 'money']],
    d.rows.map((r, i) => { const tr = trs()[i], n = box(tr, 'q').value, p = box(tr, 'p').value; return [r.code, CAT(r.category), r.name, r.unit, n === '' ? '' : Number(n), p === '' ? '' : Number(p)]; }))]);
  if (!edit) return;
  $('#im', el).onclick = () => $('#file', el).click();
  $('#file', el).onchange = safe(async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    await loadXlsx(); const { parseOpening } = await import('/ton-dau-excel.js'); const wb = XLSX.read(await f.arrayBuffer()), r = parseOpening(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' }));
    const byCode = new Map(trs().map(tr => [tr.dataset.code.toUpperCase(), tr])), errors = [...r.errors]; let n = 0;
    for (const it of r.items) { const tr = byCode.get(it.code); if (!tr) { errors.push(`Mã ${it.code} không có trong danh sách sản phẩm`); continue; } box(tr, 'q').value = it.qty; if (it.price !== '') box(tr, 'p').value = it.price; n++; }
    toast(`Đã điền ${n} dòng từ file. Kiểm tra rồi bấm Lưu.`);
    if (errors.length) modal(`<h2>Dòng chưa điền được</h2><ul>${errors.slice(0, 30).map(x => `<li>${esc(x)}</li>`).join('')}</ul>${errors.length > 30 ? `<p class="muted">và ${errors.length - 30} dòng khác</p>` : ''}<div class="row"><button type="button" data-close>Đã biết</button></div>`, 'dlg-sm');
  });
  $('#sv', el).onclick = safe(async () => {
    const changed = trs().filter(tr => ['q', 'p'].some(k => box(tr, k).value !== box(tr, k).dataset.v)); if (!changed.length) return toast('Chưa có thay đổi nào để lưu');
    const r = await post('/api/opening', { items: changed.map(tr => ({ product_id: Number(tr.dataset.p), qty: box(tr, 'q').value, price: box(tr, 'p').value })) });
    toast(`Đã lưu ${r.saved} dòng${r.cleared ? `, bỏ ${r.cleared} dòng` : ''}`); await tonDau(el);
  });
}

// ================= KIỂM TRA TỒN THỰC TẾ (quản lý, leader, tổng) =================
let aFrom = '', aTo = '';
async function kiemTon(el, signal) {
  const head = sub => `<div class="page-head"><div><h1>Kiểm tra tồn thực tế</h1><div class="upd">${sub}</div></div><a href="#/ton-kho">← Tồn kho</a></div>`;
  const one = !multi() || (localStorage.getItem('nv-branch') || 'all') !== 'all', t = today(), from = aFrom || addDays(t, -29), to = aTo || t;
  let block = '';
  const [d, list] = await Promise.all([
    one ? api('/api/adjust', { signal }).catch(e => { if (e?.name === 'AbortError') throw e; block = e.message; return null; }) : null,
    api(`/api/adjust/history?from=${from}&to=${to}`, { signal }),
  ]);
  const diffText = x => x > 0 ? `Dư ${num(x)}` : x < 0 ? `Thiếu ${num(-x)}` : 'Khớp', diffCls = x => x < 0 ? 'bad' : x > 0 ? 'ok' : '';
  el.innerHTML = head('Đếm lúc nào cũng được. Món để trống giữ nguyên. Lưu xong tồn kho đổi ngay.') + (d
    ? `<div class="notice">${ic('alert')} Chênh lệch = Thực tế − Sổ sách. Sổ sách chưa trừ hàng đã dùng từ lần chốt gần nhất, nên đếm giữa ca thì phần đã bán sẽ hiện là thiếu. Nên đếm trước giờ bán hoặc sau khi chốt.</div>
      <input type="search" id="find" placeholder="Tìm sản phẩm theo tên hoặc mã…" aria-label="Tìm sản phẩm" autocomplete="off" style="margin:0 0 10px">
      <div class="card"><div class="table-wrap"><table class="opening"><thead><tr><th>Mặt hàng</th><th class="num">NV đếm</th><th class="num">Sổ sách</th><th class="num">Thực tế</th><th class="num">Chênh lệch</th></tr></thead><tbody>${grouped_(d.rows, r => `<tr data-p="${r.product_id}"><td><b>${esc(r.name)}</b> <span class="muted">${esc(r.code)} · ${esc(r.unit)}</span></td>
        <td class="num" data-l="NV đếm">${r.staff === null ? '—' : `${num(r.staff)}<div class="muted">${dmy(r.staff_date)} ${esc(r.staff_by)}</div>`}</td><td class="num" data-l="Sổ sách">${num(r.book)}</td>
        <td class="num" data-l="Thực tế"><input class="plan" type="number" step="any" min="0" inputmode="decimal" aria-label="Thực tế ${esc(r.name)}"></td><td class="num" data-l="Chênh lệch"><span class="df">—</span></td></tr>`, c => `<tr class="cat"><td colspan="5">${esc(c)}</td></tr>`) || '<tr><td colspan="5" class="empty">Kho chưa có hàng.</td></tr>'}</tbody></table></div>
        <div class="row" style="margin-top:14px;justify-content:space-between;align-items:center"><span class="muted" id="sum"></span><button class="primary" id="sv" style="flex:0 0 auto">${ic('save')} Lưu và cập nhật tồn</button></div></div>`
    : `<div class="card empty">${one ? esc(block) : 'Hãy chọn một chi nhánh ở thanh <b>Chi nhánh</b> phía trên để kiểm tồn.'}</div>`)
    + `<div class="card"><h2>${gi('table')} Lịch sử chênh lệch</h2><div class="toolbar"><input type="date" id="f1" value="${from}" max="${t}" aria-label="Từ ngày"><input type="date" id="f2" value="${to}" max="${t}" aria-label="Đến ngày">${list.length ? '<button id="xl">Xuất Excel</button>' : ''}</div>
      <div class="table-wrap"><table><thead><tr><th>Lúc kiểm</th><th>Mặt hàng</th><th class="num">NV đếm</th><th class="num">Sổ sách</th><th class="num">Thực tế</th><th class="num">Chênh lệch</th><th class="num">Giá trị</th></tr></thead><tbody>${list.map(x => `<tr><td>${dmy(x.date)} ${hm(x.at)}<div class="muted">${esc(x.by)}${multi() ? ' · ' + esc(x.branch) : ''}</div></td><td><b>${esc(x.name)}</b></td><td class="num">${x.staff === null ? '—' : num(x.staff)}</td><td class="num">${num(x.book)}</td><td class="num">${num(x.actual)} ${esc(x.unit)}</td><td class="num"><span class="badge ${diffCls(x.diff)}">${diffText(x.diff)}</span></td><td class="num">${vnd(x.value)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Chưa có lần kiểm nào trong kỳ.</td></tr>'}</tbody></table></div></div>`;
  $('#f1', el).onchange = e => { aFrom = e.target.value; kiemTon(el); }; $('#f2', el).onchange = e => { aTo = e.target.value; kiemTon(el); };
  $('#xl', el)?.addEventListener('click', () => xlsx(`chenh-lech-ton-${from}_${to}.xlsx`, [sheet('Chenh_lech', [['Ngày', 'date'], ['Giờ', 'text'], ['Chi nhánh', 'text'], ['Người kiểm', 'text'], ['Mã', 'text'], ['Mặt hàng', 'text'], ['Đơn vị', 'text'], ['NV đếm', 'qty'], ['Sổ sách', 'qty'], ['Thực tế', 'qty'], ['Chênh lệch', 'qty'], ['Giá trị', 'money']],
    list.map(x => [x.date, hm(x.at), x.branch, x.by, x.code, x.name, x.unit, x.staff ?? '', x.book, x.actual, x.diff, x.value]))]));
  if (!d) return;
  const trs = $$('tr[data-p]', el), rowOf = tr => d.rows.find(r => r.product_id === Number(tr.dataset.p)), filled = () => trs.filter(tr => $('input', tr).value !== '');
  const sum = () => { const f = filled(), v = f.reduce((s, tr) => s + (Number($('input', tr).value) - rowOf(tr).book) * rowOf(tr).price, 0); $('#sum', el).textContent = f.length ? `${f.length} món đã nhập · chênh lệch ${vnd(Math.round(v))}` : 'Chưa nhập món nào'; };
  trs.forEach(tr => { const r = rowOf(tr), inp = $('input', tr), df = $('.df', tr); inp.oninput = () => { const x = inp.value === '' ? null : Math.round((Number(inp.value) - r.book) * 1000) / 1000; df.textContent = x === null ? '—' : diffText(x); df.className = 'df' + (x === null ? '' : ' badge ' + diffCls(x)); sum(); }; });
  sum();
  const bare = s => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd');
  $('#find', el).oninput = e => { const q = bare(e.target.value.trim()); trs.forEach(tr => { const r = rowOf(tr); tr.hidden = !bare(`${r.name} ${r.code}`).includes(q); }); $$('tr.cat', el).forEach(h => { let n = h.nextElementSibling; while (n && !n.matches('.cat') && n.hidden) n = n.nextElementSibling; h.hidden = !n || n.matches('.cat'); }); };
  $('#sv', el).onclick = safe(async () => {
    const items = filled().map(tr => { const r = rowOf(tr); return { product_id: r.product_id, actual: $('input', tr).value, staff: r.staff, staff_note: r.staff === null ? '' : `${r.staff_date} ${r.staff_by}` }; });
    if (!items.length) return toast('Chưa nhập số thực tế nào');
    if (!(await confirmBox(`Cập nhật tồn kho ${items.length} món theo số thực tế?`))) return;
    const r = await post('/api/adjust', { items }); toast(`Đã cập nhật ${r.saved} món, ${r.diff} món lệch`); await kiemTon(el);
  });
}

async function lichSu(el, signal) {
  const list = await api('/api/audit', { signal });
  el.innerHTML = `<div class="page-head"><div><h1>Lịch sử sửa</h1><div class="upd">200 lần sửa gần nhất của quản lý và leader</div></div><a href="#/ton-kho">← Tồn kho</a></div>
    ${list.length ? list.map(x => `<div class="card"><b>${esc(x.what)}</b><div class="muted">${new Date(x.at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} · ${esc(x.by)}${multi() ? ' · ' + esc(x.branch) : ''}</div><p style="margin:8px 0 0">Trước: ${esc(x.before || '(trống)')}<br>Sau: ${esc(x.after || '(đã xóa)')}</p></div>`).join('') : '<div class="card empty">Chưa có lần sửa nào.</div>'}`;
}

// ================= XUẤT DÙNG =================
let uRange = '7', uFrom = '', uTo = '';
async function xuatDung(el, signal) {
  const t = today(), [from, to] = uRange === 'thang' ? [t.slice(0, 7) + '-01', t] : uRange === 'homqua' ? [addDays(t, -1), addDays(t, -1)] : uRange === 'tuy' ? [uFrom || addDays(t, -6), uTo || t] : [addDays(t, -(Number(uRange) - 1)), t];
  const d = await api(`/api/report/usage?from=${from}&to=${to}`, { signal }), grouped = multi(), byProd = new Map();
  for (const r of d.rows) { const o = byProd.get(r.product_id) || { name: r.name, unit: r.unit, used: 0, value: 0 }; o.used += r.used; o.value += r.value; byProd.set(r.product_id, o); }
  const days = [...new Set(d.days.map(x => x.date))].map(date => ({ date, value: d.days.filter(x => x.date === date).reduce((s, x) => s + x.value, 0) }));
  const wasteV = d.waste.reduce((s, w) => s + w.value, 0), max = Math.max(1, ...days.map(x => x.value));
  el.innerHTML = `<div class="page-head"><div><h1>Báo cáo xuất dùng</h1><div class="upd">Chỉ quản lý và leader xem được · ${dmyFull(d.from)} – ${dmyFull(d.to)}</div></div><button id="xl">Xuất Excel</button></div>
    <div class="toolbar"><select id="rg">${[['1', 'Hôm nay'], ['homqua', 'Hôm qua'], ['7', '7 ngày qua'], ['30', '30 ngày qua'], ['thang', 'Tháng này'], ['tuy', 'Chọn ngày…']].map(([k, l]) => `<option value="${k}" ${uRange === k ? 'selected' : ''}>${l}</option>`).join('')}</select>${uRange === 'tuy' ? `<input type="date" id="f1" value="${d.from}" max="${t}"><input type="date" id="f2" value="${d.to}" max="${t}">` : ''}<span class="muted">Bấm vào một ngày ở cột "Theo ngày" để xem riêng ngày đó.</span></div>
    <div class="kpis"><div class="tile accent"><div class="kh">${gi('cash')}<span>Giá trị xuất dùng</span></div><div class="big">${vnd(d.total)}</div><div class="muted">${days.length} ngày đã chốt kiểm kho</div></div>
      <div class="tile ${wasteV ? 'warn' : ''}"><div class="kh">${gi('alert')}<span>Hàng hủy đã duyệt</span></div><div class="big">${vnd(wasteV)}</div><div class="muted">${d.waste.reduce((s, w) => s + w.n, 0)} phiếu</div></div></div>
    <div class="grid2"><div class="card"><h2>${gi('table')} Theo mặt hàng</h2><div class="table-wrap"><table><thead><tr><th>Mặt hàng</th><th class="num">Xuất dùng</th><th class="num">Giá trị</th></tr></thead>
      <tbody>${[...byProd.values()].sort((a, b) => b.value - a.value).map(p => `<tr><td><b>${esc(p.name)}</b></td><td class="num">${num(p.used)} ${esc(p.unit)}</td><td class="num">${vnd(p.value)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">Chưa có ngày nào chốt kiểm kho trong kỳ.</td></tr>'}</tbody></table></div></div>
      <div class="card"><h2>${gi('calendar')} Theo ngày</h2>${days.map(x => `<div style="margin-bottom:10px;cursor:pointer" data-day="${x.date}" title="Xem riêng ngày này"><div class="row" style="justify-content:space-between"><span>${dow(x.date)} ${dmy(x.date)}</span><b>${vnd(x.value)}</b></div><div class="bar"><i style="width:${x.value / max * 100}%"></i></div></div>`).join('') || '<p class="empty">Chưa có dữ liệu.</p>'}</div></div>`;
  $('#rg', el).onchange = e => { uRange = e.target.value; if (uRange === 'tuy') { uFrom = d.from; uTo = d.to; } xuatDung(el); };
  $('#f1', el)?.addEventListener('change', e => { uFrom = e.target.value; if (uTo < uFrom) uTo = uFrom; xuatDung(el); }); $('#f2', el)?.addEventListener('change', e => { uTo = e.target.value; if (uFrom > uTo) uFrom = uTo; xuatDung(el); });
  $$('[data-day]', el).forEach(r => r.onclick = () => { uRange = 'tuy'; uFrom = uTo = r.dataset.day; xuatDung(el); });
  $('#xl', el).onclick = () => xlsx(`xuat-dung-${d.from}_${d.to}.xlsx`, [sheet('Xuat_dung', [['Chi nhánh', 'text'], ['Mã', 'text'], ['Mặt hàng', 'text'], ['Đơn vị', 'text'], ['Nhập', 'qty'], ['Hủy đã duyệt', 'qty'], ['Xuất dùng', 'qty'], ['Giá trị dùng', 'money']], d.rows.map(r => [r.branch, r.code, r.name, r.unit, r.nhap, r.huy, r.used, r.value])),
    sheet('Theo_ngay', [['Ngày', 'date'], ['Chi nhánh', 'text'], ['Giá trị xuất dùng', 'money']], d.days.map(x => [x.date, me.branches.find(b => b.id === x.branch_id)?.name || '', x.value]))]);
}

// ================= HỦY HÀNG =================
async function huyHang(el, signal) {
  const list = await api('/api/waste', { signal });
  el.innerHTML = `<div class="page-head"><div><h1>Báo hủy hàng</h1><div class="upd">Nhân viên báo hủy kèm lý do, quản lý và leader duyệt rồi chọn phương án xử lý</div></div>${canWrite() ? `<button class="primary" id="add">${ic('plus')} Báo hủy hàng</button>` : ''}</div>${viewOnly()}
    ${list.length ? list.map(w => `<div class="card"><div class="row" style="align-items:center"><div><b>${esc(w.product)}</b> · ${num(w.qty)} ${esc(w.unit)} <span class="badge ${WST[w.status][1]}">${WST[w.status][0]}</span>${multi() ? ` <span class="badge">${esc(w.branch)}</span>` : ''}
      <div class="muted">${dmyFull(w.created_at.slice(0, 10))} ${hm(w.created_at)} · ${esc(w.by)}${me.mgr ? ` · giá trị ${vnd(w.value)}` : ''}</div></div>${canFix() ? `<div style="flex:0 0 auto">${w.status === 'cho' ? `<button class="primary" data-d="${w.id}">Xử lý</button> ` : ''}<button class="sm" data-we="${w.id}">Sửa</button> <button class="sm danger" data-wx="${w.id}">Xóa</button></div>` : ''}</div>
      <p style="margin:10px 0 0"><b>Lý do:</b> ${esc(w.reason)}</p>${w.status !== 'cho' ? `<p style="margin:6px 0 0"><b>${w.status === 'duyet' ? 'Phương án: ' + esc(w.solution_label) : 'Từ chối'}</b>${w.response ? ' · ' + esc(w.response) : ''} <span class="muted">(${esc(w.decided_by)}, ${hm(w.decided_at)})</span></p>` : ''}</div>`).join('') : '<div class="card empty">Chưa có phiếu báo hủy nào.</div>'}`;
  $('#add', el)?.addEventListener('click', async () => { const st = (await api('/api/stock')).rows; if (!st.length) return toast('Kho chưa có hàng', true);
    const d = modal(`<h2>Báo hủy hàng</h2><form id="f"><p><label>Mặt hàng</label><select id="p">${opts(st)}</select></p><p><label>Số lượng hủy</label><input id="q" type="number" step="any" min="0" inputmode="decimal" required></p>
      <p><label>Lý do hủy</label><textarea id="r" maxlength="500" required placeholder="Ví dụ: hàng ôi, rơi vỡ, quá hạn…"></textarea></p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Gửi báo hủy</button></div></form>`);
    $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post('/api/waste', { product_id: Number($('#p', d).value), qty: $('#q', d).value, reason: $('#r', d).value }); d.close(); toast('Đã gửi, chờ quản lý duyệt'); huyHang(el); }); });
  $$('[data-wx]', el).forEach(b => b.onclick = safe(async () => { if (await confirmBox('Xóa phiếu hủy này? Nếu phiếu đã duyệt, hàng được cộng lại vào tồn.')) { await post(`/api/waste/${b.dataset.wx}/delete`); toast('Đã xóa phiếu'); huyHang(el); } }));
  $$('[data-we]', el).forEach(b => b.onclick = () => { const w = list.find(x => x.id === Number(b.dataset.we));
    const d = modal(`<h2>Sửa phiếu hủy</h2><form id="f"><p><label>${esc(w.product)} (${esc(w.unit)})</label><input id="q" type="number" step="any" min="0" value="${w.qty}" required></p><p><label>Lý do hủy</label><textarea id="r" maxlength="500" required>${esc(w.reason)}</textarea></p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post(`/api/waste/${w.id}/edit`, { qty: $('#q', d).value, reason: $('#r', d).value }); d.close(); toast('Đã sửa phiếu'); huyHang(el); }); });
  $$('[data-d]', el).forEach(b => b.onclick = () => { const w = list.find(x => x.id === Number(b.dataset.d));
    const d = modal(`<h2>Xử lý phiếu hủy</h2><p><b>${esc(w.product)}</b> · ${num(w.qty)} ${esc(w.unit)}<br><span class="muted">${esc(w.reason)}</span></p><form id="f"><p><label>Quyết định</label><select id="k"><option value="duyet">Duyệt (trừ tồn kho)</option><option value="tu_choi">Từ chối</option></select></p>
      <p id="sp"><label>Phương án xử lý</label><select id="s">${Object.entries(SOL).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></p><p><label id="rl">Ghi chú</label><textarea id="r" maxlength="500"></textarea></p>
      <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    $('#k', d).onchange = e => { $('#sp', d).hidden = e.target.value !== 'duyet'; $('#rl', d).textContent = e.target.value === 'duyet' ? 'Ghi chú' : 'Lý do từ chối (bắt buộc)'; };
    $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post(`/api/waste/${w.id}/decide`, { decision: $('#k', d).value, solution: $('#s', d).value, response: $('#r', d).value }); d.close(); toast('Đã xử lý'); huyHang(el); }); });
}

// ================= SẢN PHẨM =================
async function sanPham(el, signal) {
  const [list, cats] = await Promise.all([api('/api/products', { signal }), api('/api/categories', { signal })]), edit = canWrite() && me.mgr, hasMin = list.some(p => p.min !== undefined); // tồn min chỉ hiện khi xem một chi nhánh
  el.innerHTML = `<div class="page-head"><div><h1>Sản phẩm</h1><div class="upd">Hàng đồng bộ từ Kho Tổng (chỉ đọc) và hàng chi nhánh tự thêm</div></div>${edit ? `<div class="row" style="flex:0 0 auto"><button id="addc">${ic('plus')} Thêm phân loại</button><button class="primary" id="add">${ic('plus')} Thêm hàng chi nhánh</button></div>` : ''}</div>${viewOnly()}
    ${edit && cats.some(c => c.own) ? `<div class="card"><h2>${gi('tag')} Phân loại chi nhánh tự thêm</h2><p style="margin:0">${cats.filter(c => c.own).map(c => `<span class="badge" style="margin:2px">${esc(c.name)} · ${c.own_products} hàng <button class="sm" data-cat="${esc(c.name)}">+ Thêm hàng</button> ${c.own_products ? '' : `<button class="sm danger" data-dc="${esc(c.name)}" aria-label="Xóa phân loại ${esc(c.name)}">${ic('x')}</button>`}</span>`).join('')}</p></div>` : ''}
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Mã</th><th>Tên</th><th>Đơn vị</th>${me.mgr ? '<th class="num">Giá Kho Tổng / mặc định</th>' : ''}${hasMin ? '<th class="num">Tồn min</th>' : ''}<th>Nguồn</th><th></th></tr></thead><tbody>${grouped_(list, p => `<tr><td>${esc(p.code)}</td><td><b>${esc(p.name)}</b>${p.market ? ' <span class="badge warn">Giá chợ</span>' : ''}</td><td>${esc(p.unit)}</td>${me.mgr ? `<td class="num">${vnd(p.price)}${p.branch_price ? ' <span class="badge warn">riêng</span>' : ''}${edit && !p.own ? ` <button class="sm" data-bp="${p.id}" aria-label="Sửa giá mặc định ${esc(p.name)}">${ic('pencil')}</button>` : ''}</td>` : ''}${hasMin ? `<td class="num">${p.min ? num(p.min) : '—'} ${edit ? `<button class="sm" data-mn="${p.id}" aria-label="Sửa tồn min">${ic('pencil')}</button>` : ''}</td>` : ''}
      <td><span class="badge ${p.own ? '' : 'ok'}">${p.own ? 'Chi nhánh' : 'Kho Tổng'}</span></td><td class="num">${edit && p.own ? `<button class="sm" data-e="${p.id}">Sửa</button> <button class="sm danger" data-x="${p.id}">Xóa</button>` : ''}</td></tr>`, c => `<tr class="cat"><td colspan="8">${esc(c)}</td></tr>`) || '<tr><td colspan="8" class="empty">Chưa có sản phẩm.</td></tr>'}</tbody></table></div></div>`;
  const form = (p, cat = p?.category) => { const d = modal(`<h2>${p ? 'Sửa' : 'Thêm'} hàng chi nhánh</h2><form id="f"><p><label>Mã hàng</label><input id="c" maxlength="40" value="${esc(p?.code || '')}" required></p><p><label>Tên hàng</label><input id="n" maxlength="120" value="${esc(p?.name || '')}" required></p>
      <p><label>Đơn vị</label><input id="u" maxlength="20" value="${esc(p?.unit || '')}" placeholder="kg, thùng, chai…" required></p><p><label>Phân loại</label><select id="k"><option value="">Chưa phân loại</option>${cats.map(c => `<option value="${esc(c.name)}" ${cat === c.name ? 'selected' : ''}>${esc(c.name)}${c.own ? ' (chi nhánh)' : ''}</option>`).join('')}<option value="__new">+ Tạo phân loại mới…</option></select></p><p id="knp" hidden><label>Tên phân loại mới</label><input id="kn" maxlength="40" placeholder="Ví dụ: Đồ khô, Gia vị…"></p><p><label>Giá nhập mặc định (đồng)</label><input id="g" type="number" min="0" step="1" value="${p?.price ?? 0}"></p>
      <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    const k = $('#k', d); k.onchange = () => { const isNew = k.value === '__new'; $('#knp', d).hidden = !isNew; $('#kn', d).required = isNew; if (isNew) $('#kn', d).focus(); };
    $('#f', d).onsubmit = safe(async e => { e.preventDefault();
      if (k.value === '__new') { const name = $('#kn', d).value.trim(); await post('/api/categories', { name }); k.add(new Option(name, name)); k.value = name; k.onchange(); } // lưu hàng lỗi thì phân loại vẫn còn và đang được chọn
      await post('/api/products', { id: p?.id, code: $('#c', d).value, name: $('#n', d).value, unit: $('#u', d).value, category: $('#k', d).value, price: $('#g', d).value }); d.close(); toast('Đã lưu'); sanPham(el); }); };
  $('#add', el)?.addEventListener('click', () => form(null));
  $$('[data-cat]', el).forEach(b => b.onclick = () => form(null, b.dataset.cat));
  $$('[data-bp]', el).forEach(b => b.onclick = () => { const p = list.find(x => x.id === Number(b.dataset.bp));
    const d = modal(`<h2>Giá mặc định: ${esc(p.name)}</h2><form id="f"><p><label>Giá nhập mặc định của chi nhánh (đồng)</label><input id="g" type="number" min="0" step="1" value="${p.branch_price ? p.price : ''}" placeholder="Để trống là dùng giá Kho Tổng"></p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post('/api/products/price', { product_id: p.id, price: $('#g', d).value }); d.close(); toast('Đã lưu giá'); sanPham(el); }); });
  $$('[data-mn]', el).forEach(b => b.onclick = () => { const p = list.find(x => x.id === Number(b.dataset.mn)); const d = modal(`<h2>Tồn min: ${esc(p.name)}</h2><form id="f"><p><label>Tồn tối thiểu (${esc(p.unit)})</label><input id="m" type="number" min="0" step="any" inputmode="decimal" value="${p.min || ''}" placeholder="0 hoặc để trống là không cảnh báo"></p><p class="muted">Khi kiểm kho cuối ngày mà tồn thực tế thấp hơn mức này, hệ thống báo cần nhập hàng.</p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post('/api/min', { product_id: p.id, min_qty: $('#m', d).value || 0 }); d.close(); toast('Đã lưu tồn min'); sanPham(el); }); });
  $('#addc', el)?.addEventListener('click', () => { const d = modal(`<h2>Thêm phân loại</h2><form id="f"><p><label>Tên phân loại</label><input id="n" maxlength="40" placeholder="Ví dụ: Đồ khô, Gia vị…" required></p><p class="muted">Phân loại này chỉ dùng cho chi nhánh của bạn, xếp sau các phân loại của Kho Tổng.</p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Thêm</button></div></form>`, 'dlg-sm');
    $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post('/api/categories', { name: $('#n', d).value }); d.close(); toast('Đã thêm phân loại'); sanPham(el); }); });
  $$('[data-dc]', el).forEach(b => b.onclick = safe(async () => { if (await confirmBox(`Xóa phân loại "${b.dataset.dc}"?`)) { await post('/api/categories/delete', { name: b.dataset.dc }); sanPham(el); } }));
  $$('[data-e]', el).forEach(b => b.onclick = () => form(list.find(p => p.id === Number(b.dataset.e))));
  $$('[data-x]', el).forEach(b => b.onclick = safe(async () => { if (await confirmBox('Xóa hàng này khỏi danh sách?')) { await post(`/api/products/${b.dataset.x}/delete`); sanPham(el); } }));
}

// ================= KHUNG TRANG, ĐĂNG NHẬP =================
const ITEMS = [{ id: 'tong-quan', label: 'Tổng quan', icon: 'chart', fn: tongQuan, mgr: true }, { id: 'nhap-hang', label: 'Nhập hàng', icon: 'inbox', fn: nhapHang }, { id: 'can-nhap', label: 'Cần nhập hàng', short: 'Cần nhập', icon: 'truck', fn: canNhap, mgr: true }, { id: 'kiem-kho', label: 'Kiểm kho', icon: 'clipboard', fn: kiemKho },
  { id: 'huy-hang', label: 'Hủy hàng', icon: 'alert', fn: huyHang }, { id: 'ton-kho', label: 'Tồn kho', icon: 'box', fn: tonKho, mgr: true }, { id: 'xuat-dung', label: 'Xuất dùng', icon: 'table', fn: xuatDung, mgr: true }, { id: 'san-pham', label: 'Sản phẩm', icon: 'tag', fn: sanPham, mgr: true }, { id: 'ton-dau', label: 'Tồn đầu kỳ', icon: 'box', fn: tonDau, mgr: true, hidden: true }, { id: 'lich-su', label: 'Lịch sử sửa', icon: 'table', fn: lichSu, mgr: true, hidden: true }, { id: 'kiem-ton', label: 'Kiểm tra tồn', icon: 'box', fn: kiemTon, mgr: true, hidden: true }];

const clearCache = () => {
  clearAllClientCache();
};
const authSig = d => d ? JSON.stringify({ u: d.user, c: d.chain, m: d.mgr, d: d.demo, b: d.branches }) : '';
let navPrefetchBound = false;

async function boot() {
  let cached = null;
  try { cached = JSON.parse(sessionStorage.getItem('me:v1') || 'null'); } catch {}
  let booted = false, routeFn = null, routeSeq = 0, routeAc = null;
  const mount = data => {
    Object.assign(me, { user: data.user, chain: data.chain, mgr: data.mgr, demo: data.demo, branches: data.branches });
    setSwrUser(me.user?.id);
    if (!navPrefetchBound) {
      navPrefetchBound = true;
      bindNavPrefetch(a => {
        const id = a.dataset.id, t = today();
        if (id === 'tong-quan') return { apis: ['/api/overview', '/api/low'] };
        if (id === 'can-nhap') return { apis: ['/api/low'] };
        if (id === 'ton-kho') return { apis: ['/api/stock'] };
        if (id === 'san-pham') return { apis: ['/api/products', '/api/categories'] };
        if (id === 'huy-hang') return { apis: ['/api/waste'] };
        if (id === 'nhap-hang') return { apis: [`/api/receipts?from=${addDays(t, -13)}&to=${t}`] };
        if (id === 'xuat-dung') return { apis: [`/api/report/usage?from=${addDays(t, -6)}&to=${t}`] };
      });
    }
    const items = ITEMS.filter(i => !i.mgr || me.mgr), ids = new Set(items.map(i => i.id)), tabs = items.slice(0, 4), menu = items.filter(i => !i.hidden), noMore = menu.length <= 4, roleLabel = me.chain ? 'TỔNG' : ROLE[me.user.role];
    const link = i => `<a href="#/${i.id}" data-id="${i.id}"><span class="ic">${gi(i.icon)}</span><span class="lbl">${esc(i.short || i.label)}</span></a>`;
    const brand = `<a class="brand" href="#/"><img src="/logo.png" width="46" height="46" alt="Logo Kẻng BBQ"><span><b>KIỂM KHO CN</b><small>Kẻng BBQ · ${roleLabel}</small></span></a>`;
    const meHtml = `<span class="av" aria-hidden="true">${esc(initials(me.user.name.replace(/\(.*\)/, "").trim()))}</span><div><b>${esc(me.user.name)}</b><small style="display:block;opacity:.8">${roleLabel}</small></div>`;
    document.body.className = 'has-side';
    document.body.innerHTML = `<aside class="side">${brand}<nav aria-label="Menu chính">${menu.map(link).join('')}</nav><div class="me">${meHtml}<div class="btns"><button class="sm" data-pw>Đổi mật khẩu</button><button class="sm" data-logout>Đăng xuất</button></div></div></aside>
      <header class="topbar">${brand}<div class="top-act">${noMore ? `<button class="icon-btn" data-pw aria-label="Đổi mật khẩu">${ic('key')}</button>` : ''}<button class="icon-btn" data-logout aria-label="Đăng xuất">${ic('x')}</button></div></header><div id="branchBar" class="branch-bar"></div><main id="view" aria-live="polite"></main>
      <nav class="tabbar" aria-label="Menu nhanh">${tabs.map(link).join('')}${noMore ? '' : `<button type="button" data-more><span class="ic">${gi('menu')}</span><span class="lbl">Thêm</span></button>`}</nav>
      ${noMore ? '' : `<dialog class="sheet"><div style="display:flex;gap:12px;align-items:center">${meHtml}</div><nav>${menu.map(link).join('')}</nav><div class="row"><button data-pw>${ic('key')} Đổi mật khẩu</button><button data-logout class="danger">Đăng xuất</button></div><p style="margin-bottom:0"><button data-close style="width:100%">Đóng</button></p></dialog>`}`;
    const sh = $('.sheet'), bar = $('#branchBar');
    if (multi()) { const cur = localStorage.getItem('nv-branch') || 'all';
      bar.innerHTML = `<label class="bb-label" for="branchSel">${gi('store')} Chi nhánh</label><select id="branchSel" aria-label="Chọn chi nhánh"><option value="all">Cả chuỗi</option>${me.branches.map(b => `<option value="${b.id}" ${String(b.id) === cur ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>`;
      if (!me.branches.some(b => String(b.id) === cur)) localStorage.setItem('nv-branch', 'all');
      $('#branchSel').onchange = e => { clearSwrCache(); localStorage.setItem('nv-branch', e.target.value); routeFn(); };
    } else bar.innerHTML = `<span class="bb-label">${gi('store')} <b>${esc(me.branches[0]?.name || 'Chưa có chi nhánh')}</b></span>`;
    document.body.onclick = safe(async e => {
      const t = e.target.closest('[data-pw],[data-logout],[data-more],[data-close]'); if (!t) return;
      if (t.hasAttribute('data-more')) return sh.showModal();
      if (t.hasAttribute('data-close') && t.closest('.sheet')) return sh.close();
      if (t.hasAttribute('data-logout')) { clearCache(); await post('/api/auth/logout'); location.hash = ''; location.reload(); return; }
      if (t.hasAttribute('data-pw')) { sh?.open && sh.close(); changePassword(); }
    });
    sh?.addEventListener('click', e => { if (e.target.closest('a')) sh.close(); });
    routeFn = async () => {
      let id = location.hash.replace(/^#\/?/, '').split('?')[0];
      if (!ids.has(id)) { if (id) return (location.hash = '#/' + items[0].id); id = items[0].id; }
      const seq = ++routeSeq;
      routeAc?.abort();
      routeAc = new AbortController();
      $$('[data-id]').forEach(a => a.classList.toggle('on', a.dataset.id === id));
      const view = $('#view'); view.innerHTML = '<p class="muted">Đang tải…</p>';
      try { await items.find(i => i.id === id).fn(view, routeAc.signal); }
      catch (e) { if (seq !== routeSeq || e?.name === 'AbortError') return; view.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
      if (seq === routeSeq) scrollTo(0, 0);
    };
    if (!booted) { booted = true; addEventListener('hashchange', () => { kDate = ''; routeFn(); }); }
    routeFn();
  };
  const skipMe = !!(cached?._ssoAt && Date.now() - cached._ssoAt < 5000);
  if (cached?._ssoAt) {
    const { _ssoAt, ...clean } = cached;
    cached = clean;
    try { sessionStorage.setItem('me:v1', JSON.stringify(clean)); } catch {}
  }
  if (cached?.user) mount(cached);
  if (skipMe) return;
  try {
    const res = await api('/api/auth/session');
    if (!res?.authenticated) {
      clearCache();
      return renderAuth(res?.hint);
    }
    const { authenticated, ...fresh } = res;
    const changed = !cached || authSig(cached) !== authSig(fresh);
    try { sessionStorage.setItem('me:v1', JSON.stringify(fresh)); } catch {}
    if (!booted || changed) mount(fresh);
  } catch (e) {
    if (e?.status === 401 || !booted) {
      clearCache();
      return renderAuth((await api('/api/auth/hint').catch(() => ({}))).hint);
    }
    toast(e?.message || 'Mất kết nối tạm thời', true);
  }
}

function changePassword() {
  const d = modal(`<h2>Đổi mật khẩu</h2><form id="f"><p><label>Mật khẩu hiện tại</label><input id="a" type="password" autocomplete="current-password" required></p><p><label>Mật khẩu mới (tối thiểu 6 ký tự)</label><input id="b" type="password" autocomplete="new-password" minlength="6" required></p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
  $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post('/api/auth/password', { old_password: $('#a', d).value, new_password: $('#b', d).value }); d.close(); toast('Đã đổi mật khẩu'); });
}
function renderAuth(hint) {
  clearCache();
  document.body.className = 'auth';
  document.body.innerHTML = `<section class="auth-hero"><img src="/logo.png" width="46" height="46" alt="Logo Kẻng BBQ"><div class="name">KIỂM KHO CN</div><div class="sub">Kẻng BBQ · kiểm xuất nhập tồn tại từng chi nhánh</div>
    <ul><li>${gi('inbox')} Nhập hàng bằng QR trên bill Kho Tổng</li><li>${gi('clipboard')} Kiểm kho cuối ngày, tự tính xuất dùng</li><li>${gi('alert')} Báo hủy hàng, quản lý duyệt và xử lý</li></ul></section>
    <section class="auth-pane"><div style="width:min(400px,100%)"><form class="card" id="f" style="padding:30px"><h1>Đăng nhập</h1><p class="muted" style="margin-top:0">Dành cho nhân viên, leader, quản lý chi nhánh và tổng</p>
    <p><label for="u">Tên đăng nhập</label><input id="u" autocomplete="username" required autofocus></p><p><label for="p">Mật khẩu</label><input id="p" type="password" autocomplete="current-password" required></p>
    <button class="primary" style="width:100%;padding:14px;margin-top:6px">Đăng nhập</button>${hint ? `<p class="demo-hint">${ic('alert')} ${esc(hint)}</p>` : ''}</form></div></section>`;
  $('#f').onsubmit = safe(async e => { e.preventDefault(); await post('/api/auth/login', { username: $('#u').value, password: $('#p').value }); location.hash = ''; location.reload(); });
}
boot();
