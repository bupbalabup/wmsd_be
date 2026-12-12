# Lịch sử triển khai v7 — 06/11/2026

> Cập nhật 12/12/2026: bộ seed và các lệnh `npm run seed`, `db:demo`, `db:local:seed`, `db:local:verify`, `db:deploy`, `db:categories` đã bị gỡ (dự án chạy bằng dữ liệu thật). Nội dung dưới đây chỉ còn là lịch sử.


**Bản hiện hành là [v8 có category](CATEGORIES_V8.md): 59 collection/638 bản ghi.** Các số liệu và lệnh v7 dưới đây được giữ theo mốc trước; không dùng chúng làm trạng thái hiện tại.

Theo yêu cầu trực tiếp của người dùng, đã tạo database **wmsd_database** trên cluster **bmm-dev.xp3xmga.mongodb.net**. Đích trước khi ghi không có collection. Không lưu URI có mật khẩu trong mã nguồn, tài liệu hoặc báo cáo.

## Dữ liệu đã đưa lên

Nguồn local: `mongodb://localhost:27017/wmsd_demo_tile_shop_v7`.

| Nội dung | Kết quả |
|---|---|
| Collection / bản ghi cấp bảng | 58 / 633 |
| Sản phẩm / lô | 18 sản phẩm gạch / 39 lô |
| Số dư / giao dịch tồn / biến động nhúng | 51 / 32 / 70 |
| Hồ sơ nghiệp vụ / dòng nhúng / hóa đơn | 81 / 115 / 1 |
| Đối chiếu local với Atlas | Khớp toàn bộ dữ liệu BSON qua SHA-256, kiểm lại schema, liên kết, tồn, hạn mức, sức chứa và hóa đơn |
| Index | Đã tạo và kiểm tra với schema hiện hành |

[Báo cáo triển khai](../../outputs/wmsd_database_deployed_2026-11-06.json) · [Lần xác minh độc lập sau triển khai](../../outputs/wmsd_database_verified_2026-11-06.json).

## Làm sạch nguồn local

Hai sản phẩm mẫu lavabo và bồn cầu đã bị xóa khỏi v6 trước lượt này nhưng các bản ghi phụ thuộc vẫn còn. Người dùng chọn **chỉ giữ gạch, bỏ dữ liệu thiết bị vệ sinh liên quan**. Bản v7 sao từ dữ liệu đang có của v6, loại 4 lô, 4 số dư, 4 điểm tồn, 4 ô, 1 phiếu tồn đầu, 1 giao dịch tồn chứa 4 biến động và 1 NCC thiết bị vệ sinh. Không xóa thêm hai sản phẩm vì chúng đã không còn. Đổi tên kho mẫu thứ ba thành kho gạch dự phòng, giữ ID/kích thước và để trống hàng; đây là nhãn mô phỏng, không thay đổi dữ kiện khảo sát thực tế.

Đã chặn nếu chứng từ/giao dịch trộn hàng gạch và hàng bị loại; kiểm không còn ID tham chiếu bản ghi bị loại, sau đó chạy toàn bộ kiểm tra nghiệp vụ trước khi ghi bản mới. Các ID và dữ liệu khác giữ nguyên. Hash đọc lại v6 chứng minh nguồn không bị sửa. [Báo cáo làm sạch](../../outputs/tile_only_v7_local_2026-11-06.json). Code seed v7 cho máy khác cũng chỉ tạo hàng gạch; ID fixture có thể khác bản sao giữ ID từ v6 này.

## Mở trong Compass

Dùng kết nối Atlas được cấp riêng, chọn **wmsd_database** và Refresh Databases. Không dùng URI localhost để tìm database cloud. Local vẫn có bản v7 và các bản cũ để truy vết.

## Công cụ triển khai

`scripts/deploy-reviewed-db.mjs` nhận bí mật từ biến môi trường `MONGODB_TARGET_URI`; không đọc URI cloud từ `.env` ứng dụng. Thiết lập biến đó bằng cơ chế bí mật của máy, rồi chạy:

```powershell
# Xem trước, không ghi
npm run db:deploy -- --source wmsd_demo_tile_shop_v7 --target wmsd_database
# Triển khai nếu đích rỗng
npm run db:deploy -- --apply --source wmsd_demo_tile_shop_v7 --target wmsd_database
# Chỉ kiểm lại
npm run db:deploy -- --verify --source wmsd_demo_tile_shop_v7 --target wmsd_database
```

Nguồn phải là DB demo trên loopback. Đích được giới hạn đúng tên đã duyệt. Chỉ tạo khi đích rỗng; nếu đã có dữ liệu giống hệt thì xác minh thay vì chèn lại; nếu khác thì dừng, không merge/ghi đè. Tạo index trước, chèn trong một transaction trên Atlas, đọc lại và so sánh. Báo cáo chỉ chứa số lượng, hash và kết quả kiểm; lỗi không in URI hay thông báo driver chứa bí mật. Không tự gửi email từ fixture.

## Model theo từng file

Đây là bằng chứng Atlas trước đồng bộ runtime. Runtime hiện hành khai báo 59 collection `src/models/*.model.js` và 96 schema nhúng `src/models/*.schema.js`; `registry-entries.js` nạp chúng cho một registry. Ba thư mục model cũ không còn tồn tại. [Bản đồ từng file](../../MODEL_MAP.md) · [Hợp đồng runtime](../08_api/NATIVE_MODEL_RUNTIME.md).

Đối chiếu trước/sau tách file cho thấy không đổi metadata field/type/default/required/ref/index và không đổi dữ liệu BSON sau serialize. [Báo cáo tách model](../../outputs/model_files_split_2026-11-06.json).

## Giới hạn triển khai

Đã đưa dữ liệu test lên DB được chỉ định; **chưa chuyển các service/API legacy và chưa đổi kết nối ứng dụng**. Việc đổi model không tự chuyển query, quyền, DTO hoặc transaction của API. D07/D08 còn chờ xác minh nghiệp vụ như trước. DB/model/seed/deploy có 52 test đạt. Lần chạy toàn bộ test dự án còn 10 lỗi ở legacy: 9 lỗi import thiếu `src/shared/utils/domain.js`, 1 lỗi fixture legacy thiếu loại `INTERNAL_TRANSFER_REQUIREMENT`; 13 test bỏ qua và 114 đạt tại mốc chạy trước cập nhật seed v7. Không coi đó là kết quả kiểm API đã port.


## Kiểm tra và triển khai ràng buộc đơn vị (13/12/2026)

Đặt MONGODB_URI trỏ đúng DB. Chạy từ backend. Không ghi khi không có --apply.

```powershell
node scripts/harden-unit-catalogue.mjs --database=wmsd_database
node scripts/harden-unit-catalogue.mjs --database=wmsd_database --allow-remote --apply
node scripts/harden-unit-catalogue.mjs --database=wmsd_database
```

Đã diễn tập trên replica set local `wmsd_migration_test_harden` với --database=wmsd_migration_test_harden --apply. Chỉ áp dụng khi blockers rỗng. DDL chạy từng bước, từng hệ số mới ghi trong giao dịch riêng. Nếu dừng giữa chừng, kiểm tra lại bằng preview trước khi chạy tiếp. Không thay validator có nội dung khác. Chỉ gỡ `opening_stock_file_import_once` khi khớp cả tên, khóa, tính duy nhất và điều kiện. Sau triển khai, danh sách indexes, validators, area phải rỗng và removeObsoleteFileIndex phải false.

Đã thêm 23 index từ schema và 1 unique index chỉ áp dụng khi kho hoạt động, bật validator strict/error trên products và conversions, bù 2 quy đổi diện tích. Dữ liệu có sẵn không được tự động sửa khi bật validator. Hai sản phẩm cũ thiếu khối lượng phải được cập nhật bằng số đo đã xác minh, kể cả trước các lệnh tăng stockLockSeq. Không gán người tạo cho quy đổi tự sinh bằng migration.
