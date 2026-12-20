# Mua hàng, nhận hàng và cất hàng

[Sổ tay nghiệp vụ](../README.md) · [Tra cứu UC](../USE_CASES.md) · UC-01–UC-17, UC-35–UC-39, UC-70–UC-74

[Report 1 · IV.5 · Hình 4a và 4b · Purchasing and Receiving](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.pqlhgocvq3pp)

## Luồng chính

Có hai cách bắt đầu mua hàng. Khi kho nhận hàng, cả hai cách đều dùng cùng quy trình nhận theo từng đợt và cất vào ô.

- **Hình 4a · Có đề nghị bổ sung.** Sales Staff lập đề nghị. Nếu được duyệt, đi theo 1 → 2 → 5 → 6 → 7 → 8 → 9. Đề nghị đã duyệt từ [Hình 1, bước 10](09-ban-hang.md) đi thẳng đến bước 5.
- **Hình 4b · Mua trực tiếp.** Accountant lập đơn từ bước 5, sau đó đi tiếp 6 → 7 → 8 → 9. Không tạo thêm đề nghị. Store Owner có quyền cũng có thể xử lý đơn mua trực tiếp.

### Hình 4a · Xét nhu cầu mua

| Bước | Người thực hiện | Thao tác và kết quả |
|---|---|---|
| 1. Create Replenishment Request | Sales Staff | Đối chiếu nhu cầu, hàng hiện có và hàng dự kiến về. Lưu nháp đề nghị bổ sung theo sản phẩm và số lượng, sau đó gửi duyệt. Bản nháp chưa gửi chỉ người lập thấy. Store Owner chỉ nhận đề nghị sau khi gửi. |
| 2. Review Replenishment Request | Store Owner | Duyệt thì sang bước 5. Cần sửa thì sang bước 3. Từ chối thì sang bước 4. |
| 3. Edit Replenishment Request | Sales Staff | Chỉnh đề nghị theo ý kiến của chủ cửa hàng và gửi lại bước 2. |
| 4. View Reject Reason | Sales Staff | Xem lý do từ chối. Kết thúc đề nghị này. Nếu đề nghị gắn với yêu cầu khách hàng, xem lựa chọn tại Hình 1, bước 11 hoặc 12. |

### Hình 4a và 4b · Từ đơn mua đến cất hàng

| Bước | Người thực hiện | Thao tác và kết quả |
|---|---|---|
| 5. Create Purchase Order | Accountant | Chọn nhà cung cấp, hạn giao và dòng hàng. Với Hình 4a, lấy số lượng trong hạn mức đã duyệt. Với Hình 4b, nhập trực tiếp. Lưu đơn mua nháp (PO). |
| 6. Confirm Purchase Order | Accountant | Xác nhận PO để mở nhận hàng. Có thể gửi email cho nhà cung cấp riêng sau đó. |
| 7. Create Goods Receipt | Warehouse Staff | Mỗi đợt giao lập [phiếu nhập mua](05-nhap-mua.md) theo PO. Ghi lô, quy cách và lượng chấp nhận từng dòng. Lưu nháp chưa tăng tồn. |
| 8. Post Goods Receipt | Warehouse Staff | Ghi sổ lượng chấp nhận. WMSD tăng tồn tại khu tập kết, cập nhật tiến độ PO và tạo lệnh cất cho hàng đủ điều kiện. |
| 9. Put Away Goods | Warehouse Staff | Mở [lệnh cất](07-cat-hang.md), chọn ô đủ sức chứa, tách dòng nếu cần và xác nhận lượng thực cất. Hàng chưa cất vẫn ở khu tập kết. |
| 10. Close PO | Accountant | Kết thúc theo dõi phần phải nhận. Đơn nhận đủ tự hoàn tất. Nếu nhà cung cấp ngừng giao khi còn thiếu, xử lý nháp đang mở rồi ghi lượng chốt thiếu và lý do. |

### Quyết định sau bước 9

- **Còn hàng sẽ giao.** Khi đợt tiếp theo tới, quay lại bước 7. Phần đã nhập nhưng chưa cất thì tiếp tục bước 9 trên lệnh cũ.
- **Đã nhận đủ.** Hình 4a và 4b dẫn nhánh “No” tới bước 10. Trong ứng dụng, [ghi sổ đợt nhận cuối](../../src/modules/goods-receipts/purchase-receipt.service.js) tự chuyển PO nhận đủ sang `COMPLETED` ngay tại bước 8. Kế toán không cần bấm đóng và kho vẫn phải cất hàng.
- **Còn thiếu nhưng không giao tiếp.** [closeRemainder](../../src/modules/purchase-orders/purchase-order.commands.js) chỉ xử lý phần còn mở của PO `OPEN` hoặc `PARTIAL`. Khi mọi dòng đã giải quyết và có chốt thiếu, PO là `CLOSED`. Đây là trường hợp cần thao tác tại bước 10.

## Quy tắc nghiệp vụ

- **MUA-01 · Bước 1–4.** Đề nghị đi từ DRAFT sang SUBMITTED. Quyết định APPROVE cho kết quả APPROVED, REVISE trả về DRAFT và REJECT cho kết quả REJECTED. Người duyệt phải khác người lập. Bản đã sửa cần được duyệt theo nội dung mới trước khi mua. Đề nghị chưa từng gửi (chưa có `header.submittedAt`) chỉ người lập xem, sửa và thấy trong danh sách hoặc tìm kiếm. Đề nghị đã gửi rồi bị trả về sửa vẫn hiện với Store Owner.
- **MUA-02 · Bước 5.** Tổng lượng đặt trên các đơn còn hiệu lực không được vượt phần đã duyệt của dòng nguồn. Ví dụ duyệt 100 hộp, đã đặt 60 hộp thì chỉ còn tối đa 40 hộp cho lần đặt tiếp.
- **MUA-03 · Bước 6–10.** Không hủy hoặc sửa tùy ý khi đã có chứng từ nhận liên quan. Kiểm tra nháp nhận và lượng đã ghi sổ trước khi đóng thiếu. Đóng phần còn lại cần lý do.
- **MUA-04 · Bước 6 và 10.** Mở lại đơn đã đóng thiếu phải còn lượng có thể nhận. Tính lại trạng thái theo lượng đã ghi sổ. Gửi email không thay thế xác nhận đơn hay ghi sổ nhận.

## Tác động tồn kho

Đặt 50 hộp, đợt đầu nhận 30 và cất 20. Sau bước 8, tồn kho tăng 30 hộp. Sau bước 9 có 20 hộp trên kệ và 10 hộp ở khu tập kết. PO còn chờ giao 20 hộp. Nếu chốt thiếu 20 hộp này ở bước 10, tồn kho vẫn giữ nguyên 30 hộp đã nhận.

## Đối chiếu với ứng dụng

**Công việc trong ngày → Nhập hàng NCC** mở đơn mua theo ngày dự kiến về kho. `GET /api/purchase-orders` hỗ trợ `expectedFrom` và `expectedTo` theo ngày Việt Nam, độc lập với ngày tạo. Mặc định lịch hiển thị đơn chờ nhận hoặc nhận một phần. Có thể bật hiển thị đơn hoàn thành và đã đóng.

Các đường dẫn chính trên FE gồm `/replenishments`, `/purchase-orders`.

[replenishment.commands.js](../../src/modules/replenishments/replenishment.commands.js) · [purchase-order.commands.js](../../src/modules/purchase-orders/purchase-order.commands.js) · [purchase-order.service.js](../../src/modules/purchase-orders/purchase-order.service.js)
