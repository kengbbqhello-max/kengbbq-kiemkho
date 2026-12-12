// Dữ liệu mẫu cho `npm run demo`: 2 chi nhánh (giống hub demo), tài khoản đủ 4 vai trò, hàng + phân loại lấy từ Kho Tổng (nếu đọc được, không thì hàng mẫu),
// 5 ngày kiểm kho đã chốt, 1 phiếu hủy chờ duyệt.
const SAMPLE = { categories: [{ name: 'Bò', sort_order: 0 }, { name: 'Heo', sort_order: 1 }, { name: 'Gà', sort_order: 2 }, { name: 'Hải sản', sort_order: 3 }, { name: 'Rau củ quả', sort_order: 4 }, { name: 'Đồ uống', sort_order: 5 }], products: [
  ['BC01', 'Ba chỉ bò Mỹ', 'kg', 295000, 'Bò'], ['SUON01', 'Sườn heo non', 'kg', 165000, 'Heo'], ['GA01', 'Đùi gà góc tư', 'kg', 72000, 'Gà'], ['TOM01', 'Tôm sú size 30', 'kg', 310000, 'Hải sản'],
  ['RAU01', 'Rau xà lách', 'kg', 28000, 'Rau củ quả'], ['BIA01', 'Bia Tiger lon', 'thùng', 395000, 'Đồ uống'], ['NUOC01', 'Nước suối', 'thùng', 82000, 'Đồ uống'], ['THAN01', 'Than hoa', 'bao', 140000, '']]
  .map(([code, name, unit, price, category], i) => ({ code, name, unit, price, active: true, category, sort_order: i, barcode: '', market_price: false })) };

export function seedDemo({ run, hashPw, addDays, today, kho, newBranch }) {
  const src = kho?.products?.some(p => p.active) ? kho : SAMPLE, products = src.products.filter(p => p.active);
  run("insert into branches (id, name, address) values (1, 'Kẻng BBQ Quận 1', '12 Lê Lợi, Quận 1'), (2, 'Kẻng BBQ Quận 3', '88 Võ Văn Tần, Quận 3')");
  const pw = hashPw('demo1234');
  for (const [u, n, r, b] of [['admin', 'Quản lý chuỗi (TỔNG)', 'quanly', null], ['ql1', 'Phạm Quản Lý Q1', 'quanly', 1], ['lead1', 'Lê Leader Q1', 'leader', 1], ['nv1', 'Nguyễn Nhân Viên Q1', 'nhanvien', 1], ['ql2', 'Hoàng Quản Lý Q3', 'quanly', 2], ['nv2', 'Trần Nhân Viên Q3', 'nhanvien', 2]])
    if (u !== 'admin') run('insert into users (username, name, role, pass, branch_id) values (?,?,?,?,?)', u, n, r, pw, b); else run('update users set name = ? where username = ?', n, u);
  if (newBranch) { run("insert into branches (id, name, address) values (3, 'Kẻng BBQ Quận 7', 'Chi nhánh mới mở')"); run("insert into users (username, name, role, pass, branch_id) values ('ql3', 'Đỗ Quản Lý Q7', 'quanly', ?, 3)", pw); } // chưa kiểm kho lần nào: thử nhập tồn đầu kỳ
  src.categories.forEach(c => run('insert into categories (name, sort_order) values (?,?)', c.name, c.sort_order));
  products.forEach(p => run("insert into products (branch_id, code, name, unit, price, source, category, sort_order, barcode, market) values (null,?,?,?,?,'tong',?,?,?,?)", p.code.toUpperCase(), p.name, p.unit, p.price, p.category, p.sort_order, p.barcode, p.market_price ? 1 : 0));
  const ids = products.map((_, i) => i + 1);
  let k = 0;
  for (const b of [1, 2]) {
    let open = ids.map((_, i) => 20 + i * 3 + b);
    ids.forEach(pid => run('insert into stock (branch_id, product_id, price) values (?,?,?)', b, pid, products[pid - 1].price));
    for (let d = -5; d <= -1; d++) {
      const day = addDays(today, d), ck = Number(run("insert into checks (branch_id, date, status, closed_at) values (?,?,'chot',?)", b, day, day + 'T15:00:00.000Z').lastInsertRowid);
      ids.forEach((pid, i) => { const inn = (k + i) % 3 === 0 ? 10 + i : 0, used = 3 + (k * 7 + i * 5) % 9, act = Math.max(0, open[i] + inn - used), real = open[i] + inn - act;
        run('insert into closes (check_id, branch_id, date, product_id, open_qty, in_qty, huy_qty, actual_qty, used_qty, price) values (?,?,?,?,?,?,0,?,?,?)', ck, b, day, pid, open[i], inn, act, real, products[i].price); open[i] = act; k++; });
    }
    ids.forEach((pid, i) => run('update stock set open_qty = ? where branch_id = ? and product_id = ?', open[i], b, pid));
  }
  run("insert into min_stock (branch_id, product_id, min_qty) select s.branch_id, s.product_id, case when s.product_id % 3 = 0 then 30 else 5 end from stock s where s.product_id <= 6"); // tồn min mẫu: vài hàng đang dưới min
  const own = Number(run("insert into products (branch_id, code, name, unit, price, source, category) values (1, 'SOTQ1', 'Sốt tự pha Q1', 'lít', 45000, 'cn', '')").lastInsertRowid); // hàng chi nhánh tự mua, đang dưới tồn min
  run('insert into stock (branch_id, product_id, open_qty, price) values (1, ?, 3, 45000)', own); run('insert into min_stock (branch_id, product_id, min_qty) values (1, ?, 10)', own);
  run("insert into waste (branch_id, product_id, qty, reason, created_by, created_at) values (1, ?, 1.5, 'Hàng héo, nát do để quá lâu trong tủ mát', 4, ?)", Math.min(5, ids.length), new Date().toISOString());
}
