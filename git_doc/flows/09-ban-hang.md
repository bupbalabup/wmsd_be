# Bán hàng và xuất kho

[Sổ tay nghiệp vụ](../README.md) · [Tra cứu UC](../USE_CASES.md) · UC-81–UC-92 · Khi thiếu hàng xem thêm UC-01–UC-15

[Report 1 · IV.2 · Hình 1 · Sales and Goods Issue](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.8z5y4yrr2o57)

## Luồng chính

**Đường đi khi đủ hàng và xuất hết trong một lần.** 1 → 2 → 3 → 4 → 5 → 6 → 7.

Khách đặt hàng. Sales Staff kiểm tra xem có đủ hàng để bán. Sales Staff nắm lịch giao với khách nên lập phiếu cho từng lần xuất, kể cả lần giao tiếp theo, và chọn ngày giao. Warehouse Staff nhận phiếu đã phát hành, lấy hàng và ghi sổ số thực xuất.

| Bước | Người thực hiện | Thao tác và kết quả |
|---|---|---|
| 1. Create Customer Request | Sales Staff | Nhập tên, số điện thoại khách, ngày giao dự kiến, sản phẩm, đơn vị và số lượng. Lưu yêu cầu nháp chưa giữ hàng. |
| 2. Check Availability | Sales Staff | So sánh nhu cầu với [lượng có thể bán](03-ton-kho.md) trên kệ và ở ô tập kết. Đủ hàng sang bước 3. Thiếu hàng sang bước 8. |
| 3. Confirm Customer Request | Sales Staff | Xác nhận trực tiếp đơn mới chưa sửa khi đủ hàng. Với đơn đã sửa hoặc mở lại, gửi phiên bản hiện tại cho Store Owner duyệt theo [quy tắc duyệt bản sửa](#duyệt-yêu-cầu-khách-hàng-đã-sửa). Chỉ sang bước 4 khi đơn ở trạng thái Đã xác nhận. |
| 4. Create Goods Issue | Sales Staff | Nhập lượng cần xuất đợt này và ngày giao lần này. Ngày giao mặc định là ngày giao dự kiến của yêu cầu và không được trước hôm nay. WMSD lập phiếu `DRAFT`, phân bổ lô và ô rồi giữ hàng cho phiếu. Sales Staff được gán kho của phiếu có thể tiếp tục sửa bản nháp do đồng nghiệp lập. Bấm **Phát hành** (hoặc **Lưu và phát hành** ngay khi lập) để chuyển phiếu sang `RELEASED`, hiển thị là Chờ xuất. |
| 5. View Goods Issue | Warehouse Staff | Mở tab **Cần xuất** của danh sách phiếu xuất, ô Phiếu chờ xuất trên Tổng quan kho hoặc **Công việc trong ngày**. Đối chiếu sản phẩm, lô, ô, đơn vị, số lượng và ngày giao. Kho không thấy phiếu nháp. |
| 6. Picking | Warehouse Staff | Lấy hàng tại các ô trên phiếu. Nếu lô, vị trí hoặc số thực lấy thay đổi, lưu sửa trên phiếu trước khi ghi sổ. Lần lưu đầu chuyển phiếu sang `IN_PROGRESS`, hiển thị là Đang xuất. Kho không đổi ngày giao. |
| 7. Post Goods Issue | Warehouse Staff | Ghi sổ phiếu `RELEASED` hoặc `IN_PROGRESS`. WMSD trừ tồn thực tế và cập nhật lượng đã giao. Đã xuất đủ thì kết thúc. Nếu tiếp tục giao phần dư, quay lại bước 4. Sales Staff dùng tab Giao một phần và Công việc trong ngày để lập lần xuất tiếp. |

### Nhánh thiếu hàng từ bước 2

| Bước | Người thực hiện | Thao tác và kết quả |
|---|---|---|
| 8. Create Purchase Request | Sales Staff | Kiểm tra nguồn hàng đang về rồi bấm **Tạo yêu cầu mua hàng**. Nếu đang sửa đơn, WMSD lưu nội dung mới và gửi bản sửa cho Store Owner. Màn lập đề nghị mở sẵn ghi chú và lượng thiếu theo đơn vừa lưu. Kiểm tra đề nghị rồi gửi duyệt riêng ở bước 9. |
| 9. Review Purchase Request | Store Owner | Duyệt thì sang bước 10. Nếu từ chối, Sales Staff chọn sửa yêu cầu ở bước 11 hoặc hủy ở bước 12. |
| 10. Purchase Process | Accountant | Chuyển sang [Hình 4a, bước 5](04-mua-hang.md) với đề nghị đã duyệt. Nhánh này kết thúc tại quy trình mua. Duyệt mua chưa tạo tồn để xuất. |
| 11. Update Customer Request | Sales Staff | Sửa sản phẩm hoặc số lượng của yêu cầu nháp. Quay lại bước 2 để kiểm tra lại. |
| 12. Cancel Customer Request | Sales Staff | Ghi lý do, hủy yêu cầu nháp và kết thúc. |

**Điều kiện bổ sung.** Yêu cầu sửa đề nghị ở bước 9 đi theo Hình 4a, bước 3 rồi gửi duyệt lại. Thao tác này khác với sửa yêu cầu khách hàng ở bước 11. Ở bước 7, Store Owner có quyền cũng có thể ghi sổ. Nếu ngừng giao phần dư, áp dụng BAN-02.

### Duyệt yêu cầu khách hàng đã sửa

Sales Staff có thể **Lưu nháp** để làm tiếp. Khi gửi ở bước 3 hoặc 8, bản đã sửa cần được Store Owner duyệt, kể cả khi đã lưu nháp trước đó hoặc mở lại đơn đã xác nhận. Ở bước 3, bấm **Xác nhận yêu cầu** để hệ thống kiểm tra đủ hàng trước khi gửi. Ở bước 8, có thể gửi ngay khi thiếu hàng.

Khi chờ duyệt (`PENDING_APPROVAL`), đơn chưa cam kết hay giữ hàng và chưa thể lập phiếu xuất. Store Owner mở yêu cầu, xem **Lịch sử** để đối chiếu thay đổi rồi chọn **Duyệt yêu cầu** hoặc **Yêu cầu sửa**. Người duyệt phải khác cả người lập và người gửi duyệt.

| Mục đích gửi duyệt | Khi Store Owner duyệt |
|---|---|
| Xác nhận để giao hàng (`CONFIRM`) | Hệ thống kiểm tra lại tồn khả dụng của các dòng ở phiên bản đang duyệt. Đủ hàng thì đơn chuyển sang `CONFIRMED`. Nếu thiếu hàng, đơn chưa được xác nhận. |
| Mua bổ sung phần thiếu (`PURCHASE`) | Đơn trở về `DRAFT` với nội dung đã duyệt. Khi đủ hàng, Sales Staff có thể xác nhận bản này. Nếu sửa tiếp, phải gửi duyệt lại. [Đề nghị bổ sung](04-mua-hang.md) có quyết định duyệt riêng. |

Khi chọn **Yêu cầu sửa**, Store Owner nhập lý do. Đơn về `DRAFT` để Sales Staff xem lý do, sửa rồi gửi lại. Quyết định trước chỉ áp dụng cho bản đã duyệt.

Mỗi lần gửi hoặc gửi lại bản sửa, Store Owner nhận thông báo in-app (`emailDelivery.status = SKIPPED`) qua chuông **Thông báo**. Khi Store Owner duyệt hoặc yêu cầu sửa, kết quả gửi đến người đã gửi phiên bản đó, kể cả khi một Sales Staff cùng kho gửi thay người lập. Thông báo có mã yêu cầu, kèm lý do nếu cần sửa. Chọn thông báo để mở chi tiết. Lưu nháp hoặc xác nhận trực tiếp không phát thông báo duyệt.

Với phiếu xuất bán trực tiếp (`DIRECT`), khi Sales Staff phát hành (`RELEASE_GOODS_ISSUE`), Warehouse Staff thuộc kho nhận thông báo phiếu chờ xuất. Khi phiếu bị hủy (`CANCEL_GOODS_ISSUE`) hoặc hoàn tất ghi sổ xuất (`POST_GOODS_ISSUE`), người lập phiếu và người lập yêu cầu khách hàng nhận thông báo (trừ chính người thực hiện thao tác). Khi ghi sổ phiếu nhập khác (`POST_OTHER_RECEIPT`) hoặc nhận hàng khách trả vào khu tập kết (`RECEIVE_CR`, `INSPECT_AND_RECEIVE_CR`) sinh lệnh cất `PUTAWAY`, Warehouse Staff nhận thêm thông báo yêu cầu cất hàng mới.

## Quy tắc nghiệp vụ

Sales Staff chỉ xem và xử lý yêu cầu thuộc kho được phân công, kể cả yêu cầu nháp do đồng nghiệp cùng kho lập. Điều kiện này áp dụng cho danh sách, tìm kiếm, thông báo, trang chi tiết và lịch sử. Hệ thống lưu kho của người lập vào `header.warehouseId` khi tạo đơn. Đơn giữ nguyên kho này nếu người lập chuyển kho. Đơn cũ chưa lưu kho dùng kho duy nhất được gán cho người lập và lưu lại kho khi cập nhật đơn. Nếu không xác định được kho, Sales Staff không thấy đơn. Tài khoản Sales Staff chưa được phân công kho không thể xem hoặc tạo yêu cầu. Tùy trạng thái, họ có thể sửa, kiểm tra khả dụng, xác nhận, mở lại, lập đề nghị bổ sung, lập phiếu xuất, chốt phần thiếu hoặc hủy yêu cầu. Hệ thống giữ nguyên người lập và ghi nhận người thực hiện từng thao tác. Nếu một người đã lưu thay đổi, người còn lại cần tải lại phiên bản mới trước khi lưu tiếp. [Đề nghị bổ sung](04-mua-hang.md) vẫn có quyền riêng, kể cả khi liên kết với yêu cầu khách hàng.

- **BAN-01 · Bước 2–3.** Xác nhận yêu cầu phải kiểm tra [tồn khả dụng](03-ton-kho.md). Lượng từ các dòng cùng sản phẩm không được kiểm tra độc lập để dùng trùng một nguồn.
- **BAN-02 · Bước 3–4 và 7.** Sales Staff bấm **Sửa yêu cầu** để đưa yêu cầu CONFIRMED về `DRAFT` và sửa, hoặc **Hủy yêu cầu**. Khi yêu cầu còn phiếu xuất `DRAFT` hoặc `RELEASED` (Chờ xuất) chưa có thao tác tiếp theo, WMSD vẫn cho sửa hoặc hủy. Trong cùng thao tác, WMSD hủy toàn bộ các phiếu đó, ghi lý do "Sửa yêu cầu khách hàng …" hoặc "Hủy yêu cầu khách hàng …: lý do", rồi nhả hàng đang giữ cho phiếu và cho yêu cầu. Màn hình liệt kê các phiếu sẽ bị hủy để người dùng xác nhận trước. Khi Warehouse Staff đã lưu một phiếu (`IN_PROGRESS`, Đang xuất) hoặc đã ghi sổ, không sửa hay hủy được yêu cầu nữa. Không hủy toàn bộ một yêu cầu đã xuất một phần. Phải xử lý nháp còn mở trước khi chốt phần thiếu và nhập lý do.
- **BAN-03 · Bước 4.** Không lập phiếu vượt phần chưa xuất sau khi tính các phiếu còn mở (`DRAFT`, `RELEASED`, `IN_PROGRESS`). Phiếu còn mở giữ phần hàng cho lần xuất này. Hủy phiếu chưa xuất hợp lệ trả lại phần đã giữ. Sales Staff chỉ thao tác trên phiếu xuất thuộc kho được gán, kể cả khi mở lại hoặc hủy yêu cầu dẫn đến hủy phiếu kèm theo. Sau khi phát hành, Sales Staff không sửa phiếu nữa nhưng vẫn hủy được phiếu chưa ghi sổ, ví dụ khi khách hoãn giao. Warehouse Staff sửa ô, lô, số lượng hoặc hủy phiếu đã phát hành chưa ghi sổ.
- **BAN-08 · Bước 4–5.** Với phiếu xuất lập trực tiếp từ yêu cầu khách hàng (`DIRECT`), Sales Staff cùng kho có thể xem, sửa, đổi ngày giao, phát hành hoặc hủy bản nháp. Quyền xem áp dụng cho danh sách, chi tiết, tìm nhanh và phiếu liên kết trên yêu cầu. Ngày giao đã qua phải sửa trước khi phát hành. Công việc trong ngày của Sales Staff xếp yêu cầu khách hàng đã xác nhận (Đã xác nhận, Giao một phần, và Hoàn tất khi bật hiện đã xong) theo ngày giao dự kiến. Yêu cầu Nháp chưa phải cam kết giao nên không hiện trên lịch. Lịch của Warehouse Staff xếp phiếu đã phát hành theo ngày giao của từng phiếu.
- **BAN-04 · Bước 5–7.** Hàng xuất bán phải thuộc cửa hàng, đúng sản phẩm, lô đã xác minh, chất lượng tốt, tại ô lưu trữ được lấy hoặc ô tập kết, và không bị khóa. Phiếu ưu tiên lô vào kho sớm hơn, nên hàng vừa nhận ở ô tập kết cũng được phân bổ. Trước ghi sổ kiểm tra lại trạng thái, phiên bản và lượng thực còn ở nguồn.
- **BAN-05 · Bước 4–5.** UC-92 chỉ áp dụng cho phiếu cần phê duyệt. Store Owner khác người lập duyệt phiếu chờ duyệt về nháp đủ điều kiện. Không áp bước này mặc định cho mọi yêu cầu khách hàng.
- **BAN-06 · Bước 1–7.** Hóa đơn nội bộ, trạng thái gửi hóa đơn và thu tiền không phải điều kiện xác nhận của luồng bán hàng này.
- **BAN-07 · Bước 4–7.** Không có phiếu xuất bán tự do. Phiếu xuất theo yêu cầu khách hàng chỉ do Sales Staff lập ở bước 4; Warehouse Staff không lập phiếu xuất bán và không được đọc hay lập yêu cầu khách hàng. Ngoài luồng bán hàng, hàng rời kho qua phiếu [trả nhà cung cấp](11-tra-nha-cung-cap.md) lập từ đơn trả đã được duyệt, hoặc [phiếu xuất khác](#phiếu-xuất-khác-chức-năng-hỗ-trợ) do Warehouse Staff lập.

## Tác động tồn kho

Ví dụ khách đặt 50 hộp. Cam kết 50 chưa làm giảm lượng vật lý. Khi xuất 30, kho giảm 30 và còn 20 phải giao. Nếu đóng phần thiếu hợp lệ, kho không bị trừ thêm 20.

## Phiếu xuất khác (chức năng hỗ trợ)

Không thuộc luồng chính Hình 1. Warehouse Staff mở `/goods-issues`, bấm **Tạo phiếu xuất** và chọn một trong hai loại. Không có loại xuất bán ở đây.

- **Xuất trả nhà cung cấp.** Chọn đơn trả `READY` rồi mở đơn trả đó. Phiếu xuất trả được tạo, lấy hàng, đóng gói và ghi sổ trên đơn trả theo [Hình 6](11-tra-nha-cung-cap.md).
- **Xuất khác.** Màn chọn sản phẩm giống màn lập yêu cầu khách hàng: tìm sản phẩm để thêm dòng, nhập số lượng và đơn vị, xem cột khả dụng. Khả dụng của một sản phẩm là phần nhỏ hơn giữa tồn tự do trên ô lưu trữ được lấy (không bị khóa kiểm kê) và khả dụng ròng sau khi trừ lượng đã cam kết cho yêu cầu khách hàng. Sản phẩm có khả dụng bằng 0 không được gợi ý, vì bước soạn hàng cũng chặn lấy hàng đã cam kết. Nhập mã chứng từ bên ngoài và lý do xuất (bắt buộc). WMSD lập phiếu `DRAFT` mã `PXK`, chưa giữ hàng.
- **Soạn hàng.** Trên phiếu nháp, Warehouse Staff chọn lô, ô nguồn, lượng và ô tập kết cho từng dòng, phân bổ đủ lượng của mọi dòng. WMSD lập lệnh soạn `PICK` giao cho chính người lập và giữ hàng ở ô nguồn. Người được giao xác nhận soạn thực tế, hàng chuyển sang ô tập kết, tổng tồn chưa giảm. Soạn đủ thì phiếu sang `PICKED`.
- **Ghi xuất.** Warehouse Staff nhập người nhận bàn giao (biển số xe tùy chọn) và xác nhận. WMSD trừ tồn ở ô tập kết theo lượng đã soạn, ghi bàn giao và chuyển phiếu sang `POSTED`.
- **Sửa và hủy.** Sửa số lượng hoặc hủy được khi phiếu còn `DRAFT` và lệnh soạn chưa bắt đầu. Hủy nhả phần hàng đang giữ.
- **Quyền.** Cần `goods_issue:create`; service chỉ cho vai trò `WAREHOUSE` và kho được gán. Store Owner kế thừa quyền này nhưng không lập phiếu xuất khác, không tạo lệnh soạn.

## Tìm phiếu xuất kho (UC-86)

Trên trang **Phiếu xuất kho**, nhập một phần số phiếu, mã tham chiếu, mã sản phẩm hoặc tên sản phẩm vào ô tìm kiếm. Có thể gõ tên sản phẩm không dấu. Mã tham chiếu có thể là số yêu cầu khách hàng, chứng từ nguồn, đơn trả nhà cung cấp hoặc số tham chiếu trên phiếu xuất khác.

`GET /goods-issues` nhận từ khóa qua `q`. API đối chiếu cả tên sản phẩm lưu trên phiếu và danh mục hiện tại. Kết quả chỉ gồm những phiếu người dùng có quyền xem và khớp các bộ lọc đang áp dụng. Danh sách và xuất Excel dùng cùng điều kiện trước khi phân trang.

## Đối chiếu với ứng dụng

**Gửi và duyệt bản sửa** dùng phiên bản hiện tại của yêu cầu. Khi có thay đổi chưa lưu, `POST /customer-requests/:id/confirm` nhận thêm `draft` để lưu và gửi duyệt cùng lúc. Nếu thiếu hàng hoặc phiên bản đã thay đổi, hệ thống giữ nguyên bản đã lưu. Khi mở đề nghị mua từ bản sửa, `POST /customer-requests/:id/update` nhận `submitForPurchase: true`. Sau khi lưu thành công, FE mở `/replenishments/create`. Chỉ mở màn này chưa tạo hoặc gửi đề nghị. Store Owner dùng quyền `customer_request:approve` để duyệt qua `POST /customer-requests/:id/approve` hoặc trả về kèm lý do qua `POST /customer-requests/:id/request-revision`.

Trường `requiresApproval` cho biết đơn có cần duyệt. `reviewPurpose` phân biệt `CONFIRM` và `PURCHASE`. `reviewStatus` cho biết tình trạng xét duyệt (`PENDING`, `APPROVED`, `REVISION_REQUIRED` hoặc `null`). `reviewReason` lưu lý do yêu cầu sửa. Đọc `workflowStatus` để biết đơn đã được xác nhận giao hàng hay chưa.

**Lịch sử từng yêu cầu** dùng `GET /customer-requests/:id/activity` với quyền `customer_request:read` và cùng phạm vi xem chi tiết. Các sự kiện xếp từ mới đến cũ, kèm thời gian, người thao tác, kết quả, lý do, trạng thái và phiên bản nếu có. Lịch sử chỉ hiện sự kiện của những phiếu xuất liên kết mà người xem được phép đọc. Phiên bản của phiếu xuất được phân biệt với phiên bản yêu cầu.

Khi có dữ liệu trước và sau thay đổi, người xem có thể đối chiếu thông tin khách hàng, ngày giao, địa chỉ, ghi chú, sản phẩm, đơn vị, số lượng và phần chốt thiếu. Với yêu cầu cũ, chỉ hiện thông tin đã ghi nhận. Nếu thiếu sự kiện tạo, hệ thống lấy người lập và thời điểm tạo từ yêu cầu. Hệ thống không dùng nội dung hiện tại để suy đoán dữ liệu của phiên bản cũ.

**Công việc trong ngày** (`/delivery-calendar`) là mục riêng trên sidebar, đứng ngay sau trang tổng quan. Trang tổng hợp theo quyền đọc từng nguồn và phạm vi kho. Trang mở vào danh sách việc của hôm nay, việc quá hạn chưa xong (tra lại 30 ngày) đứng riêng ở đầu. Lịch tháng thu nhỏ ở cột bên dùng để chọn ngày khác; ngày có việc có chấm, chấm cam là còn việc quá hạn. Từ mỗi dòng mở chứng từ gốc. Ngoài yêu cầu và phiếu xuất bán, lịch có [nhập mua](04-mua-hang.md), [khách trả](10-khach-tra.md) và [trả NCC](11-tra-nha-cung-cap.md). Mỗi nhóm tải tối đa 100 chứng từ trong khoảng ngày đang hiển thị. Khi có cảnh báo vượt giới hạn, xem danh sách nghiệp vụ để tra cứu đầy đủ.

Các đường dẫn chính trên FE gồm `/delivery-calendar`, `/customer-requests`, `/goods-issues`. API phát hành là `POST /goods-issues/:id/release`. Nút **Sửa yêu cầu** gọi `POST /customer-requests/:id/reopen`. Cả API này và `POST /customer-requests/:id/cancel` hủy kèm phiếu `DRAFT`/`RELEASED` trong cùng giao dịch và trả các phiếu đã hủy trong `resultRefs`. Danh sách phiếu xuất nhận `status` gồm nhiều trạng thái cách nhau bằng dấu phẩy, cùng `deliveryFrom` và `deliveryTo`. Danh sách yêu cầu khách hàng nhận `neededFrom` và `neededTo`. Phiếu xuất khác dùng `GET /goods-issues/other-options` (danh mục; thêm `warehouseId` để lấy khả dụng theo sản phẩm), `POST /goods-issues` (chỉ `issueKind: OTHER`), `POST /goods-issues/:id/picking-tasks`, `POST /picking-tasks/:id/confirm` và `POST /goods-issues/:id/post`. Gọi `picking-tasks` trên phiếu theo yêu cầu khách hàng trả 404.

[customer-request.service.js](../../src/modules/customer-requests/customer-request.service.js) · [customer-requests](../../src/modules/customer-requests) · [goods-issue.service.js](../../src/modules/goods-issues/goods-issue.service.js)
