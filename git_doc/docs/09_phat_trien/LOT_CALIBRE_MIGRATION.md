# Bỏ calibre khỏi lô trên MongoDB

Chạy theo thứ tự phát hành cặp FE/BE, dry-run, backup EJSON, apply rồi đối chiếu. Nếu cần hoàn tác sau apply, khôi phục trường từ backup trước khi phát hành lại bản C7. Mọi thao tác ghi trong đợt diễn tập dùng DB bản sao trên MongoDB local replica set.

| Dữ liệu | Sau apply | Sau rollback |
| --- | --- | --- |
| `product_batches.calibre` | Gỡ khóa trên từng lô đã sao lưu, gồm giá trị null và chuỗi trống. | Khôi phục giá trị BSON theo `_id` khi lô còn tồn tại và đang thiếu khóa. |
| Các trường khác và tham chiếu | Giữ `_id`, mã lô, Tone, xác minh, quy cách, `updatedAt`, quy đổi, `lotId` và `batchId`. | Tiếp tục dùng dữ liệu hiện có. |
| `requiredCalibre` cấp dòng chứng từ, hồ sơ audit và fixture lịch sử | Giữ theo dữ liệu gốc. | Giữ theo dữ liệu gốc. |

## Điều kiện phát hành

1. Người vận hành ghi SHA hoặc tag của cặp C7 đã đóng gói và kiểm khả năng triển khai lại. Các commit chứa C7 trong checkout phát triển là BE `a8b4e01` và FE `74ffa5b`. Việc đóng gói và kiểm triển khai lại cặp này còn chờ môi trường phát hành.
2. Phát hành đồng bộ FE và BE bỏ trường. Kiểm tạo/sửa lô, chọn lô khi kiểm hàng và nhập mẫu Excel trên bản sao còn `calibre`. Kể từ cặp phiên bản này, GET/POST/PUT lô gửi khóa cũ nhận HTTP 400.
3. Apply sau khi mọi tiến trình phục vụ đã dùng phiên bản mới. Ứng dụng đọc được DB còn trường cũ trong giai đoạn xác nhận trước apply.

## Diễn tập trên local

Chạy từ thư mục BE. Dùng MongoDB replica set và một DB bản sao có collection `product_batches`. Ví dụ dưới đây đặt tên bản sao là `wmsd_calibre_rehearsal`. Dùng thư mục ngoài Git để giữ backup và báo cáo.

1. **Chỉ đọc.** Kiểm tra tên DB, UUID collection, tổng số lô, số lô còn khóa và validator trong báo cáo.

   ```powershell
   $migrationDb = 'wmsd_calibre_rehearsal'
   $env:MONGODB_URI = "mongodb://127.0.0.1:27017/${migrationDb}?replicaSet=rs0&directConnection=true"
   $reportDir = Join-Path ([System.IO.Path]::GetTempPath()) ("wmsd-lot-calibre-" + [guid]::NewGuid())
   New-Item -ItemType Directory -Path $reportDir | Out-Null
   $backupFile = Join-Path $reportDir 'product-batches-calibre.ejson'
   node scripts/migrate-lot-calibre.mjs --database $migrationDb
   ```

2. **Sao lưu.** Xuất `_id` và `calibre` ở dạng EJSON canonical. CLI mở lại file để kiểm số bản ghi, checksum và định danh đích.

   ```powershell
   node scripts/migrate-lot-calibre.mjs --database $migrationDb --backup $backupFile
   ```

3. **Ghi DB bản sao.** Apply với file đã kiểm. CLI xác nhận mọi giá trị hiện còn có mặt trong backup rồi chạy `$unset` trong transaction. Khi phục hồi một lần apply dở, dùng lại backup ban đầu để giữ nguồn rollback cho cả những lô đã được xử lý.

   ```powershell
   node scripts/migrate-lot-calibre.mjs --apply --database $migrationDb --backup $backupFile |
     Tee-Object -FilePath (Join-Path $reportDir 'apply.json')
   ```

4. **Chỉ đọc.** Chạy lại dry-run. `withCalibre` phải bằng 0. Đối chiếu tổng số lô, `updatedAt`, mẫu quy cách và tham chiếu chứng từ/tồn với bản sao trước apply. Chạy lại apply với cùng backup cho `modified: 0`.

   ```powershell
   node scripts/migrate-lot-calibre.mjs --database $migrationDb
   ```

5. **Rollback trên DB bản sao.** Dùng backup đúng định danh. `missingIds` liệt kê lô đã mất. `changedValueIds` liệt kê lô đang có giá trị khác backup. `matchingValueIds` liệt kê lô đã có đúng giá trị sao lưu. Đối chiếu số bản ghi phục hồi và kiểu BSON với backup.

   ```powershell
   node scripts/migrate-lot-calibre.mjs --rollback --database $migrationDb --backup $backupFile |
     Tee-Object -FilePath (Join-Path $reportDir 'rollback.json')
   ```

## Kết quả và xử lý lỗi

Diễn tập tự động đã chạy CLI với MongoDB local `rs0` trên hai DB tạm. Ca thử gồm chuỗi, null, chuỗi trống, lô thiếu khóa và BSON Int32. Apply và rollback đã được chạy lặp. Kịch bản bổ sung kiểm backup hỏng, sai DB, giá trị thay đổi sau backup, tiếp tục sau apply dở, lô đã xóa và lô mới. Test đối chiếu nguyên trạng các trường còn lại và các bản ghi tham chiếu.

- Khi thấy `Backup does not match the target database and collection`, kiểm lại DB, địa chỉ cụm và UUID collection trước khi dùng file bắt nguồn từ chính collection đó.
- Khi thấy `Backup row count or checksum does not match`, dùng bản EJSON đã kiểm toàn vẹn.
- Khi thấy `has a calibre value outside the backup`, đối chiếu bản ghi báo lỗi và các tiến trình còn ghi trường cũ. Giữ file backup ban đầu để có thể khôi phục các lô đã xử lý.

Kết thúc đợt phát hành khi bản FE/BE mới đã được kiểm, `withCalibre` bằng 0 trên DB đích và người vận hành đã lưu backup cùng báo cáo theo thời hạn đã chốt.
