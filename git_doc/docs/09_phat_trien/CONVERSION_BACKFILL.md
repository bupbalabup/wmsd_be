# Backfill cấu hình Conversion

Để siết ràng buộc và chỉ bù diện tích còn thiếu, xem [triển khai Atlas](ATLAS_DEPLOYMENT.md).

Chạy từ checkout BE trên đúng MongoDB replica set. Trước khi chuyển sang BE mới, tạm dừng các tiến trình ghi sản phẩm, lô, UOM và hệ số. Đặt `MONGODB_URI` trỏ rõ tên DB rồi chạy:

```powershell
node scripts/backfill-conversions.mjs --dry-run <database>
node scripts/backfill-conversions.mjs --apply <database>
node scripts/backfill-conversions.mjs --dry-run <database>
```

Kiểm tra danh sách cần đối chiếu ở lần dry-run đầu. Lần apply tạo unique index rồi ghi dữ liệu trong transaction. Lần dry-run sau phải có `pending: 0`. Điền các hệ số được xác minh còn thiếu trước khi mở các luồng dùng đơn vị đó.

- Hệ số hộp lấy từ lô đã xác minh. Chỉ sử dụng mã trong bộ hằng hiện hành.
- Diện tích lấy từ `AREA_UNITS`. Hệ số Mét vuông bằng 1000000 chia tích dài và rộng theo mm, làm tròn HALF_UP đến 12 chữ số thập phân.
- Cấu hình cũ đọc từ `OperationRecord` thuộc sản phẩm. Nếu cùng phạm vi có nhiều hệ số khác nhau, báo để xác minh. Nếu chỉ có một hệ số, dùng thời điểm hoàn tất thao tác vì nhật ký cũ không lưu ngày hiệu lực gốc và báo lại lựa chọn này. Bản ghi đã tồn tại được giữ nguyên.
- Chỉ ghi quy đổi. Không tạo lại collection uoms.
