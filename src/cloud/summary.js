// Tổng hợp chỉ-đọc cho Dashboard Tổng của KẺNG BBQ TỔNG (GET /internal/summary).
// Gom toàn bộ 18+3N truy vấn tuần tự thành 1 đợt Promise.all + GROUP BY branch_id (suy tổng từ byBr).
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const r0 = n => Math.round(n || 0);

export async function kkSummary(q, { today, days = 7, branch = 0 }) {
  const from = addDays(today, -(days - 1)), b = Number(branch) || 0, bf = col => (b ? ` and ${col} = ${b}` : '');
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const cur = 'coalesce(s.open_qty + s.in_qty - s.huy_qty, 0)';

  const [brs, closedRows, wasteWait, lowStock, topWaste, wasteRows, usedRows, stockByBr, checkedRaw, needRaw] = await Promise.all([
    q(`select id, name from kk_branches where active = 1${b ? ` and id = ${b}` : ''} order by id`),
    q(`select branch_id from kk_checks where date = '${today}' and status = 'chot'${bf('branch_id')}`),
    q(`select w.id, br.name branch, p.name pname, w.qty, p.unit, w.reason, w.created_at from kk_waste w join kk_products p on p.id = w.product_id join kk_branches br on br.id = w.branch_id where w.status = 'cho'${bf('w.branch_id')} order by w.created_at`),
    q(`select br.name branch, p.name pname, p.unit, s.open_qty + s.in_qty - s.huy_qty qty, count(*) over() total_cnt from kk_stock s join kk_products p on p.id = s.product_id join kk_branches br on br.id = s.branch_id where p.active = 1 and s.open_qty + s.in_qty - s.huy_qty <= 0${bf('s.branch_id')} order by br.id, p.name limit 15`),
    q(`select p.name pname, p.unit, sum(w.qty) qty, sum(w.qty * w.price) v from kk_waste w join kk_products p on p.id = w.product_id where w.status = 'duyet' and substr(w.decided_at, 1, 10) between '${from}' and '${today}'${bf('w.branch_id')} group by w.product_id, p.name, p.unit order by v desc limit 8`),
    q(`select branch_id, substr(decided_at, 1, 10) d, coalesce(sum(qty * price), 0) v from kk_waste where status = 'duyet' and substr(decided_at, 1, 10) between '${from}' and '${today}'${bf('branch_id')} group by branch_id, d`),
    q(`select branch_id, date d, coalesce(sum(used_qty * price), 0) v from kk_closes where date between '${from}' and '${today}'${bf('branch_id')} group by branch_id, date`),
    q(`select branch_id, coalesce(sum((open_qty + in_qty - huy_qty) * price), 0) v from kk_stock where 1 = 1${bf('branch_id')} group by branch_id`),
    q(`select br.name branch, p.name pname, p.unit, s.open_qty + s.in_qty - s.huy_qty theory, l.actual from kk_check_lines l join kk_checks c on c.id = l.check_id join kk_branches br on br.id = c.branch_id join kk_products p on p.id = l.product_id left join kk_stock s on s.branch_id = c.branch_id and s.product_id = l.product_id where c.date = '${today}'${bf('c.branch_id')}`),
    q(`select br.name branch, p.name pname, p.unit, m.min_qty mn, ${cur} cur, bp.qty plan from kk_min_stock m join kk_products p on p.id = m.product_id join kk_branches br on br.id = m.branch_id left join kk_stock s on s.branch_id = m.branch_id and s.product_id = m.product_id left join kk_buy_plan bp on bp.branch_id = m.branch_id and bp.product_id = m.product_id where m.min_qty > 0 and p.active = 1 and br.active = 1 and ${cur} < m.min_qty${bf('m.branch_id')} order by br.id, (m.min_qty - ${cur}) desc`),
  ]);

  const closedToday = new Set(closedRows.map(r => r.branch_id));
  const wMap = new Map(), wDay = {}; let wasteVal = 0;
  for (const r of wasteRows) { wMap.set(r.branch_id, (wMap.get(r.branch_id) || 0) + r.v); wDay[r.d] = (wDay[r.d] || 0) + r.v; wasteVal += r.v; }
  const uMap = new Map(), uDay = {}; let usedVal = 0;
  for (const r of usedRows) { uMap.set(r.branch_id, (uMap.get(r.branch_id) || 0) + r.v); uDay[r.d] = (uDay[r.d] || 0) + r.v; usedVal += r.v; }
  const sMap = new Map(stockByBr.map(r => [r.branch_id, r.v]));
  const byBr = brs.map(x => ({ name: x.name, waste: wMap.get(x.id) || 0, used: uMap.get(x.id) || 0, stock: sMap.get(x.id) || 0, closed: closedToday.has(x.id) }));
  const stockVal = stockByBr.reduce((s, r) => s + r.v, 0);
  const lowTotal = Number(lowStock[0]?.total_cnt ?? 0);
  const checked = checkedRaw.map(r => ({ ...r, diff: Math.round((r.actual - (r.theory || 0)) * 1000) / 1000 })).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  const need = needRaw.map(r => ({ ...r, short: Math.round((r.mn - r.cur) * 1000) / 1000, cur: Math.round(r.cur * 1000) / 1000 }));

  // Món xuất dùng nhiều nhất = ước tính bán ra của chi nhánh (hệ thống chưa ghi bán từng món); kèm lượng nhập từ Kho cùng kỳ.
  const [inRows, soldRaw] = await Promise.all([
    q(`select r.branch_id bid, i.product_id pid, sum(i.qty) qty, sum(i.qty * i.price) v from kk_receipts r join kk_receipt_items i on i.receipt_id = r.id where r.date between '${from}' and '${today}'${bf('r.branch_id')} group by r.branch_id, i.product_id`),
    q(`select c.branch_id bid, c.product_id pid, br.name branch, p.name pname, p.unit, sum(c.used_qty) uq, sum(c.used_qty * c.price) uv from kk_closes c join kk_products p on p.id = c.product_id join kk_branches br on br.id = c.branch_id where c.date between '${from}' and '${today}'${bf('c.branch_id')} group by c.branch_id, c.product_id, br.name, p.name, p.unit having sum(c.used_qty) > 0 order by uv desc limit 30`)]);
  const inBy = new Map(inRows.map(r => [r.bid + ':' + r.pid, Number(r.qty)])), inVal = inRows.reduce((t, r) => t + Number(r.v), 0), sold = soldRaw.map(r => ({ ...r, uq: Number(r.uq), uv: Number(r.uv), inq: inBy.get(r.bid + ':' + r.pid) || 0 }));
  const notClosed = brs.filter(x => !closedToday.has(x.id)), alerts = [];
  if (notClosed.length) alerts.push({ level: 'warn', text: `${notClosed.length} chi nhánh chưa chốt kho hôm nay: ${notClosed.map(x => x.name).join(', ')}` });
  if (need.length) alerts.push({ level: 'warn', text: `${need.length} mặt hàng dưới tồn tối thiểu, cần nhập (${[...new Set(need.map(r => r.branch))].join(', ')})` });
  if (wasteWait.length) alerts.push({ level: 'warn', text: `${wasteWait.length} phiếu báo hủy hàng đang chờ duyệt` });
  if (usedVal > 0 && wasteVal / usedVal > 0.1) alerts.push({ level: 'bad', text: `Giá trị hủy bằng ${Math.round(wasteVal / usedVal * 100)}% giá trị xuất dùng trong ${days} ngày` });

  return {
    site: 'kiemkho', alerts,
    kpis: [{ label: 'Chi nhánh đã chốt kho hôm nay', value: `${closedToday.size}/${brs.length}` }, { label: 'Phiếu hủy chờ duyệt', value: wasteWait.length }, { label: `Giá trị hủy (${days} ngày)`, value: r0(wasteVal), fmt: 'vnd' },
      { label: `Giá trị nhập (${days} ngày)`, value: r0(inVal), fmt: 'vnd' }, { label: `Giá trị xuất dùng (${days} ngày)`, value: r0(usedVal), fmt: 'vnd' }, { label: 'Giá trị tồn (ước tính)', value: r0(stockVal), fmt: 'vnd' }, { label: 'Mặt hàng hết tồn', value: lowTotal }, { label: 'Hàng cần nhập', value: need.length }],
    charts: [
      { title: 'Giá trị hủy theo ngày', type: 'bar', labels: dates, series: [{ name: 'Hủy', data: dates.map(d => r0(wDay[d])) }] },
      { title: 'Giá trị xuất dùng theo ngày', type: 'line', labels: dates, series: [{ name: 'Xuất dùng', data: dates.map(d => r0(uDay[d])) }] },
      { title: 'Tồn kho theo chi nhánh', type: 'bar', labels: byBr.map(x => x.name), series: [{ name: 'Giá trị tồn', data: byBr.map(x => r0(x.stock)) }] }],
    tables: [
      { title: 'Món xuất dùng nhiều nhất (ước tính bán ra)', wide: true, limit: 8, cols: ['Chi nhánh', 'Mặt hàng', 'Nhập từ Kho', 'Xuất dùng', 'Giá trị xuất dùng'], rows: sold.map(r => [r.branch, r.pname, `${Math.round(r.inq * 1000) / 1000} ${r.unit}`, `${Math.round(r.uq * 1000) / 1000} ${r.unit}`, { v: r0(r.uv), fmt: 'vnd' }]) },
      { title: 'Hàng cần nhập (' + need.length + ' mặt hàng dưới tồn tối thiểu)', wide: true, limit: 8, cols: ['Chi nhánh', 'Mặt hàng', 'Tồn hiện tại', 'Tồn tối thiểu', 'Cần nhập thêm', 'Đã dự kiến mua'], rows: need.map(r => [r.branch, r.pname, `${r.cur} ${r.unit}`, `${r.mn} ${r.unit}`, `${r.short} ${r.unit}`, r.plan ? `${r.plan} ${r.unit}` : 'Chưa có']) },
      { title: 'Hàng kiểm tồn hôm nay (' + checked.length + ' mặt hàng, chênh lệch lớn xếp trước)', limit: 5, cols: ['Chi nhánh', 'Mặt hàng', 'Tồn sổ sách', 'Kiểm thực tế', 'Chênh lệch'], rows: checked.map(r => [r.branch, r.pname, `${r.theory ?? 0} ${r.unit}`, `${r.actual} ${r.unit}`, r.diff > 0 ? '+' + r.diff : r.diff]) },
      { title: 'Báo hủy chờ duyệt', cols: ['Chi nhánh', 'Mặt hàng', 'Số lượng', 'Lý do'], rows: wasteWait.map(r => [r.branch, r.pname, `${r.qty} ${r.unit}`, r.reason]) },
      { title: 'Hàng hủy nhiều nhất', cols: ['Mặt hàng', 'Số lượng', 'Giá trị'], rows: topWaste.map(r => [r.pname, `${r.qty} ${r.unit}`, { v: r0(r.v), fmt: 'vnd' }]) },
      { title: 'Hàng hết tồn', cols: ['Chi nhánh', 'Mặt hàng', 'Tồn'], rows: lowStock.map(r => [r.branch, r.pname, `${r.qty} ${r.unit}`]) },
      { title: 'Theo chi nhánh', cols: ['Chi nhánh', 'Chốt kho hôm nay', 'Hủy', 'Xuất dùng', 'Giá trị tồn'], rows: byBr.map(x => [x.name, x.closed ? 'Đã chốt' : 'Chưa chốt', { v: r0(x.waste), fmt: 'vnd' }, { v: r0(x.used), fmt: 'vnd' }, { v: r0(x.stock), fmt: 'vnd' }]) }],
  };
}
