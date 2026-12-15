# Phát hiện và xử lý hàng lỗi

[Danh sách nghiệp vụ](../README.md) · [Bảng UC](../USE_CASES.md) · UC-93–UC-98

**Mục tiêu.** Ngăn việc bán nhầm phần hàng nghi lỗi và theo dõi quyết định xử lý đến từng lượng thực hiện.

**Phạm vi.** Xử lý khi phát hiện hàng nghi lỗi trong kho. Khi [kiểm kê, bước 4](13-kiem-ke.md), cần phân biệt sai số lượng với tình trạng chất lượng. Hàng lỗi có quy trình xử lý riêng.

## Cách xử lý

1. Warehouse Staff xác định kho, số dư, lô, vị trí và lượng bị ảnh hưởng. Ghi mô tả lỗi, chứng cứ và chứng từ nguồn khi có.
2. Hệ thống giữ phần nghi lỗi. Nhân viên kho đề xuất giải phóng, đổi phân loại chất lượng hoặc loại bỏ theo tình trạng thực tế.
3. Store Owner khác người đề xuất xem xét phiên bản gửi duyệt và số lượng từng dòng.
4. Nhân viên kho thực hiện phương án đã duyệt. Kiểm tra phần còn lại sau mỗi lượt và tra cứu chứng từ kết quả.

## Quy tắc nghiệp vụ

- **LOI-01.** Không giữ vượt số lượng có thể sử dụng tại số dư nguồn. Khi vị trí đang bị khóa để kiểm kê, phiếu lỗi phải tham chiếu đúng đợt đang giữ khóa.
- **LOI-02.** Ghi lỗi và đề xuất chưa cho phép tiêu hủy. Nếu phương án bị từ chối, không thực hiện theo quyết định cũ.
- **LOI-03.** Lượng thực hiện lũy kế không vượt lượng được duyệt. Khi thực hiện từng phần, tiếp tục giữ phần chưa giải quyết.
- **LOI-04.** Trong lúc [kiểm kê](13-kiem-ke.md), chưa được đề xuất xử lý hàng lỗi thuộc phiếu. Nếu số đếm khớp sổ, chủ cửa hàng chốt phiếu mà không thay đổi tồn. Khi phiếu hoàn tất hoặc được hủy hợp lệ, hàng lỗi vẫn bị giữ. Nhân viên kho mở báo cáo hàng lỗi và chọn **Đề xuất xử lý mới**. Báo cáo lưu mã kiểm kê gốc.
- **LOI-05.** Khi đổi phẩm cấp từng phần, ưu tiên phần hàng có sẵn đúng số lượng. Không tự mở hộp nguyên. Chọn vị trí cách ly cho hàng hỏng.

## Tác động tồn kho

Giữ 5 viên nghi lỗi làm giảm phần có thể cấp phát nhưng tổng số viên vật lý vẫn giữ nguyên. Giải phóng chỉ bỏ giữ. Đổi chất lượng chuyển số dư giữa các mức chất lượng. Loại bỏ 2 viên đã được duyệt và thực hiện làm tổng tồn giảm 2.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/defective-goods`, `/defective-goods/:id`.

[native.service.js](../../src/modules/return-workflows/native.service.js) · [native.validation.js](../../src/modules/return-workflows/native.validation.js) · [stock.js](../../src/shared/utils/stock.js)
