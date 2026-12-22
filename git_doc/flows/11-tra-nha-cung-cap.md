# Trả hàng cho nhà cung cấp

[Sổ tay nghiệp vụ](../README.md) · [Tra cứu UC](../USE_CASES.md) · UC-106–UC-108, UC-110

[Report 1 · IV.7 · Hình 6 · Supplier Return](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.kfyfozwtkfw2)

[Sơ đồ draw.io](https://app.diagrams.net/#G1UeysnHTnABBKPdx3u3l9_uALc0WX_7b1#%7B%22pageId%22%3A%22hyBsQGaAoFax1_cAp98p%22%7D) · [Canva, trang 13](https://www.canva.com/design/DAHXUFe-xeI/tbZRXDcb09JNnf8A-GyQOQ/edit) · Thứ tự từ trái sang phải là Warehouse Staff, Store Owner, Accountant.

## Luồng chính

**Đường đi khi được duyệt ngay.** 1 → 2 → 4 → 5 → 6.

Chỉ kế toán có quyền `supplier_return:create`. Máy chủ trả HTTP 403 khi chủ cửa hàng hoặc nhân viên kho cố lập hay sửa đề nghị, kể cả khi trình duyệt còn lưu quyền cũ.

Chủ cửa hàng xem lịch sử, duyệt, yêu cầu sửa hoặc từ chối. Sau khi duyệt, chỉ nhân viên kho có quyền `supplier_return:dispatch` để lập phiếu xuất, lấy hàng, đóng gói, tập kết và ghi sổ.

| Bước | Người thực hiện | Thao tác và kết quả |
|---|---|---|
| 1. Create Supplier Return Request | Accountant | Chọn nhà cung cấp, kho và sản phẩm. Nhập số lượng, chọn Hộp hoặc Viên, kiểm tra giá gợi ý rồi sửa đơn giá trả nếu cần. WMSD kiểm tra lịch sử mua và tồn tốt khả dụng. Người lập chưa cần chọn lô hoặc ô. |
| 2. Review Supplier Return Request | Store Owner khác người lập | **Duyệt** chuyển đơn trả tồn kho sang `READY` ở bước 4. **Từ chối** kết thúc đề nghị. **Yêu cầu sửa** đưa về bản nháp. |
| Sửa bản nháp? | Người lập (Accountant) | Sửa thì sang bước 3, hủy nháp thì kết thúc. Người lập có thể rút đề nghị còn chờ duyệt. |
| 3. Edit Supplier Return Request | Accountant | Chỉnh đề nghị và gửi lại bước 2. Kho chỉ chuẩn bị hàng sau khi được duyệt. |
| 4. Create Goods Issue | Warehouse Staff | Lập phiếu xuất nháp liên kết đề nghị đã duyệt. Đề nghị chuyển sang `ISSUE_DRAFT`. |
| 5. Select stock | Warehouse Staff | Chọn lô, vị trí nguồn và lượng thực xuất. Thao tác chọn chưa giữ hoặc chuyển tồn. |
| 6. Post Goods Issue | Warehouse Staff | Bấm **Xuất kho**. WMSD trừ trực tiếp tại từng ô nguồn, ghi sổ phiếu, hoàn tất yêu cầu và gửi thông báo (`POST_SR`) cho người lập/Accountant trong cùng quy trình nghiệp vụ. Accountant xem chứng từ đã hoàn tất. |

**Giá tham chiếu.** WMSD hiện số phiếu và ngày nhập gần nhất còn hiệu lực của sản phẩm từ nhà cung cấp tại kho đã chọn. Giá lấy từ đúng dòng đơn mua của phiếu đó, quy về một viên. Nếu thiếu liên kết hoặc giá, kế toán nhập tay. Mở lại nháp vẫn giữ giá đã nhập. Phiếu tham chiếu không giới hạn các lô đủ điều kiện xuất trả.

**Quy cách.** Khi đổi đơn vị, số đã gõ giữ nguyên và thành tiền được tính lại. Với quy cách 4 viên/hộp, để trả 1 hộp và 2 viên, kế toán nhập **6 Viên**. Đơn giá 42.000 đồng/viên cho thành tiền 252.000 đồng. Đơn lưu quy cách lúc lập. Khi lấy hàng, kho dùng quy cách của lô đã chọn và nhấn **+** để thêm phần viên lẻ nếu cần. Nếu thiếu quy cách thì dùng đơn vị gốc.

**Điểm kết thúc.** Nhánh hủy và nhánh từ chối kết thúc trước khi lập phiếu xuất. Nhánh được duyệt kết thúc tại bước 6.

## Xét duyệt đề nghị

Nếu trình duyệt không tải được mô-đun giao diện hoặc CSS khi mở chi tiết, trang thử tải lại ngay một lần rồi chờ 1,5 giây trước lần cuối. Quy tắc này áp dụng cho đường dẫn chi tiết không có tham số hoặc chỉ có `queue`, `from`. Nếu vẫn lỗi, bấm **Tải lại trang**. Việc tải lại không gửi quyết định duyệt. Nếu mất kết nối sau khi xác nhận, kiểm tra trạng thái và lịch sử trước khi thao tác tiếp.

`POST /api/supplier-returns/:id/review` yêu cầu `supplier_return:review`, trạng thái `PENDING_APPROVAL`, `expectedVersion`, `idempotencyKey` và `decision`. Chỉ chủ cửa hàng khác người lập được quyết định. Màn chi tiết dùng `canReview` để hiển thị thao tác và `requestReview` để hiển thị quyết định, lý do gần nhất.

- `APPROVE` duyệt toàn bộ. Đề nghị theo nguồn cần thỏa thuận chuyển sang `AGREEMENT_PENDING` để kế toán xác minh.
- `REJECT` chuyển sang `REJECTED`. Không sửa, gửi lại hoặc xuất trả. Trạng thái `REFUSED` dành cho trường hợp nhà cung cấp từ chối toàn bộ.
- `REVISE` chuyển sang `DRAFT`. Chỉ người lập còn quyền `supplier_return:create` được sửa, hủy hoặc gửi lại. Khi gửi lại, hệ thống kiểm tra lại hạn mức và chuyển về `PENDING_APPROVAL`.

**Sửa và gửi duyệt lại.** Chỉ kế toán lập đề nghị có quyền tạo trong kho tương ứng được sửa khi `canResubmit=true`. Áp dụng cho `PENDING_APPROVAL` và `READY`. Đề nghị theo lô trước đây (không có `stockOrder`) sửa được ở `PENDING_APPROVAL` và `AGREEMENT_PENDING` khi chưa ghi thỏa thuận hoặc biên bản kiểm. Khi gửi lại, hệ thống bỏ phần giữ chỗ cũ rồi giữ theo bản mới. Phiếu xuất đang xử lý khóa sửa. Hủy phiếu nháp đưa đơn về `READY`. Mở trang sửa rồi quay lại vẫn giữ hiệu lực quyết định hiện tại.

`GET /api/supplier-returns/:id/draft/review` loại phần hạn mức của chính đơn đang sửa. **Lưu và gửi duyệt lại** gọi `POST /api/supplier-returns/:id/draft/submit` kèm phiên bản và khóa chống lặp. Hệ thống kiểm tra lại tồn khả dụng và hạn mức mua trong cùng giao dịch. Thành công đưa đơn về `PENDING_APPROVAL`, lưu lịch sử và thông báo chủ cửa hàng. Kho phải chờ duyệt mới. Nếu lưu thất bại, quyết định và hạn mức không đổi. Khi phiên bản đã thay đổi, tải lại đơn.

Cả hai quyết định không duyệt phải có `reason` từ 1 đến 2.000 ký tự sau khi bỏ khoảng trắng hai đầu. Hệ thống ghi lịch sử, thông báo cho người lập và giải phóng phần giữ chỗ còn lại nếu có. Không phát sinh bút toán kho.

## Quy tắc nghiệp vụ

- **NCC-01 · Bước 1.** Giới hạn theo sản phẩm là số nhỏ hơn giữa hạn mức mua còn lại sau khi trừ hàng đã trả và các yêu cầu đang chiếm hạn mức, và tồn tốt khả dụng thuộc cửa hàng trong kho xuất. Chỉ tính tồn của lô có dòng nhập mua cùng sản phẩm từ nhà cung cấp đã chọn, trên phiếu đã ghi sổ và còn lượng nhập hiệu lực sau các lần đảo. Có thể gộp nhiều phiếu nhập.
- **NCC-02 · Bước 5.** Danh sách lô dùng cùng điều kiện nguồn nhập với bước 1. Khi xác nhận lấy, máy chủ kiểm tra lại theo nhà cung cấp trên đơn đã duyệt. Chỉ chọn lô đã xác minh ở ô STORAGE hoạt động, cho phép lấy, đúng kho và không bị khóa. Không lặp tổ hợp sản phẩm, lô, ô cho cùng lần lấy.

  Nếu hai nhà cung cấp cùng giao một mã lô của cùng sản phẩm, điều kiện này chỉ xác minh lô từng được nhập từ nhà cung cấp đã chọn. Tồn đã gộp không phân biệt từng viên theo nhà cung cấp.
- **NCC-03 · Bước 4–6.** Từ `ISSUE_DRAFT`, gửi các dòng nguồn cùng phiên bản và khóa chống lặp khi ghi sổ. Hệ thống kiểm tra lại lô, ô, tồn khả dụng và hạn mức trước khi trừ tồn trong cùng giao dịch. Phiếu cũ `PICKED` hoặc `PACKED` tiếp tục dùng lượng đã giữ.
- **NCC-04 · Bước 6.** Luồng hàng tồn kết thúc khi ghi sổ xuất. Không yêu cầu một bước thỏa thuận hoặc xác nhận riêng sau xuất. Hàng giữ hộ nhà cung cấp đi theo [chứng từ giữ hộ](05-nhap-mua.md). Nếu lượng xuất trả làm thiếu hàng cho yêu cầu khách hàng đã xác nhận, hệ thống gửi [thông báo hụt hàng cho Sales Staff](09-ban-hang.md#thông-báo-hụt-hàng). Thông báo không chặn phiếu xuất.
- **NCC-05 · Đề nghị gắn dòng nhập.** Với đề nghị chọn trực tiếp dòng nhập và số dư nguồn, hàng thuộc cửa hàng có chất lượng khác GOOD được trả thẳng từ số dư đó, ví dụ hàng khách trả đang ở ô cách ly. Không chọn phiếu giữ hàng lỗi và dòng đề nghị không lưu `defectHoldId`. Lượng trả không vượt tồn tự do của số dư, tức tồn vật lý trừ phần đã giữ và lệnh kho đang chờ. Đề nghị trả tồn kho ở bước 1 vẫn chỉ lấy hàng GOOD theo NCC-01.

## Hủy phiếu xuất trước khi ghi sổ

Tại phiếu xuất, chọn **Hủy phiếu xuất**. Khi mới lập nháp, hệ thống chỉ hủy phiếu. Với phiếu cũ đã lấy hàng, hệ thống bỏ giữ tồn ở ô nguồn. Nếu đã tập kết, nhân viên đối chiếu từng lô và vị trí lấy trên bảng sản phẩm, đưa hàng về đúng ô rồi xác nhận. Giao dịch `UNPACK_SR` chuyển lượng đã giữ từ khu tập kết về các ô nguồn. Ô bị khóa, không đủ chỗ hoặc lượng giữ thay đổi sẽ làm giao dịch thất bại. Khi đó giữ hàng ở khu tập kết hoặc đưa lại đó nếu đã chuyển, đối chiếu tồn rồi thử lại.

Phiếu cũ giữ trạng thái `CANCELLED`. Đề nghị đã duyệt trở về `READY` và có thể lập phiếu mới. Không áp dụng thao tác này sau khi ghi sổ.

## Tác động tồn kho

Hạn mức mua còn 25 hộp nhưng chỉ còn 18 hộp khả dụng thì tối đa trả 18. Tổng tồn giảm khi ghi sổ xuất.

Kho có thể lấy ít hơn lượng được duyệt. Phần không xuất hiển thị trên đơn đã hoàn tất. Nếu cần trả thêm, kế toán lập đề nghị mới. Khi tính hạn mức trả tiếp, chỉ tính lượng đã xuất còn hiệu lực trên phiếu đã ghi sổ. Không cộng giao dịch chuyển ra tập kết (`PACK_SR`) cùng phiếu. Ví dụ mua 40 viên, hai lần xuất 2 viên thì còn hạn mức mua 36 viên. Tồn khả dụng hoặc yêu cầu khác có thể giới hạn thêm.

## Video thực hành ngày 22/12/2026

[Trả nhà cung cấp · Video 09–15](https://wmsd-returns-demo.kh-ng-gian-l-8977.chatgpt.site/#sfull)

- 09 · Kế toán đề nghị trả 2 hộp. Chủ cửa hàng duyệt. Kho lập phiếu, chọn lô, vị trí và xuất trực tiếp 8 viên.
- 10–12 · Kế toán sửa bản nháp theo yêu cầu của chủ cửa hàng và gửi lại. Video 11 minh họa kế toán sửa đơn đã duyệt và chủ cửa hàng duyệt lại. Video 12 minh họa vượt tồn và thu hồi khi chờ duyệt.
- 13–15 · Thử xuất 3 hộp khi đã duyệt 2 hộp, điều chỉnh còn 1 hộp và xuất. Hủy phiếu nháp vẫn giữ phê duyệt. Kiểm tra ngày bàn giao khi sửa nháp.

## Đối chiếu với ứng dụng

Nút **Lịch sử** mở nhật ký đề nghị và các lần kiểm hàng. `GET /api/supplier-returns/:id/activity` áp dụng quyền `supplier_return:read`, phạm vi kho và giới hạn người xem như trang chi tiết. Trên phiếu xuất, thêm `?documentId=<id phiếu xuất>`. Người xem cần thêm `goods_issue:read`. Hệ thống kiểm tra phiếu thuộc đề nghị và chỉ trả thao tác của phiếu đó.

Nhật ký xếp lần mới nhất lên đầu, kèm người thao tác, vai trò, thời điểm và lý do nếu có. **Xem dữ liệu trước / sau** đối chiếu trạng thái, nhà cung cấp, chứng từ kiểm kê, ngày hẹn, ghi chú và từng dòng hàng (lô, số lượng, đơn giá trả, lý do) khi có dữ liệu đã lưu, đánh dấu ô đã đổi, dòng mới và dòng bị bỏ. Đơn giá trả chỉ hiện với Store Owner và Accountant. Không suy diễn nội dung cũ từ phiên bản hiện tại.

**Lịch bàn giao.** Người lập có thể nhập **Ngày dự kiến bàn giao** khi lập, sửa hoặc gửi đề nghị trả tồn kho. `POST /api/supplier-returns` và các thao tác `draft/edit`, `draft/submit` nhận `plannedDate` dạng `YYYY-MM-DD` cho `stockOrder: true`. Bỏ trường để giữ ngày cũ, gửi `null` để xóa. Ngày mới không được trước hôm nay theo giờ Việt Nam. Không cần đặt hẹn để xuất trả.

Sau khi gửi duyệt, đề nghị có ngày hẹn hiện trong **Công việc trong ngày → Trả hàng NCC**. Từ lịch có thể mở đề nghị để xem thanh trạng thái từ nháp đến hoàn tất. Các nhánh ngoài trình tự trả tồn kho dùng nhãn trạng thái riêng. Lịch không thay thế bước duyệt hoặc ghi sổ.

**Lập từ danh sách xuất kho.** Warehouse Staff chọn **Phiếu xuất kho → Tạo phiếu xuất → Xuất trả nhà cung cấp**. Bộ chọn gọi `GET /api/supplier-returns?status=READY&stockOrder=true&compact=true`. Người lập cần quyền xem đề nghị, `goods_issue:create` và `supplier_return:dispatch`. Kiểm tra nhà cung cấp, kho, ngày hẹn và số lượng đã duyệt rồi chọn **Tạo phiếu xuất trả**. Sau khi xác nhận, hệ thống mở phiếu vừa tạo để chọn vị trí và xuất. Mở từ đề nghị gốc cũng dùng thao tác này.

Khi chủ cửa hàng yêu cầu sửa, đề nghị về nháp và rời lịch. Gửi lại với ngày mới sẽ chuyển lịch sang ngày đó. Đề nghị bị từ chối rời lịch. Khi đã xuất, chọn **Hiện cả việc đã xong** để xem lại.

`GET /api/supplier-returns` lọc `header.plannedDate` bằng `plannedFrom` và `plannedTo` trước phân trang, bao gồm cả hai ngày biên. `compact=true` trả thông tin tóm tắt, ngày hẹn và tên nhà cung cấp. Khi chưa lọc, chọn nhóm quá hẹn hoặc nhóm hôm nay và 7 ngày tới để mở danh sách còn cần xử lý. Không đưa nháp, đề nghị cần sửa, đã hủy hoặc đã xuất xong vào nhắc hẹn.

Danh sách, khung mặt hàng, tổng tiền và thông tin đề nghị dùng chung thành phần với đơn mua. Trên máy tính, khi người dùng lập đề nghị trả tồn kho, các nút **Lưu nháp** và **Gửi chủ cửa hàng duyệt** nằm dưới tổng tiền ở cột phải. Chi tiết đề nghị có hai thẻ **Thông tin chung** và **Theo dõi tình trạng** phía trên các thẻ **Tiến độ mặt hàng** và **Chứng từ liên quan**. Người có quyền chọn **Đính kèm ảnh (tùy chọn)** ngay trên dãy thẻ để tải ảnh JPEG hoặc PNG tối đa 5 MB. Đề nghị và phiếu kiểm dùng `GET /api/return-workflows/:id/evidence/:evidenceId/thumbnail` để lấy bản JPEG tối đa 128 × 128 px theo quyền xem chứng cứ. Trình duyệt chỉ yêu cầu ảnh gốc khi bấm phóng to. Nếu ảnh không tải được, chọn **Thử lại** ngay tại ảnh đó. Chọn **Đóng** để quay lại. Tệp PDF đã lưu vẫn tải xuống như trước. Nếu đề nghị có thỏa thuận, **Xem thỏa thuận** mở bảng trong **Chứng từ liên quan**. Trên điện thoại, danh sách dùng chung thẻ chứng từ với đơn mua. Chọn mã đề nghị để mở chi tiết. **Quay lại** giữ bộ lọc và số trang.

Phiếu xuất trả tồn kho dùng chung đầu trang, bảng chọn nguồn và thẻ lấy hàng trên điện thoại với xuất bán. Kho đối chiếu **Số lượng theo dòng** trước khi chọn sản phẩm, lô, vị trí và số lượng. Chỉ chọn được vị trí sau khi có lô. Dùng **Thêm lô và vị trí** nếu lấy từ nhiều ô. Kiểm tra số lượng trước khi bấm **Xuất kho**. Không có hộp thoại xác nhận hoặc bước tập kết. Phiếu có thanh trạng thái riêng. Phiếu xuất bán trực tiếp gộp vị trí và lô trong một ô chọn. Phiếu xuất trả tách hai ô để lọc theo lô trước khi chọn vị trí.

Danh sách `GET /api/supplier-returns` bổ sung `counterpartyName` từ nhà cung cấp của từng đề nghị trong trang hiện tại. Trên điện thoại, chọn kho và nhà cung cấp trước khi thêm mặt hàng. Mở phiếu xuất từ đề nghị để xem trạng thái, thông tin phiếu và số lượng theo dòng. Lịch sử ghi riêng từng bước lập phiếu, lấy hàng, đóng gói, hủy hoặc ghi sổ.

Tra cứu bằng `GET /api/return-workflows/lookup` với `kind=balances`, `warehouseId`, `supplierId` và `productId`. Dùng `stockOrderPick=lots` để nhóm theo lô trước khi phân trang. Dùng `stockOrderPick=true` kèm `lotId` để tra vị trí và lượng khả dụng. Một lô có thể đã nhập từ nhiều nhà cung cấp. Nếu hàng cùng lô đã trộn, lịch sử nhập chỉ xác nhận lô hợp lệ, không chứng minh từng viên thuộc phiếu nào.

`POST /api/supplier-returns/:id/stock/cancel` cần quyền `supplier_return:dispatch`, `expectedVersion` và `idempotencyKey`. Đường hủy nháp chung từ chối đơn trả tồn kho. Nguồn nhập giữ hộ và đề nghị gắn trực tiếp với dòng nhập dùng luồng riêng.

[supplier-stock-return.js](../../src/modules/return-workflows/supplier-stock-return.js) · [native.service.js](../../src/modules/return-workflows/native.service.js) · [workflow.routes.js](../../src/modules/return-workflows/workflow.routes.js)
