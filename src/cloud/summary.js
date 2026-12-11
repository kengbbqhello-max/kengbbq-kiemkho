// TỰ SINH từ summary.js (SQLite → Postgres, async).
// Tổng hợp chỉ-đọc cho Dashboard Tổng của KẺNG BBQ TỔNG (GET /internal/summary). Không ghi gì. Định dạng chung: kpis / charts / tables / alerts.
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const r0 = n => Math.round(n || 0);
const amap = (arr, f) => Promise.all(arr.map(f)); // map có await bên trong callback

export async function kkSummary(q, { today, days = 7, branch = 0 }) {
  const from = addDays(today, -(days - 1)), b = Number(branch) || 0, bf = col => (b ? ` and ${col} = ${b}` : ''); // b là số nguyên đã ép kiểu
  const one = async sql => (await q(sql))[0] || {};
  const brs = await q(`select id, name from kk_branches where active = 1${b ? ` and id = ${b}` : ''} order by id`);
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const perDay = async (sql, key = 'v') => { const m = Object.fromEntries((await q(sql)).map(r => [r.d, r[key]])); return dates.map(d => r0(m[d])); };
  const closedToday = new Set((await q(`select branch_id from kk_checks where date = '${today}' and status = 'chot'${bf('branch_id')}`)).map(r => r.branch_id));
  const wasteWait = await q(`select w.id, br.name branch, p.name pname, w.qty, p.unit, w.reason, w.created_at from kk_waste w join kk_products p on p.id = w.product_id join kk_branches br on br.id = w.branch_id where w.status = 'cho'${bf('w.branch_id')} order by w.created_at`);
  const wasteVal = (await one(`select coalesce(sum(qty * price), 0) v from kk_waste where status = 'duyet' and substr(decided_at, 1, 10) between '${from}' and '${today}'${bf('branch_id')}`)).v;
  const inVal = (await one(`select coalesce(sum(i.qty * i.price), 0) v from kk_receipts r join kk_receipt_items i on i.receipt_id = r.id where r.date between '${from}' and '${today}'${bf('r.branch_id')}`)).v;
  const usedVal = (await one(`select coalesce(sum(used_qty * price), 0) v from kk_closes where date between '${from}' and '${today}'${bf('branch_id')}`)).v;
  const stockVal = (await one(`select coalesce(sum((open_qty + in_qty - huy_qty) * price), 0) v from kk_stock where 1 = 1${bf('branch_id')}`)).v; // ước tính theo tồn đầu + nhập − hủy
  const lowStock = await q(`select br.name branch, p.name pname, p.unit, s.open_qty + s.in_qty - s.huy_qty qty from kk_stock s join kk_products p on p.id = s.product_id join kk_branches br on br.id = s.branch_id where p.active = 1 and s.open_qty + s.in_qty - s.huy_qty <= 0${bf('s.branch_id')} order by br.id, p.name limit 15`);
  const topWaste = await q(`select p.name pname, p.unit, sum(w.qty) qty, sum(w.qty * w.price) v from kk_waste w join kk_products p on p.id = w.product_id where w.status = 'duyet' and substr(w.decided_at, 1, 10) between '${from}' and '${today}'${bf('w.branch_id')} group by w.product_id, p.name, p.unit order by v desc limit 8`);
  const byBr = await amap(brs, async x => ({ name: x.name, waste: (await one(`select coalesce(sum(qty * price), 0) v from kk_waste where status = 'duyet' and branch_id = ${x.id} and substr(decided_at, 1, 10) between '${from}' and '${today}'`)).v,
    used: (await one(`select coalesce(sum(used_qty * price), 0) v from kk_closes where branch_id = ${x.id} and date between '${from}' and '${today}'`)).v, stock: (await one(`select coalesce(sum((open_qty + in_qty - huy_qty) * price), 0) v from kk_stock where branch_id = ${x.id}`)).v, closed: closedToday.has(x.id) }));
  // Hàng đã kiểm tồn hôm nay (phiếu kiểm của ngày), xếp chênh lệch lớn nhất lên đầu. Tồn lý thuyết = tồn đầu + nhập − hủy.
  const checked = (await q(`select br.name branch, p.name pname, p.unit, s.open_qty + s.in_qty - s.huy_qty theory, l.actual from kk_check_lines l join kk_checks c on c.id = l.check_id join kk_branches br on br.id = c.branch_id join kk_products p on p.id = l.product_id left join kk_stock s on s.branch_id = c.branch_id and s.product_id = l.product_id where c.date = '${today}'${bf('c.branch_id')}`)).map(r => ({ ...r, diff: Math.round((r.actual - (r.theory || 0)) * 1000) / 1000 })).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  // Hàng cần nhập: tồn hiện tại < tồn tối thiểu (min_stock), kèm số đã dự kiến mua (buy_plan).
  const cur = 'coalesce(s.open_qty + s.in_qty - s.huy_qty, 0)';
  const need = (await q(`select br.name branch, p.name pname, p.unit, m.min_qty mn, ${cur} cur, bp.qty plan from kk_min_stock m join kk_products p on p.id = m.product_id join kk_branches br on br.id = m.branch_id left join kk_stock s on s.branch_id = m.branch_id and s.product_id = m.product_id left join kk_buy_plan bp on bp.branch_id = m.branch_id and bp.product_id = m.product_id where m.min_qty > 0 and p.active = 1 and br.active = 1 and ${cur} < m.min_qty${bf('m.branch_id')} order by br.id, (m.min_qty - ${cur}) desc`)).map(r => ({ ...r, short: Math.round((r.mn - r.cur) * 1000) / 1000, cur: Math.round(r.cur * 1000) / 1000 }));
  const notClosed = brs.filter(x => !closedToday.has(x.id)), alerts = [];
  if (notClosed.length) alerts.push({ level: 'warn', text: `${notClosed.length} chi nhánh chưa chốt kho hôm nay: ${notClosed.map(x => x.name).join(', ')}` });
  if (need.length) alerts.push({ level: 'warn', text: `${need.length} mặt hàng dưới tồn tối thiểu, cần nhập (${[...new Set(need.map(r => r.branch))].join(', ')})` });
  if (wasteWait.length) alerts.push({ level: 'warn', text: `${wasteWait.length} phiếu báo hủy hàng đang chờ duyệt` });
  if (usedVal > 0 && wasteVal / usedVal > 0.1) alerts.push({ level: 'bad', text: `Giá trị hủy bằng ${Math.round(wasteVal / usedVal * 100)}% giá trị xuất dùng trong ${days} ngày` });
  return {
    site: 'kiemkho', alerts,
    kpis: [{ label: 'Chi nhánh đã chốt kho hôm nay', value: `${closedToday.size}/${brs.length}` }, { label: 'Phiếu hủy chờ duyệt', value: wasteWait.length }, { label: `Giá trị hủy (${days} ngày)`, value: r0(wasteVal), fmt: 'vnd' },
      { label: `Giá trị nhập (${days} ngày)`, value: r0(inVal), fmt: 'vnd' }, { label: `Giá trị xuất dùng (${days} ngày)`, value: r0(usedVal), fmt: 'vnd' }, { label: 'Giá trị tồn (ước tính)', value: r0(stockVal), fmt: 'vnd' }, { label: 'Mặt hàng hết tồn', value: lowStock.length }, { label: 'Hàng cần nhập', value: need.length }],
    charts: [
      { title: 'Giá trị hủy theo ngày', type: 'bar', labels: dates, series: [{ name: 'Hủy', data: await perDay(`select substr(decided_at, 1, 10) d, sum(qty * price) v from kk_waste where status = 'duyet' and substr(decided_at, 1, 10) between '${from}' and '${today}'${bf('branch_id')} group by d`) }] },
      { title: 'Giá trị xuất dùng theo ngày', type: 'line', labels: dates, series: [{ name: 'Xuất dùng', data: await perDay(`select date d, sum(used_qty * price) v from kk_closes where date between '${from}' and '${today}'${bf('branch_id')} group by date`) }] },
      { title: 'Tồn kho theo chi nhánh', type: 'bar', labels: byBr.map(x => x.name), series: [{ name: 'Giá trị tồn', data: byBr.map(x => r0(x.stock)) }] }],
    tables: [
      { title: 'Hàng cần nhập (' + need.length + ' mặt hàng dưới tồn tối thiểu)', wide: true, limit: 8, cols: ['Chi nhánh', 'Mặt hàng', 'Tồn hiện tại', 'Tồn tối thiểu', 'Cần nhập thêm', 'Đã dự kiến mua'], rows: need.map(r => [r.branch, r.pname, `${r.cur} ${r.unit}`, `${r.mn} ${r.unit}`, `${r.short} ${r.unit}`, r.plan ? `${r.plan} ${r.unit}` : 'Chưa có']) },
      { title: 'Hàng kiểm tồn hôm nay (' + checked.length + ' mặt hàng, chênh lệch lớn xếp trước)', limit: 5, cols: ['Chi nhánh', 'Mặt hàng', 'Tồn sổ sách', 'Kiểm thực tế', 'Chênh lệch'], rows: checked.map(r => [r.branch, r.pname, `${r.theory ?? 0} ${r.unit}`, `${r.actual} ${r.unit}`, r.diff > 0 ? '+' + r.diff : r.diff]) },
      { title: 'Báo hủy chờ duyệt', cols: ['Chi nhánh', 'Mặt hàng', 'Số lượng', 'Lý do'], rows: wasteWait.map(r => [r.branch, r.pname, `${r.qty} ${r.unit}`, r.reason]) },
      { title: 'Hàng hủy nhiều nhất', cols: ['Mặt hàng', 'Số lượng', 'Giá trị'], rows: topWaste.map(r => [r.pname, `${r.qty} ${r.unit}`, { v: r0(r.v), fmt: 'vnd' }]) },
      { title: 'Hàng hết tồn', cols: ['Chi nhánh', 'Mặt hàng', 'Tồn'], rows: lowStock.map(r => [r.branch, r.pname, `${r.qty} ${r.unit}`]) },
      { title: 'Theo chi nhánh', cols: ['Chi nhánh', 'Chốt kho hôm nay', 'Hủy', 'Xuất dùng', 'Giá trị tồn'], rows: byBr.map(x => [x.name, x.closed ? 'Đã chốt' : 'Chưa chốt', { v: r0(x.waste), fmt: 'vnd' }, { v: r0(x.used), fmt: 'vnd' }, { v: r0(x.stock), fmt: 'vnd' }]) }],
  };
}
