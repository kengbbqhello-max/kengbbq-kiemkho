# Lịch sử phiên bản KIỂM KHO CN

| Phiên bản | Ngày | Nội dung |
| --- | --- | --- |
| v1 | 2026-12-10 | Trang mới. 4 vai trò (TỔNG chỉ xem, quản lý, leader, nhân viên), tài khoản tạo ở KẺNG BBQ TỔNG. Nhập hàng (tay hoặc quét QR bill có chữ ký, mỗi bill một lần), kiểm kho cuối ngày (nhân viên đếm "mù"), xuất dùng, tồn kho + trị giá theo giá nhập, báo hủy hàng (duyệt + phương án xử lý), sản phẩm đồng bộ từ Kho Tổng. Giá và báo cáo xuất dùng chỉ quản lý/leader/tổng thấy. 7/7 test. Chỉ chạy demo, chưa đưa lên web thật. |
| v2 | 2026-12-10 | Sản phẩm có phân loại (nhóm hàng), thứ tự, mã vạch, cờ giá chợ. Tồn kho, phiếu kiểm kho, sản phẩm chia nhóm và sắp theo phân loại. Kéo toàn bộ sản phẩm + phân loại từ Kho Tổng (chỉ đọc): demo tự đọc, hoặc chạy `node scripts/sync-from-kho.mjs`. 8/8 test. |
| v3 | 2026-12-10 | Báo cáo xuất dùng chỉnh theo từng ngày: chọn Hôm nay, Hôm qua, 7/30 ngày, Tháng này hoặc chọn khoảng ngày bất kỳ; bấm vào một ngày để xem riêng ngày đó. |
| v4 | 2026-12-10 | Quét QR sai chi nhánh báo rõ "SAI CHI NHÁNH: bill xuất cho <chi nhánh X>, không phải <chi nhánh của bạn>". QR không cần tên hàng/đơn vị (Kho Tổng bỏ bớt khi đơn dài). |
| v4 | 2026-12-10 | Mục Sản phẩm có nút "Thêm phân loại" (chỉ quản lý và leader, chỉ trong chi nhánh mình, xóa được khi trống). Sản phẩm chi nhánh tự thêm phải chọn phân loại có sẵn. Sửa nút đầu trang trên điện thoại. 9/9 test. |
| v5 | 2026-12-10 | Đổi giao diện sang màu cam đất chủ đạo, phối be và nâu (thanh bên cam đất, nền be, chữ nâu, nút chính cam đất), cả máy tính và điện thoại. |
| v6 | 2026-12-11 | Tồn min từng sản phẩm (quản lý/leader chỉnh ở mục Sản phẩm, theo chi nhánh). Dưới min thì báo "Cần nhập hàng": gợi ý khi đếm, thông báo ngay sau khi chốt kiểm kho, thẻ ở Tổng quan, cột và nhãn ở Tồn kho. Dashboard tổng (số liệu tiền, tổng chuỗi) chỉ quản lý chuỗi xem; quản lý/leader/nhân viên chi nhánh thấy trạng thái vận hành của chi nhánh mình. 12/12 test. |
| v7 | 2026-12-11 | Menu riêng "Cần nhập hàng": danh sách hàng dưới tồn min, chia hai nhóm "Nhập từ Kho Tổng" và "Chi nhánh tự mua", theo phân loại, có xuất Excel. 13/13 test. |
| v8 | 2026-12-11 | Menu Cần nhập hàng: bỏ cột "Cần nhập thêm", thay bằng ô điền số lượng dự kiến mua. Có nút Lưu, lưu được từng phần (không cần điền đủ), sửa hoặc xóa trắng để bỏ dòng; nhập hàng xong thì dự kiến của mặt hàng đó tự xóa; xuất Excel có cột dự kiến mua. 14/14 test. |

Thay đổi đi kèm: KẺNG BBQ TỔNG v4 (thêm trang KIỂM KHO CN, tab tài khoản có vai trò quản lý/leader/nhân viên). Bản sao trước: keng-tong-v3-backup.

| v6 | 2026-12-10 | Thêm cổng đọc `GET /internal/summary` (chỉ đọc, có khóa SYNC_SECRET) cho Dashboard Tổng: chốt kho, hủy chờ duyệt, giá trị hủy/nhập/xuất dùng/tồn. Không đổi giao diện hay dữ liệu. Code ở `summary.js`. Bản sao trước: keng-kiemkho-v1b-backup. |
| v6 (cập nhật) | 2026-12-11 | `/internal/summary` có thêm bảng "Hàng kiểm tồn hôm nay" (tồn sổ sách, kiểm thực tế, chênh lệch). |
| v6 (cập nhật) | 2026-12-11 | `/internal/summary` có thêm bảng "Hàng cần nhập" (hàng dưới tồn tối thiểu, kèm số đã dự kiến mua), ô "Hàng cần nhập" và cảnh báo. Chỉ đọc. Đã duyệt trên demo. |
| v10 | 2026-12-12 | Mục "Nhập tồn đầu kỳ" (nút trong Tồn kho, quản lý/leader nhập, TỔNG chỉ xem): số lượng + giá vốn theo phân loại (giá trống lấy giá Kho Tổng), lưu từng phần, xuất/nhập Excel, ghi người nhập và giờ nhập. Chỉ dùng được khi chi nhánh chưa chốt kiểm kho lần nào. Trước khi deploy phải chạy `supabase/02-ton-dau-ky.sql`. |
| v11 | 2026-12-12 | Kiểm kho: nhiều người cùng đếm một phiếu. Lưu nháp chỉ gửi ô mình đã đổi (trước đây có thể xóa số người khác vừa lưu), màn đang mở tự cập nhật số của người khác khoảng 10 giây một lần. |
| v12 | 2026-12-12 | Quản lý và leader chi nhánh sửa được: phiếu nhập (sửa/xóa), số đếm ngày đã chốt, tồn đầu kỳ cả sau khi chốt, phiếu hủy (sửa/xóa, cả đã duyệt), giá mặc định riêng cho hàng Kho Tổng. Số liệu tự tính lại, có mục "Lịch sử sửa" (trong Tồn kho). Deploy phải chạy lại `supabase/02-ton-dau-ky.sql` (bản v12). |
| v13 | 2026-12-12 | Nhân viên chỉ còn Nhập hàng, Kiểm kho, Hủy hàng (chặn cả ở máy chủ). Tạo phân loại mới ngay trong form thêm hàng, thêm nút "+ Thêm hàng" trên từng phân loại của chi nhánh. |
| v13 (cập nhật) | 2026-12-17 | `/internal/summary` có thêm bảng "Món xuất dùng nhiều nhất (ước tính bán ra)" (nhập từ Kho, xuất dùng, giá trị) cho Dashboard Tổng, ở cả `summary.js` và `src/cloud/summary.js`. Chỉ đọc. Chưa deploy. |
| v14 | 2026-12-17 | Kiểm kho: quản lý, leader, tổng chốt bù được ngày quên chốt (trong 14 ngày, từ ngày cũ nhất; số nhập/hủy làm sau ngày đó giữ cho hôm nay; ghi lịch sử sửa). Tổng chọn chi nhánh rồi sửa số đã chốt hoặc mở lại phiếu gần nhất. Nhân viên vẫn chỉ đếm hôm nay. Chưa deploy. |
| v15 | 2026-12-25 | Trang Kiểm kho có ô tìm sản phẩm theo tên hoặc mã (gõ không dấu cũng được). Chỉ ẩn/hiện dòng, số đã nhập giữ nguyên. |
| v16 | 2026-12-26 | Kiểm tra tồn thực tế (nút trong Tồn kho): quản lý, leader, tổng nhập số thực tế bất kỳ lúc nào, tồn đổi ngay, chênh lệch so với sổ sách (kèm số NV đếm) ghi riêng, không tính vào xuất dùng; có lịch sử và xuất Excel. Deploy phải chạy `supabase/04-kiem-ton.sql` trước. Đã deploy 2026-12-26. |
