# WMSD · Backend

Hệ thống quản lý kho gạch Tân Thương Tile. Backend dùng Node.js, Express và Mongoose. Mọi nghiệp vụ làm thay đổi tồn kho đều cần được kiểm tra ở dịch vụ phía máy chủ.

## Bắt đầu từ nghiệp vụ

- [Sáu quy trình chính](git_doc/README.md) bám theo bảy sơ đồ trong Report 1. Chín mục hỗ trợ giải thích điều kiện, nghiệp vụ liên quan và cách đối chiếu với code.
- [Tra mã UC](git_doc/USE_CASES.md) để tìm luồng tương ứng.
- [Quy tắc chung và cách đọc API](git_doc/PROJECT_GUIDE.md) giải thích chứng từ, phiên bản và giao dịch.
- [Dữ liệu](git_doc/MODEL_MAP.md) liên kết từng collection với model đang dùng.

## Chạy tại máy cá nhân

1. Cài các phụ thuộc theo [package.json](package.json) và lockfile của dự án. Nếu dùng npm, chạy `npm ci` khi thiết lập mới.
2. Tạo cấu hình cục bộ từ [.env.example](.env.example) nếu chưa có. Đặt PORT, MONGODB_URI, JWT_SECRET và REFRESH_TOKEN_SECRET cho môi trường riêng. API không khởi động khi thiếu hai khóa này. Trình duyệt chỉ được gọi API từ APP_URL và các địa chỉ trong CORS_ORIGINS. Ngoài môi trường production, localhost luôn được chấp nhận. Dùng MongoDB replica set cho các nghiệp vụ có giao dịch. Không dùng dữ liệu thật cho test. Khi chạy backend Node, `MONGODB_URI_LOCAL` có giá trị sẽ được ưu tiên, còn `MONGODB_URI` dùng khi chưa đặt biến local. Backend chỉ mở cổng sau khi kết nối MongoDB thành công.
3. Chạy `npm run dev`. Nếu tất cả máy chủ Atlas đều hết thời gian chờ kết nối mạng, chế độ phát triển sẽ đợi 10 giây rồi thử lại. Kiểm tra kết nối tới cổng 27017 và quyền truy cập của IP hiện tại trên Atlas nếu lỗi lặp lại. API đi qua [/api](src/app.js). Từ [danh sách route](src/routes.js), tìm module, controller và service. Cấu hình VITE_API_URL của FE trỏ tới đường dẫn API này.
4. Kiểm tra tài liệu bằng `npm run docs:check`. Ví dụ kiểm tra chuyển vị trí bằng `node --test test/unit/location-movements/location-movement.test.js`. Xem [hướng dẫn agent](AGENTS.md) để phân biệt cấp kiểm thử.

Khi có cả hai repo, chạy `npm run docs:check -- --frontend ../../FE/NameUi` từ thư mục backend để kiểm tra thêm hướng dẫn chung, liên kết và đường dẫn màn hình FE.
