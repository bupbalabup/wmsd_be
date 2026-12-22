# Phiếu nhập khác và khôi phục nháp

[Danh sách nghiệp vụ](../README.md) · [Bảng UC](../USE_CASES.md) · UC-40–UC-44

**Mục tiêu.** Ghi nhận hàng vào kho không dựa trên PO. Warehouse Staff cùng kho xử lý phiếu. Store Owner xem lịch sử và quyết định duyệt.

**Phạm vi.** Phiếu nhập khác có nguồn riêng, không đi qua đơn mua của Hình 4a hoặc 4b. Sau ghi sổ, hàng tốt dùng chung [quy tắc cất hàng](07-cat-hang.md) với bước 9 của quy trình mua.

## Cách xử lý

1. Lập phiếu OTHER với lý do và từng dòng sản phẩm, lô, số lượng, đơn vị và chất lượng. Lưu thành DRAFT.
2. Nhân viên cùng kho có thể sửa hoặc mở lịch sử, đối chiếu nội dung và khôi phục một bản nháp cũ. Mỗi lần lưu thành công có người thực hiện, thời gian và phiên bản.
3. Gửi phiếu sang PENDING_APPROVAL. Store Owner khác người tạo duyệt thành APPROVED hoặc trả về DRAFT với lý do.
4. Warehouse Staff cùng kho ghi sổ bản đã duyệt theo UC-38. Tra cứu lịch sử qua UC-17. Nếu cần đảo sau khi đã ghi sổ, áp dụng UC-39 và kiểm tra chứng từ phụ thuộc.

## Quy tắc nghiệp vụ

- **NK-01.** Người thực hiện cần tài khoản hoạt động, đúng quyền và cùng kho. Store Owner không sửa nháp, ghi sổ hay đảo thay nhân viên kho. Người lập ban đầu được giữ nguyên.
- **NK-02.** Chỉ hủy nháp với lý do. Chỉ khôi phục khi phiếu hiện tại và phiên bản nguồn đều là nháp của cùng phiếu. Kiểm tra lại lô, số lượng và điều kiện hiện tại trước khi lưu.
- **NK-03.** Xem lịch sử qua `GET /goods-receipts/other/:id/history`. Gửi `POST /goods-receipts/other/:id/restore` với `sourceVersion`, `expectedVersion` và `operationKey`. Khôi phục V1 trong lúc đang ở V3 tạo V4, giữ V1–V3, tệp đã lưu và lịch sử người thao tác. Chỉ các phiên bản có nội dung đã lưu mới phục hồi được.
- **NK-04.** Nếu đồng nghiệp đã lưu trước, tải bản mới và đối chiếu lại. Không lấy nội dung cũ gắn vào số phiên bản mới để vượt kiểm tra.
- **NK-05.** Hàng GOOD vào staging và phát sinh việc cất hàng. Các mức chất lượng khác vào QUARANTINE. Nháp, gửi duyệt, trả về nháp và khôi phục đều không làm thay đổi tồn. Đảo phiếu đã ghi sổ làm thiếu hàng cho yêu cầu đã xác nhận thì hệ thống gửi [thông báo hụt hàng cho Sales Staff](09-ban-hang.md#thông-báo-hụt-hàng).

## Tác động tồn kho

Ghi sổ 20 viên tốt và 2 viên cần cách ly làm tồn vật lý tăng 22 viên. Chỉ 20 viên tốt được đưa vào luồng cất hàng. Khi cần sửa số lượng sau ghi sổ, dùng nghiệp vụ đảo đủ điều kiện.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/receipts`, `/receipts/create`, `/receipts/:id`.

[other-receipt.service.js](../../src/modules/goods-receipts/other-receipt.service.js) · [other-receipt-history.js](../../src/modules/goods-receipts/other-receipt-history.js) · [goods-receipt.service.js](../../src/modules/goods-receipts/goods-receipt.service.js)
