# KIỂM KHO CN (Kẻng BBQ) v1

Web nhánh của KẺNG BBQ TỔNG: kiểm xuất nhập tồn tại từng chi nhánh.

```
npm run demo     # http://localhost:3501 (tài khoản demo hiện trên trang đăng nhập, mật khẩu demo1234)
SYNC_SECRET=<chuoi-bi-mat> npm start   # http://localhost:3511, dữ liệu ở data/kiemkho.db
npm test
```

## Quyền
- **TỔNG** (quanly, không gắn chi nhánh): xem mọi chi nhánh, không thao tác.
- **Quản lý, Leader** (gắn chi nhánh): thêm hàng, đặt giá, xem giá, báo cáo xuất dùng, duyệt hủy, mở lại phiếu kiểm.
- **Nhân viên**: nhập hàng (tay/QR), kiểm kho, báo hủy. Không thấy giá, sổ sách tồn đầu, xuất dùng.

## Đồng bộ với Kho Tổng (chưa nối, Kho Tổng chưa được sửa)
Cả hai cổng cần header `X-Sync-Secret` = `SYNC_SECRET`.
- `POST /internal/products` `{ categories: [{ name, sort_order }], products: [{ code, name, unit, price, category, sort_order, barcode, market_price, active? }] }` — Kho Tổng đẩy danh sách hàng (theo mã). Hàng trên bill QR chưa có cũng tự được thêm.
- **QR bill**: nội dung mã QR là JSON `{ code, branch_id, date, items: [{ code, name, unit, qty, price }], sig }`, trong đó
  `sig = HMAC-SHA256(SYNC_SECRET, [code, branch_id, date, ...items.map(i => `${i.code}:${i.qty}:${i.price}`)].join('|'))` (hex). `price` là giá bán của Kho Tổng = giá nhập của chi nhánh. Mỗi mã bill chỉ nhập một lần. `name`/`unit` có thể bỏ (Kho Tổng bỏ khi đơn dài, hàng lấy tên theo mã đã đồng bộ). Kho Tổng v15 đã in QR này trên phiếu giao hàng (khách ↔ chi nhánh nối bằng `users.kk_branch_id`, khóa SYNC_SECRET đặt ở cả hai nơi).

## Kéo sản phẩm từ Kho Tổng
`node scripts/sync-from-kho.mjs` đọc database Kho Tổng (chỉ đọc, đường dẫn mặc định ../quan-ly-cua-hang/data/cuahang.db, đổi bằng KHO_DB) rồi đẩy sang KIỂM KHO CN (KK_URL, SYNC_SECRET). Bản demo tự đọc khi khởi động.

## Phiếu giao từ Kho Tổng (demo, chờ duyệt deploy)
- Nhập hàng hiện "Phiếu giao đang chờ nhận" lấy từ Kho Tổng (`GET /internal/bills`, địa chỉ `KHO_URL`, khóa `SYNC_SECRET`). Nhận đúng số thì nhập kho ngay.
- Sửa số khác phiếu: chờ quản lý/leader xác nhận (bảng `kk_bill_diffs`, `supabase/03-bao-lech.sql`), xác nhận xong gửi Kho Tổng (`POST /internal/lech`) rồi mới nhập kho số thực nhận.
- Quét QR: máy không có BarcodeDetector (iPhone) dùng zxing WASM trong `public/vendor`; thêm chụp ảnh phiếu.
