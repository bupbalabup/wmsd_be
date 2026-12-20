# Trả hàng cho nhà cung cấp

[Sổ tay nghiệp vụ](../README.md) · [Tra cứu UC](../USE_CASES.md) · UC-106–UC-108, UC-110

[Report 1 · IV.7 · Hình 6 · Supplier Return](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.kfyfozwtkfw2)

## Luồng chính

**Đường đi khi được duyệt ngay.** 1 → 2 → 4 → 5 → 6.

Kế toán và chủ cửa hàng dùng chung màn hình lập đề nghị theo sản phẩm. Cả hai có quyền `supplier_return:create`. Nhân viên kho chỉ xem và thực hiện xuất trả sau duyệt. Máy chủ từ chối yêu cầu lập hoặc sửa đề nghị của nhân viên kho với HTTP 403, kể cả khi trình duyệt còn lưu quyền cũ.

Chủ cửa hàng không tự duyệt đề nghị của mình. Nếu chủ cửa hàng lập đề nghị thì một chủ cửa hàng khác phải duyệt. Sau khi Store Owner duyệt, Warehouse Staff chọn lô thực xuất, tập kết hàng và ghi sổ.

| Bước | Người thực hiện | Thao tác và kết quả |
|---|---|---|
| 1. Create Supplier Return Request | Accountant hoặc Store Owner | Chọn nhà cung cấp, kho và sản phẩm. Nhập số hộp và viên lẻ, kiểm tra giá gợi ý rồi sửa đơn giá trả nếu cần. WMSD kiểm tra lịch sử mua và tồn tốt khả dụng. Người lập chưa cần chọn lô hoặc ô. |
| 2. Review Supplier Return Request | Store Owner | Duyệt thì đề nghị ở `READY`, chuyển sang bước 4. Nếu trả về, ghi lý do để người lập quyết định sửa hay hủy. |
| Sửa đề nghị? | Accountant hoặc Store Owner | Sửa thì sang bước 3. Nếu hủy, giải phóng phần đã giữ và kết thúc. Người lập cũng có thể rút yêu cầu còn chờ duyệt. |
| 3. Edit Supplier Return Request | Accountant hoặc Store Owner | Chỉnh đề nghị và gửi lại bước 2. Kho chỉ chuẩn bị hàng sau khi được duyệt. |
| 4. Create Goods Issue | Warehouse Staff | Lập phiếu xuất nháp liên kết đề nghị đã duyệt. Đề nghị chuyển sang `ISSUE_DRAFT`. |
| 5. Pick and Pack Goods | Warehouse Staff | Lấy theo lô, ô và lượng thực tế. Hệ thống giữ hàng khi lấy (`PICKED`). Xác nhận đóng gói chuyển hàng tới khu tập kết đang hoạt động (`PACKED`). Thiếu khu tập kết thì dừng ở bước này. |
| 6. Post Goods Issue | Warehouse Staff | Xác nhận xuất kho một lần. WMSD trừ lượng đã đóng gói khỏi khu tập kết, ghi sổ phiếu và hoàn tất yêu cầu trong cùng giao dịch. Accountant xem chứng từ đã hoàn tất. |

**Giá tham chiếu.** WMSD hiện số phiếu và ngày nhập gần nhất còn hiệu lực của sản phẩm từ nhà cung cấp tại kho đã chọn. Giá lấy từ đúng dòng đơn mua của phiếu đó, quy về một viên. Nếu thiếu liên kết hoặc giá, kế toán nhập tay. Mở lại nháp vẫn giữ giá đã nhập. Phiếu tham chiếu không giới hạn các lô đủ điều kiện xuất trả.

**Quy cách.** Đơn lưu quy cách tại lúc lập để hiển thị nhất quán khi duyệt. Nếu một hộp có 4 viên, 1 hộp và 2 viên với giá trả 42.000 đồng/viên có thành tiền 252.000 đồng. Khi lấy hàng, kho dùng quy cách thực tế của lô đã chọn. Nếu thiếu quy cách thì dùng đơn vị gốc.

**Điểm kết thúc.** Nhánh hủy kết thúc trước khi lập phiếu xuất. Nhánh được duyệt kết thúc tại bước 6. Lấy và đóng gói là hai thao tác cùng thuộc bước 5.

## Quy tắc nghiệp vụ

- **NCC-01 · Bước 1.** Giới hạn theo sản phẩm là số nhỏ hơn giữa hạn mức mua còn lại sau khi trừ hàng đã trả và các yêu cầu đang chiếm hạn mức, và tồn tốt khả dụng thuộc cửa hàng trong kho xuất. Chỉ tính tồn của lô có dòng nhập mua cùng sản phẩm từ nhà cung cấp đã chọn, trên phiếu đã ghi sổ và còn lượng nhập hiệu lực sau các lần đảo. Có thể gộp nhiều phiếu nhập.
- **NCC-02 · Bước 5.** Danh sách lô dùng cùng điều kiện nguồn nhập với bước 1. Khi xác nhận lấy, máy chủ kiểm tra lại theo nhà cung cấp trên đơn đã duyệt. Chỉ chọn lô đã xác minh ở ô STORAGE hoạt động, cho phép lấy, đúng kho và không bị khóa. Không lặp tổ hợp sản phẩm, lô, ô cho cùng lần lấy.

  Nếu hai nhà cung cấp cùng giao một mã lô của cùng sản phẩm, điều kiện này chỉ xác minh lô từng được nhập từ nhà cung cấp đã chọn. Tồn đã gộp không phân biệt từng viên theo nhà cung cấp.
- **NCC-03 · Bước 4–6.** Chỉ thao tác theo đúng trạng thái. Trước khi đóng gói và ghi sổ, lượng giữ thực tế phải khớp với phiếu. Nếu lượng giữ đã thay đổi, dừng để đối chiếu lại.
- **NCC-04 · Bước 6.** Luồng hàng tồn kết thúc khi ghi sổ xuất. Không yêu cầu một bước thỏa thuận hoặc xác nhận riêng sau xuất. Hàng giữ hộ nhà cung cấp đi theo [chứng từ giữ hộ](05-nhap-mua.md).
- **NCC-05 · Đề nghị gắn dòng nhập.** Với đề nghị chọn trực tiếp dòng nhập và số dư nguồn, hàng thuộc cửa hàng có chất lượng khác GOOD được trả thẳng từ số dư đó, ví dụ hàng khách trả đang ở ô cách ly. Không chọn phiếu giữ hàng lỗi và dòng đề nghị không lưu `defectHoldId`. Lượng trả không vượt tồn tự do của số dư, tức tồn vật lý trừ phần đã giữ và lệnh kho đang chờ. Đề nghị trả tồn kho ở bước 1 vẫn chỉ lấy hàng GOOD theo NCC-01.

## Hủy phiếu xuất trước khi ghi sổ

Tại phiếu xuất, chọn **Hủy phiếu xuất**. Khi mới lập nháp, hệ thống chỉ hủy phiếu. Nếu đã lấy hàng, hệ thống bỏ giữ tồn ở ô nguồn. Nếu đã tập kết, nhân viên đối chiếu từng lô và vị trí lấy trên bảng sản phẩm, đưa hàng về đúng ô rồi xác nhận. Giao dịch `UNPACK_SR` chuyển lượng đã giữ từ khu tập kết về các ô nguồn. Ô bị khóa, không đủ chỗ hoặc lượng giữ thay đổi sẽ làm giao dịch thất bại. Khi đó giữ hàng ở khu tập kết hoặc đưa lại đó nếu đã chuyển, đối chiếu tồn rồi thử lại.

Phiếu cũ giữ trạng thái `CANCELLED`. Đề nghị đã duyệt trở về `READY` và có thể lập phiếu mới. Không áp dụng thao tác này sau khi ghi sổ.

## Tác động tồn kho

Hạn mức mua còn 25 hộp nhưng chỉ còn 18 hộp khả dụng thì tối đa trả 18. Đóng gói chuyển vị trí của hàng trong kho. Ghi sổ xuất mới làm tổng tồn giảm.

Kho có thể lấy ít hơn lượng được duyệt. Phần không xuất hiển thị trên đơn đã hoàn tất. Nếu cần trả thêm, kế toán lập đề nghị mới. Khi tính hạn mức trả tiếp, chỉ tính lượng đã xuất còn hiệu lực trên phiếu đã ghi sổ. Không cộng giao dịch chuyển ra tập kết (`PACK_SR`) cùng phiếu. Ví dụ mua 40 viên, hai lần xuất 2 viên thì còn hạn mức mua 36 viên. Tồn khả dụng hoặc yêu cầu khác có thể giới hạn thêm.

## Đối chiếu với ứng dụng

**Lịch bàn giao.** Người lập có thể nhập **Ngày dự kiến bàn giao** khi lập, sửa hoặc gửi đề nghị trả tồn kho. `POST /api/supplier-returns` và các thao tác `draft/edit`, `draft/submit` nhận `plannedDate` dạng `YYYY-MM-DD` cho `stockOrder: true`. Bỏ trường để giữ ngày cũ, gửi `null` để xóa. Ngày mới không được trước hôm nay theo giờ Việt Nam. Không cần đặt hẹn để xuất trả.

Sau khi gửi duyệt, đề nghị có ngày hẹn hiện trong **Công việc trong ngày → Trả hàng NCC**. Từ lịch có thể mở đề nghị để xem hai bước liền nhau ở góc phải đầu trang. Các nhánh ngoài trình tự trả tồn kho dùng nhãn trạng thái riêng. Lịch không thay thế bước duyệt hoặc ghi sổ.

`GET /api/supplier-returns` lọc `header.plannedDate` bằng `plannedFrom` và `plannedTo` trước phân trang, bao gồm cả hai ngày biên. `compact=true` trả thông tin tóm tắt, ngày hẹn và tên nhà cung cấp. Khi chưa lọc, chọn nhóm quá hẹn hoặc nhóm hôm nay và 7 ngày tới để mở danh sách còn cần xử lý. Không đưa nháp, đề nghị cần sửa, đã hủy hoặc đã xuất xong vào nhắc hẹn.

Danh sách, khung mặt hàng, tổng tiền và thông tin đề nghị dùng chung thành phần với đơn mua. Trên máy tính, khi người dùng lập đề nghị trả tồn kho, các nút **Lưu nháp** và **Gửi chủ cửa hàng duyệt** nằm dưới tổng tiền ở cột phải. Chi tiết đề nghị có hai thẻ **Thông tin chung** và **Theo dõi tình trạng** phía trên các thẻ tiến độ, chứng từ và lịch sử. Trên điện thoại, danh sách dùng chung thẻ chứng từ với đơn mua. Chọn mã đề nghị để mở chi tiết. **Quay lại** giữ bộ lọc và số trang.

Phiếu xuất trả tồn kho dùng chung đầu trang, bảng chọn nguồn và thẻ lấy hàng trên điện thoại với xuất bán. Kho đối chiếu **Số lượng theo dòng** trước khi chọn sản phẩm, lô, vị trí và số lượng. Chỉ chọn được vị trí sau khi có lô. Dùng **Thêm lô và vị trí** nếu lấy từ nhiều ô. Xem lại từng dòng trong hộp thoại **Xác nhận lấy hàng**. Thanh thao tác và hộp thoại xác nhận dùng chung với xuất bán. Phiếu xuất bán trực tiếp gộp vị trí và lô trong một ô chọn. Phiếu xuất trả tách hai ô để lọc theo lô trước khi chọn vị trí.

Danh sách `GET /api/supplier-returns` bổ sung `counterpartyName` từ nhà cung cấp của từng đề nghị trong trang hiện tại. Trên điện thoại, chọn kho và nhà cung cấp trước khi thêm mặt hàng. Mở phiếu xuất từ đề nghị để xem trạng thái, thông tin phiếu và số lượng theo dòng. Lịch sử ghi riêng từng bước lập phiếu, lấy hàng, đóng gói, hủy hoặc ghi sổ.

Tra cứu bằng `GET /api/return-workflows/lookup` với `kind=balances`, `warehouseId`, `supplierId` và `productId`. Dùng `stockOrderPick=lots` để nhóm theo lô trước khi phân trang. Dùng `stockOrderPick=true` kèm `lotId` để tra vị trí và lượng khả dụng. Một lô có thể đã nhập từ nhiều nhà cung cấp. Nếu hàng cùng lô đã trộn, lịch sử nhập chỉ xác nhận lô hợp lệ, không chứng minh từng viên thuộc phiếu nào.

`POST /api/supplier-returns/:id/stock/cancel` cần quyền `supplier_return:dispatch`, `expectedVersion` và `idempotencyKey`. Đường hủy nháp chung từ chối đơn trả tồn kho. Nguồn nhập giữ hộ và đề nghị gắn trực tiếp với dòng nhập dùng luồng riêng.

[supplier-stock-return.js](../../src/modules/return-workflows/supplier-stock-return.js) · [native.service.js](../../src/modules/return-workflows/native.service.js) · [workflow.routes.js](../../src/modules/return-workflows/workflow.routes.js)
