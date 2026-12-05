# Đối chiếu địa chỉ kho trước và sau ánh xạ

Dùng bản sao MongoDB cục bộ đã được phép kiểm đếm. Lệnh kiểm kê chỉ đọc số dư; đổi tên DB trong URI thành tên bản sao của kho.

```powershell
node scripts/audit-rack-locations.mjs 'mongodb://127.0.0.1:27326/warehouse_copy?replicaSet=wireframe' > rack-before.jsonl
```

Thủ kho tra từng mã vị trí và số lượng cơ sở theo lô trong kết quả. Ô EMPTY có thể cấu hình trực tiếp; COUNT_PALLETS cần đếm số pallet thực tế; SPLIT_BY_BATCH cần chia qua phiếu BF03. Vị trí đã xác nhận giữ nguyên ID khi khai kệ/tầng/ô qua danh mục. Kho cũ có nhiều pallet cùng lô phải chia theo số đếm thực tế.

Sau khi ánh xạ, chạy cùng lệnh ra rack-after.jsonl và so dòng tổng cuối của hai file. Đối chiếu chênh lệch với các giao dịch phát sinh trong thời gian kiểm đếm. Hướng dẫn và mẫu kích thước xem [quy cách lưu ô kệ](../08_api/RACK_STORAGE.md).
