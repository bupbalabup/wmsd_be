# Module Sales Orders

Module quản lý đơn bán (`sales_orders`) theo một luồng nghiệp vụ thống nhất: nháp (`DRAFT`), kiểm tra khả dụng, xác nhận cam kết (`CONFIRMED`), mở lại nháp, lập phiếu xuất trực tiếp (`DIRECT`), đóng thiếu (`COMPLETED`) và hủy (`CANCELLED`).

Cấu trúc 7 file:
- `sales-order.routes.js`: đăng ký route, middleware quyền và validation.
- `sales-order.controller.js`: đọc request đã validate, kiểm chủ sở hữu trước khi parse body sửa/hủy, gọi service và trả response.
- `sales-order.validation.js`: schema Zod riêng của module đơn bán.
- `sales-order.access.js`: phạm vi đọc và kiểm quyền chủ đơn cho SO, RR và phiếu xuất.
- `sales-order.service.js`: tạo/sửa nháp, kiểm khả dụng, xác nhận, đưa về nháp, đóng thiếu và hủy.
- `sales-order.read.service.js`: danh sách, chi tiết, tiến độ giao/tồn và liên kết RR/phiếu xuất.

Xem tài liệu hợp đồng API chính tại [tài liệu chính](../../../git_doc/docs/08_api/sales-orders/README.md) và [hướng dẫn dự án](../../../git_doc/PROJECT_GUIDE.md).
