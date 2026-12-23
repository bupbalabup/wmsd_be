# Nhận hàng mua và đảo phiếu

[Danh sách nghiệp vụ](../README.md) · [Bảng UC](../USE_CASES.md) · UC-16–UC-17, UC-35–UC-39

**Mục tiêu.** Warehouse Staff tiếp nhận đúng số lượng nhà cung cấp giao theo từng đợt. Store Owner và người có quyền tra cứu tiến độ theo đơn mua.

**Phạm vi.** Chi tiết [Hình 4a và 4b, bước 7–8](04-mua-hang.md). Sau khi ghi sổ, tiếp tục [bước 9](07-cat-hang.md). Đảo phiếu là cách xử lý sai sót sau ghi sổ.

## Cách xử lý

1. Mở PO đang nhận được hàng. Xem số đã đặt, đã ghi sổ, phần đã đóng và nháp liên quan. Chọn đúng dòng sản phẩm.
2. Nhập lượng thực nhận, đơn vị, lô và kết quả kiểm tra. Khi tạo lô mới trên phiếu nhập mua, số đơn vị gốc mỗi thùng (`piecesPerCarton`) được điền sẵn theo lô đã xác minh gần nhất của sản phẩm, còn kích thước hộp tự tính theo kích thước một đơn vị gốc; nhân viên kho đối chiếu bao bì thực nhận và có thể sửa trước khi lưu. Lưu nháp để đối chiếu hoặc sửa trước khi ghi sổ.
3. Ghi sổ phần được chấp nhận. Hệ thống ghi giao dịch nhập, tăng tồn tại ô STAGING mặc định đúng lượng thực nhận, cập nhật tiến độ PO và tạo việc cất hàng đủ điều kiện. Từ lúc này hàng đã thuộc tồn kho của kho nhận, được tính vào lượng bán được và có thể xuất ngay. Chi tiết phiếu hiển thị ô tập kết đã được ghi tăng.
4. Mở [lệnh cất hàng](07-cat-hang.md) để đưa hàng lên kệ. Nếu còn thiếu, tiếp tục nhận bằng phiếu mới hoặc xử lý đóng thiếu trên PO.

## Quy tắc nghiệp vụ

- **NM-01.** So sánh trên cùng đơn vị gốc. Kiểm tra số còn nhận của từng dòng, kể cả phần đang được nháp khác sử dụng. Không dùng tổng của cả đơn để bù cho dòng nhận vượt.
- **NM-02.** Phiếu nháp có thể sửa hoặc hủy kèm lý do. Phiếu đã ghi sổ cần nghiệp vụ đảo khi đủ điều kiện. Không sửa đè giao dịch cũ.
- **NM-03.** Hệ thống chọn STAGING hoạt động có mã đứng đầu trong kho nhận. Người nhận không phải chọn ô lưu trữ. Việc nhập không yêu cầu tính trước tổng chỗ trống của cả kho.
- **NM-04.** Nhận một phần để PO ở PARTIAL. Nhận đủ kết thúc bằng COMPLETED. Có phần đã đóng thiếu thì khi xử lý hết đơn sẽ là CLOSED.
- **NM-05.** Kiểm tra giao dịch gốc và mọi phụ thuộc trước khi đảo. Nếu hàng đã được dùng, kiểm kê hoặc giữ cho việc khác, xử lý phụ thuộc trước. Đảo thành công lưu liên kết gốc, cập nhật tiến độ và hủy việc cất chưa dùng nếu đủ điều kiện. Nếu đảo phiếu làm thiếu hàng cho yêu cầu đã xác nhận, hệ thống gửi [thông báo hụt hàng cho Sales Staff](09-ban-hang.md#thông-báo-hụt-hàng).
- **NM-06.** Hàng nhận giữ hộ nhà cung cấp có chủ sở hữu riêng. Việc kiểm tra lại, quyết định và xuất trả hoặc tiếp nhận phải dùng đúng chứng từ giữ hộ. Không cộng vào lượng bán được của cửa hàng.
- **NM-07.** Giao dịch nhập chỉ có ô đích, không có ô nguồn, nên tổng tồn kho tăng đúng lượng thực nhận. Chi tiết phiếu đã ghi sổ trả `destinationLocationCode`, `destinationLocationName` và `destinationLocationType` cho từng dòng. Cất hàng sau đó chỉ chuyển ô, không tăng thêm tồn. Lượng bán được tính theo [TON-01](03-ton-kho.md).

## Tác động tồn kho

Đặt 50 hộp, thực nhận 30 và cất 20. Khi không có biến động khác, PO còn thiếu 20 hộp, staging còn 10 hộp và kệ tăng 20 hộp. Cất hàng không tăng thêm tổng tồn.

## Tìm phiếu nhập kho (UC-16)

Trên trang **Phiếu nhập kho**, dùng chung một ô để tìm theo số phiếu, mã tham chiếu, mã sản phẩm hoặc tên sản phẩm. Với phiếu nhập mua, có thể nhập mã đơn mua hoặc số chứng từ giao hàng để tra cả nháp và phiếu đã ghi sổ. Với hàng khách trả, dùng mã đơn trả. Có thể gõ tên sản phẩm không dấu.

Trang gửi từ khóa qua `q` của `GET /goods-receipts` cùng `includePurchaseDrafts=true`. Hệ thống đối chiếu sản phẩm trên từng dòng phiếu, kể cả tên lưu khi lập phiếu. Kết quả tuân theo quyền xem, kho, loại phiếu, tháng lập và trạng thái trước khi đếm và phân trang.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/receipts`, `/receipts/purchase/create`, `/receipts/purchase/:id`.

[goods-inspection.service.js](../../src/modules/goods-inspections/goods-inspection.service.js) · [purchase-receipt.service.js](../../src/modules/goods-receipts/purchase-receipt.service.js) · [stock-reversal.service.js](../../src/modules/stock-reversals/stock-reversal.service.js) · [custody.service.js](../../src/modules/custody/custody.service.js)
