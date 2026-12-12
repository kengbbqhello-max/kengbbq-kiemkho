// Đọc bảng Excel "tồn đầu kỳ" (mảng các dòng) thành danh sách điền vào ô. Dòng không có số lượng thì bỏ qua.
const head = v => String(v ?? '').normalize('NFC').trim().toLowerCase();
export function parseOpening(rows) {
  const h = rows.findIndex(r => r.some(c => head(c) === 'mã') && r.some(c => head(c) === 'số lượng'));
  if (h < 0) return { items: [], errors: ['File phải có dòng tiêu đề với cột "Mã" và "Số lượng" (dùng nút Xuất Excel để lấy mẫu)'] };
  const col = name => rows[h].findIndex(c => head(c) === name), ci = col('mã'), qi = col('số lượng'), pi = col('giá vốn'), items = [], errors = [], seen = new Set();
  // chữ "1.250" ở cột số lượng không rõ là 1,25 hay 1250 nên báo lỗi; ở cột giá thì dấu chấm/phẩy là ngăn hàng nghìn
  const amount = v => typeof v === 'number' ? v : /^\d+([.,]\d{1,2})?$/.test(v) ? Number(v.replace(',', '.')) : NaN;
  const money = v => typeof v === 'number' ? v : /^(\d+|\d{1,3}([.,]\d{3})+)$/.test(v) ? Number(v.replace(/[.,]/g, '')) : NaN;
  const cell = (r, i) => i < 0 ? '' : typeof r[i] === 'string' ? r[i].trim() : r[i] ?? '';
  rows.slice(h + 1).forEach((r, k) => {
    const code = String(cell(r, ci)).toUpperCase(), rawQ = cell(r, qi), rawP = cell(r, pi), line = `Dòng ${h + k + 2} (${code})`;
    if (!code || rawQ === '') return;
    const qty = amount(rawQ), price = rawP === '' ? '' : money(rawP);
    if (!(qty >= 0)) errors.push(`${line}: số lượng "${rawQ}" không hợp lệ`);
    else if (price !== '' && !(Number.isInteger(price) && price >= 0)) errors.push(`${line}: giá vốn "${rawP}" không hợp lệ`);
    else if (seen.has(code)) errors.push(`${line}: mã bị lặp`);
    else { seen.add(code); items.push({ code, qty, price }); }
  });
  return { items, errors };
}
