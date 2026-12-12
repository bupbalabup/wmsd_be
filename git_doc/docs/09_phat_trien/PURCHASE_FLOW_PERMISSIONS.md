# Quyền mua và bán hàng

> Cập nhật 12/12/2026: bộ seed và các lệnh `npm run seed`, `db:demo`, `db:local:seed`, `db:local:verify`, `db:deploy`, `db:categories` đã bị gỡ (dự án chạy bằng dữ liệu thật). Nội dung dưới đây chỉ còn là lịch sử.


- Nguồn quyết định: người dùng chốt ngày 07/12/2026 trong `PLAN_doi_luong_mua_nhap_hang_2026-12-07.md` (thư mục gốc workspace): D2 chỉ Sales lập RR, D25 Thủ kho không còn xem RR, D16 Owner và Kế toán quản lý PO không tham chiếu RR.
- Quyền đơn bán áp dụng quyết định S13 trong `PLAN_ban_hang_2026-12-08.md` (bản 11).
- Nguồn quyền thực thi là [catalogue quyền cố định](../../../src/config/permissions.js) và [hàm đọc quyền](../../../src/shared/utils/userRole.js).

## Quyền có hiệu lực

Runtime xác định quyền từ mã vai trò đang hoạt động của tài khoản. Năm mã được hỗ trợ là `OWNER`, `ACCOUNTANT`, `WAREHOUSE`, `SALES` và `ADMIN`. Cùng một catalogue áp dụng cho DB đã có dữ liệu và DB mới. Tài khoản còn gắn vai trò ngoài danh sách bị từ chối xác thực.

| Quyền | Cấp cho | Giới hạn liên quan |
|---|---|---|
| `purchase_order:create`, `purchase_order:update` | ACCOUNTANT | Lập và quản lý PO từ RR trong kho được giao |
| `purchase_order:direct` | OWNER, ACCOUNTANT | Phạm vi ghi vẫn áp dụng theo kho và loại PO |
| `replenishment_request:create` | SALES | Tạo nháp hoặc tạo và gửi duyệt trong kho được giao |
| `replenishment_request:update` | SALES | Sửa, gửi và rút RR do mình lập theo điều kiện của từng lệnh |
| `replenishment_request:read` | OWNER, ACCOUNTANT, SALES | Phạm vi đọc áp dụng theo vai trò, kho và người lập |
| `replenishment_request:evaluate` | OWNER, SALES | Kiểm theo phạm vi kho và nguồn nhu cầu |
| `replenishment_request:approve` | OWNER | Duyệt, trả lại, từ chối và hủy RR đã duyệt theo điều kiện của từng lệnh |
| `goods_receipt_inspection:create`, `goods_receipt_inspection:update`, `goods_receipt_inspection:post`, `goods_receipt_inspection:reverse` | WAREHOUSE | Lập phiếu, sửa, hủy nháp, nhập kho và đảo trong kho được giao |
| `sales_order:read` | OWNER, ACCOUNTANT, SALES | SALES chỉ đọc SIMPLE do mình lập |

CLI `npm run seed` khởi tạo dữ liệu mẫu khi DB trống. Các chế độ đồng bộ `roles.permissionIds` đã được gỡ. Kiểm tra quyền sau khi đăng nhập lại bằng tài khoản của từng vai trò. API danh sách đơn bán trả 403 với Warehouse.

## Lịch sử kiểm chứng của script cũ

07/12/2026, trên DB cục bộ dùng một lần `wmsd_purchase_perm_check_261207` (đã xóa sau khi chạy), MongoDB `localhost:27017`:

- `--dry-run` báo 1 quyền tạo mới, 2 lượt cấp, 4 lượt thu hồi và không ghi gì.
- Chạy thật: WAREHOUSE không còn quyền RR nào; OWNER và ACCOUNTANT có `purchase_order:direct`; SALES và role tùy biến không đổi.
- Chạy lần hai: không có thay đổi.

08/12/2026, trên DB demo cục bộ `wmsd_demo_tile_shop_v9` (`localhost:27017`, replica set `rs0`), đặt `MONGODB_URI` trỏ tới DB này khi chạy `src/seeds/run.js --purchase-flow-only`:

- `--dry-run`: tạo `purchase_order:direct`; `ACCOUNTANT`, `OWNER` += `purchase_order:direct`; `WAREHOUSE` -= `replenishment_request:read/create/update/evaluate`.
- Chạy thật: đúng các thay đổi trên. Chạy lại `--dry-run`: `created`, `granted`, `revoked` đều rỗng.

Chưa chạy trên DB remote.

Ngày 09/12/2026, kiểm phần thu hồi quyền đơn bán trên DB tạm cục bộ `wmsd_api_test_phase4_<id>` trong replica set `rs0`. Xem trước liệt kê quyền cần thu hồi và giữ nguyên dữ liệu. Chạy thật thu hồi đúng quyền của WAREHOUSE. Owner, Accountant, Sales và role tùy chỉnh vẫn có quyền đọc. Chạy lại ở chế độ xem trước trả ba mảng rỗng và API chi tiết trả 403 với tài khoản kho. DB thử đã được xóa.

Ngày 09/12/2026, đồng bộ trên `wmsd_demo_tile_shop_v9` (`localhost:27017`, replica set `rs0`). Lệnh chỉ thu hồi `sales_order:read` của WAREHOUSE. Xem trước sau khi chạy trả ba mảng rỗng. Đối chiếu trước và sau lệnh seed vẫn có 25 tài khoản, 62 đơn bán, 77 đơn mua, 108 yêu cầu mua, 156 phiếu nhập và 664 bản ghi tồn. Seed riêng trên DB trống xác nhận quyền đọc đơn bán thuộc chủ cửa hàng, kế toán và Sales.

Lượt UI đầu sau đó trỏ nhầm vào DB đích và tạo đơn thử `ĐBH-KD-261209-000001`. Đã hủy riêng đơn thử và nhả đủ 4 viên. DB giữ bản ghi đã hủy để truy vết. Lượt UI xác nhận kết quả chạy trên DB thử riêng.

## Quyền PO độc lập

Owner và Accountant nhận các quyền đọc PO, đọc nhà cung cấp và lập PO độc lập từ catalogue. Phạm vi kho của tài khoản vẫn được kiểm khi ghi.

`purchase_order:approve_exception` còn trong danh mục phân quyền. API chốt thiếu và API ghi bằng chứng áp dụng quyền quản lý theo loại PO. [Ma trận quyền theo loại PO](../08_api/NATIVE_MODEL_RUNTIME.md#mua-và-nhập)

### Trình tự trước triển khai PO độc lập

1. Kiểm tra các tài khoản triển khai đã gắn với vai trò cố định hợp lệ. Đối chiếu kho gán cho Owner và Accountant thực hiện PO độc lập.
2. Trong `mongosh` của mỗi database đích, kiểm số PO hiện có thiếu mọi liên kết RR.

   ```javascript
   const purchaseOrdersWithoutRr = {
     replenishmentRequestId: { $exists: false },
     "sources.subjectCollection": { $ne: "replenishment_requests" },
     "items.requestItemId": { $exists: false },
     "items.sources.subjectCollection": { $ne: "replenishment_requests" }
   };
   db.purchase_orders.countDocuments(purchaseOrdersWithoutRr);
   ```

   Nếu kết quả lớn hơn 0, liệt kê `documentNo` và `workflowStatus` theo bộ lọc rồi xác nhận với người phụ trách nghiệp vụ PO nào được xem là độc lập và PO nào cần hủy. BE phân loại PO thiếu mọi liên kết RR là `DIRECT`.

3. Sau khi đưa BE vào sử dụng, kiểm tra Owner thấy giá trên PO và có thể lập PO độc lập. Danh sách và chi tiết PO tiếp tục yêu cầu quyền đọc riêng. [Hợp đồng API PO](../08_api/NATIVE_MODEL_RUNTIME.md#mua-và-nhập)

Truy vấn phân loại đã được kiểm trên MongoDB cục bộ với dữ liệu thử. Các bước trên áp dụng cho từng database đích khi triển khai.

## Dọn dữ liệu trước khi chuyển luồng nhập

Chạy script trên đúng database MongoDB replica set trước khi đưa BE mới vào sử dụng. Chọn khoảng triển khai mà client cũ đã dừng tạo và chốt phiếu nhập. BE mới dựa vào kết quả dọn dữ liệu để xử lý phiếu nháp.

| Bước | Dữ liệu | Xử lý |
|---|---|---|
| 1 | RR `DRAFT` hoặc `SUBMITTED` do người đang thuộc vai trò kho lập | Hủy RR. |
| 2 | GR mua hàng nháp sinh từ luồng kiểm cũ | Hủy GR. Các GR gắn `custodyDecisionId` tiếp tục xử lý qua module giữ hộ. |
| 3 | CRCV nháp nguồn INS, chủ hàng `SUPPLIER` | Hủy CRCV. |
| 4 | INS nháp có dòng khác `GOOD` hoặc `ACCEPT` | Hủy INS và ARR. |
| 5 | INS nháp cho PO đã hết trạng thái nhận | Hủy INS và ARR. |
| 6 | INS nháp còn nhận được và toàn dòng `GOOD` / `ACCEPT` | Đồng bộ nguyên/lẻ trên INS và ARR, xóa vị trí tiếp nhận trên dòng nháp. |
| 7 | INS đã chốt và chưa có GR hoặc CRCV ảnh hưởng tồn | Hủy INS và ARR. Kho dùng danh sách mã INS, PO, kho và số giao để xác định các lần giao cần lập phiếu lại. |
| 8 | INS đã chốt có GR hoặc CRCV từng ảnh hưởng tồn | Liệt kê giữ nguyên, đánh dấu dòng giữ hộ/từ chối và tham chiếu phiếu bị thay thế nếu có. |

Hủy chuyển trạng thái sang `CANCELLED` và giữ nguyên mã chứng từ. Script tăng phiên bản bản ghi đã đổi, ghi actor, lý do hủy `Đổi quy trình 07/12/2026` và audit `MIGRATE_PURCHASE_FLOW_2026_12_07`. Mỗi nhóm của một PO được cập nhật trong một transaction và PO tăng phiên bản một lần. Số dư và giao dịch tồn được bảo toàn.

1. Đặt `MONGODB_URI` trỏ tới replica set của database cần xử lý. Từ thư mục `be`, chạy chế độ xem trước. Mặc định cũng chỉ đọc.

   ```bash
   node src/migrations/purchase-flow-2026-12-07.js --dry-run
   ```

2. Xem `database`, `steps` và `pending`. Sao lưu các hồ sơ trong danh sách và xác nhận phạm vi xử lý. Chạy lệnh ghi với ObjectId của tài khoản hệ thống đang hoạt động sau khi duyệt danh sách.

   ```bash
   node src/migrations/purchase-flow-2026-12-07.js --apply --actor-id <system-user-id>
   ```

3. Đối chiếu số bản ghi đã đổi, số PO được tăng phiên bản và số bỏ qua. Triển khai BE và FE cùng đợt. Kiểm tra ngay sau khi chuyển luồng.

   ```bash
   node src/migrations/purchase-flow-2026-12-07.js --check
   ```

   `--check` chỉ đọc và thoát mã 1 nếu còn bản ghi chờ xử lý. Kiểm tra bản ghi phát sinh, chạy lại `--apply` khi phạm vi đã được duyệt và chạy `--check` đến khi `pending = 0`. Bước 8 có thể vẫn có mục giữ nguyên. Khôi phục dữ liệu đã hủy cần đối chiếu phiên bản hiện tại với bản sao trước khi phục hồi.

Kiểm chứng trên MongoDB cục bộ `127.0.0.1:27017`, replica set `rs0`, bằng DB tạm `wmsd_api_test_purchase_flow_<id>`. Ca `P01-09` và `P04-12` kiểm danh sách xem trước, ghi thật, chạy lại, trạng thái `--check`, bảo toàn tồn và nhập phiếu đã chuẩn hóa. Database thử được xóa sau kiểm tra.
