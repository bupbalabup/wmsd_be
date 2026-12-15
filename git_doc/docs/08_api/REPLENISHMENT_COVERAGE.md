---
id: DOC-API-RR-COVERAGE-001
title: Cảnh báo yêu cầu bổ sung hàng
version: 2.0.0
phase: Implementation
domain: Replenishment
tags: [replenishment, warnings]
depends_on: [DOC-API-NATIVE-RUNTIME]
author: Codex
last_updated: 2026-12-09
---

# Cảnh báo yêu cầu bổ sung hàng

RR mới dùng nguồn thủ công. Người lập quyết định lượng đề nghị và giải trình khi có cảnh báo. Người duyệt độc lập duyệt theo lượng đã gửi. Phiếu lịch sử vẫn giữ nguồn để truy vết cho đến khi người lập lưu lại nội dung đang được phép sửa.

## Quyền mặc định

Sales có quyền `replenishment_request:create` và `replenishment_request:update` trong kho được giao. Sửa, gửi và rút RR chưa duyệt còn yêu cầu đúng người lập. Owner có quyền duyệt và hủy RR đã duyệt theo điều kiện của từng lệnh. Các lệnh tạo, sửa, gửi và rút nháp trả HTTP `403` cho Owner, kể cả với nháp cũ do tài khoản đó lập. Owner, Accountant và Sales có quyền đọc theo phạm vi hiện hành. Warehouse Staff theo dõi hàng sắp về qua PO. [Ma trận quyền](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md)

## Tùy chọn nhập phiếu

`GET /api/replenishments` (16/11/2026) chạy một aggregation trả trang và tổng: lọc `hasPurchaseOrder`/`poCreated` bằng `$lookup` sang `purchase_orders` theo `replenishmentRequestId` thay vì `distinct` toàn bộ PO. Mỗi dòng trả thêm `purchaseOrders[{_id,documentNo,workflowStatus}]` (chỉ PO còn hiệu lực; PO đã hủy không còn liên kết) và không trả `submissions` (chỉ chi tiết RR và `/submissions` có). Index mới `{documentKind, header.warehouseId, createdAt, _id}` phục vụ lọc theo kho.

`$lookup` đối chiếu `replenishmentRequestId` theo kiểu chuỗi và `ObjectId` lịch sử để MongoDB sử dụng được chỉ mục một phần `replenishmentRequestId_1` đã có. Lọc theo PO chưa hủy và tính hạn mức theo từng dòng áp dụng cho cả hai kiểu ID.

Từ 11/12/2026, danh sách nhận [`skuOrName`](NATIVE_MODEL_RUNTIME.md#tìm-chứng-từ-theo-sản-phẩm) và kết hợp đồng thời với `search` theo số đề nghị cùng các bộ lọc hiện có. Điều kiện sản phẩm và điều kiện còn hạn mức xét độc lập trên cùng RR. Tìm sản phẩm A đã đặt đủ vẫn trả RR nếu sản phẩm B còn hạn mức và truy vấn bật `hasRemainingForPo=true`.

- `status=APPROVED&hasRemainingForPo=true` lấy RR còn hạn mức theo từng dòng. Hạn mức bằng lượng duyệt trừ lượng trên PO chưa hủy, kể cả PO nháp. `hasPurchaseOrder=true` lấy RR có PO chưa hủy, kể cả RR đã đóng khi bỏ `status`.
- `hasOrderableRemainingForPo` cho biết RR đã duyệt còn hạn mức ở ít nhất một dòng có sản phẩm đang hoạt động. `blockedRemainingLines` gồm `{ lineId, productSku, productName, reason }` của các dòng còn hạn mức có sản phẩm đã ngừng hoạt động (`INACTIVE_PRODUCT`) hoặc thiếu trong danh mục (`MISSING_PRODUCT`). Mã và tên lấy từ danh mục, dùng giá trị đã lưu trên dòng hoặc `null` khi thiếu. Lệnh tạo PO kiểm tra lại trạng thái sản phẩm lúc gửi.

Trên FE, URL `status=approved` mở tab **Lập đơn mua** và gửi `status=APPROVED&hasRemainingForPo=true`. URL `status=has-po` mở tab **Đã có đơn mua** và chỉ gửi `hasPurchaseOrder=true` trong nhóm tham số trạng thái và cờ PO. RR đặt một phần có thể xuất hiện ở cả hai tab. Khi hết dòng đặt được, giao diện báo **Chưa thể lập đơn mua** kèm mặt hàng bị chặn. Khi còn dòng đặt được, hộp thoại cho chọn các dòng đủ điều kiện.

`GET /api/replenishments/options/lots?productId=<id>&warehouseId=<id>&page=1&limit=20` lấy quy cách thùng cho form RR. Mặc định page 1, limit 20, tối đa 100. Khi tạo, quyền là `replenishment_request:create`. Thêm `requestId=<id>` khi sửa, dùng `replenishment_request:update` và kiểm người lập, kho hiện tại, trạng thái còn sửa được và chưa có PO. Kho nhận phải đang hoạt động và nằm trong phạm vi của người dùng. Response `data: { items: [{ id, manufacturerLot, piecesPerCarton }], total, page, limit }` chỉ gồm lô VERIFIED của sản phẩm đang hoạt động, sắp theo mã lô. Đây là thông tin quy đổi trên danh mục sản phẩm, không chứa lượng tồn hoặc vị trí. FE dùng API này cho danh sách chọn lô, tải khi đã chọn kho và sản phẩm, tải thêm trang khi cuộn.

`GET /api/replenishments/options?mode=CREATE|FILTER` trả `data: { warehouses, products, sources: [] }`. Mỗi sản phẩm đang hoạt động có thêm `units: [{ id, code, name, isCarton, basePerUnit }]`. Danh sách gồm đơn vị gốc đang hoạt động với hệ số `"1"` và, cho mỗi đơn vị đang hoạt động, phiên bản quy đổi đang hiệu lực. Đơn vị thùng (30/11/2026): quy đổi cấp lô có `validFrom` hiệu lực mới nhất, nếu chưa có thì cấp sản phẩm. Đơn vị khác: cấp sản phẩm trước, nếu chưa có thì cấp lô. Khi trùng `validFrom`, ưu tiên `_id` giảm dần. `basePerUnit` là chuỗi thập phân. Chọn lô là tùy chọn, kể cả với đơn vị thùng (quyết định 29/11/2026): không chọn lô thì server tính bằng cùng thứ tự ưu tiên. Từ 10/12/2026 frontend chỉ hiện dòng quy đổi sang đơn vị gốc dưới ô số lượng khi đã chọn lô, vì chưa có lô thì chưa biết chắc số đơn vị gốc mỗi thùng. Khi đã chọn lô, quy đổi cấp lô được tra riêng theo lô đó. Endpoint giữ mảng `sources` rỗng để tương thích với frontend và bỏ truy vấn danh sách chứng từ nguồn.

Khi sửa, thêm `requestId=<id>` để kiểm quyền `replenishment_request:update` và điều kiện sửa RR như tùy chọn lô. `mode=FILTER` dùng quyền đọc, bao gồm tùy chọn `includePriceUnits=true` cho PO. Đánh giá RR đã lưu cần quyền đọc RR.

### Sản phẩm trên màn tạo mới

| Request | Dữ liệu trả về |
| --- | --- |
| `GET /api/replenishments/options?mode=CREATE&warehousesOnly=true` | `data: { warehouses }` gồm kho đang hoạt động trong phạm vi của người gọi. API chỉ truy vấn kho. Tham số `warehousesOnly` dùng riêng cho tạo mới. |
| `GET /api/replenishments/options/products?q=600x600` | `data: { items }` gồm tối đa 20 sản phẩm đang hoạt động, theo thứ tự ID tăng dần. Từ khóa có từ 1 đến 200 ký tự sau khi trim, khớp chuỗi con theo mã, tên hoặc kích thước dạng `<dài>x<rộng>` tính bằng mm (ví dụ `600x600`), không phân biệt hoa thường. Mỗi kết quả trả `id`, `sku`, `name`, `baseUnit`, kích thước và tối đa một URL ảnh. |
| `GET /api/replenishments/options/products/:productId` | `data` chứa thông tin một sản phẩm đang hoạt động theo ObjectId, cờ `wholeBaseUnits` và `units` theo các quy tắc ở trên. ID hợp lệ của sản phẩm đã ngừng hoạt động hoặc không tồn tại trả HTTP 404. |

Cả ba request yêu cầu `replenishment_request:create`. Form gọi tìm kiếm sau 300 ms khi nhập hoặc ngay khi nhấn Enter, rồi gọi chi tiết khi chọn kết quả. Form thêm dòng sau khi nhận được UOM và giữ nội dung đang nhập khi tải chi tiết lỗi. Danh sách lô và gợi ý số lượng dùng kho và sản phẩm của dòng đã thêm như mô tả dưới đây.

### Danh sách chứng từ nguồn

`GET /api/replenishments/options/sources` đã gỡ và trả HTTP 404. Client tạo hoặc sửa RR có thể bỏ `lines[].source` hoặc gửi `{ "triggerType": "MANUAL_OTHER" }`. Chi tiết RR và lịch sử gửi duyệt vẫn trả nguồn đã lưu nếu có.

## Gợi ý số lượng lazy (29/11/2026)

Cập nhật 10/12/2026 (yêu cầu người dùng "bỏ đề xuất số lượng đi"): FE không còn gọi API này và không hiện dòng "Đề xuất … · Áp dụng" dưới ô số lượng của đề nghị bổ sung. API vẫn giữ nguyên cho client khác.

`POST /api/replenishments/suggestions` tính lượng gợi ý khi thêm dòng, đổi kho nhận trên RR mới hoặc mở nháp đã có dòng. Client gọi `POST /api/replenishments/evaluate` để xem cảnh báo trước khi lưu hoặc gửi duyệt.

- **Quyền và phạm vi**: tạo mới cần `replenishment_request:create`; sửa phiếu (`requestId`) cần `replenishment_request:read` và kiểm quyền truy cập phiếu giống `POST /evaluate`. Kho nhận phải đang hoạt động và thuộc phạm vi `requireWarehouseAccess(user, warehouseId)`.
- Body gồm `{ warehouseId, requestId?, lines: [{ productId, source? }] }`. `lines` có từ 1 đến 100 dòng. Nếu có `source`, `triggerType` phải là `MANUAL_OTHER`.
- `data` trả theo thứ tự dòng, gồm `lineNo`, `productId`, `basis: "MIN_STOCK"`, `suggestedQtyBase`, `availableQtyBase`, `minimumQtyBase` và `status` (`OK`, `NO_THRESHOLD` hoặc `PRODUCT_INACTIVE`). Các lượng là chuỗi thập phân theo đơn vị gốc hoặc `null`.
- Lượng gợi ý là `max(0, minimumQty - availableQty)` tại kho đã chọn. Kho chưa có ngưỡng dương trả `NO_THRESHOLD`. Sản phẩm ngừng hoạt động hoặc thiếu trả `PRODUCT_INACTIVE`. Hai trạng thái này có `suggestedQtyBase: null`.

## Đánh giá cảnh báo

`POST /api/replenishments/evaluate` đọc một snapshot giao dịch. Body gồm `warehouseId`, `neededOn` (ngày lịch Asia/Saigon dạng YYYY-MM-DD), `lines[]` và `requestId` tùy chọn. Form mới cần `replenishment_request:create`. Đánh giá phiếu đã lưu cần `replenishment_request:read` và quyền truy cập phiếu. Kho nhận phải đang hoạt động và thuộc phạm vi của người dùng.

Mỗi dòng có `productId` và có thể có `id`, `source`, `lotId`, `enteredUnit`, `enteredQty` và `reasonNote`. `enteredUnit` mặc định là đơn vị gốc khi preview chỉ gửi lượng. Nếu gửi lượng và đơn vị, server quy đổi sang đơn vị gốc theo quy đổi hiệu lực hoặc snapshot tương ứng của dòng đã lưu. Lô đã chọn giới hạn tồn khả dụng hiển thị trong kho nhận và các kho khác.

`POST /evaluate` nhận các loại nguồn lịch sử sau để client có thể đánh giá lại RR cũ.

- `MANUAL_OTHER` là nguồn mặc định. `STOCK_THRESHOLD` là loại lý do theo ngưỡng sản phẩm/kho.
- `SALES_SHORTAGE` gửi `documentType` là `warehouse_issue_requests`, cùng `documentId`, `itemId` và `version`. Server kiểm quyền đọc, dòng nguồn hợp lệ và sản phẩm khớp. WIR giữ tham chiếu WIR và thêm liên kết SO gốc. Khi gửi lại, dùng các trường đầu vào của source, bỏ ba trường SO do server bổ sung.
- `STOCKTAKE_LOW_STOCK` gửi `documentType: "stocktakes"`, `documentId` và `version`. Server kiểm quyền đọc, sản phẩm, kho nhận và kiểm kê đã chốt có thời điểm hoàn tất.

Từ 14/12/2026, API đánh giá từ chối nguồn `SALES_SHORTAGE` trỏ thẳng tới `sales_orders` với HTTP 400. Nguồn WIR vẫn phải qua kiểm tra quyền và dòng nguồn, kể cả kiểm tra loại đơn liên quan. Nhân viên bán hàng lập RR cho đơn `SIMPLE` theo [quy trình từ đơn nháp](#yêu-cầu-mua-hàng-từ-đơn-bán-simple).

Response `data` là mảng theo thứ tự dòng đầu vào.

| Trường | Giá trị |
| --- | --- |
| `lineNo`, `productId`, `source`, `evaluatedAt` | Số dòng từ 1, sản phẩm, nguồn đã đối chiếu và thời điểm đánh giá ISO 8601. |
| `availableQtyBase` | Tồn GOOD sở hữu STORE ở vị trí STORAGE hoạt động và có thể lấy, theo lô VERIFIED. Đã trừ giữ hàng, công việc chuyển vị trí chưa thực hiện và hàng bị giữ do lỗi. Bỏ qua vị trí đang khóa kiểm kê. |
| `minimumQtyBase`, `targetQtyBase` | Ngưỡng và mục tiêu của sản phẩm tại kho nhận. Cả hai là `null` nếu kho chưa cấu hình. |
| `pendingRequestQtyBase`, `relatedRequests` | Tổng lượng RR đang mở và danh sách `{ id, documentNo, workflowStatus, qtyBase }` theo phiếu. Owner, Accountant và người lập phiếu liên quan xem được chi tiết trong kho có quyền. Tổng lượng vẫn tính cả phiếu bị ẩn chi tiết. |
| `incomingQtyBase`, `incomingPurchaseOrders` | Tổng lượng PO còn phải nhận và danh sách `{ id, documentNo, workflowStatus, expectedOn, outstandingQtyBase }` theo PO cùng kho. `expectedOn` là ISO 8601 hoặc `null`. Từ 10/12/2026, dòng PO đặt theo hộp tính số hộp còn chờ (hộp đã nhận theo số viên/hộp của lô) rồi ước ra đơn vị gốc bằng hệ số của PO. |
| `otherWarehouseAvailableQtyBase`, `restrictedOtherWarehouseQtyBase`, `otherWarehouseOptions` | Tồn khả dụng tại các kho khác đang hoạt động. Tùy chọn `{ warehouseId, qtyBase }` chỉ hiện cho kho có quyền. Tổng hạn chế là phần ở các kho còn lại. |
| `warnings`, `warningRequired` | Danh sách mã cảnh báo. `warningRequired` là `true` khi có ít nhất một mã. |

Các lượng trong response là chuỗi thập phân theo đơn vị gốc. Hàng ở RECEIVING, STAGING và hàng SUPPLIER giữ hộ nằm ngoài tồn khả dụng. Tồn kho khác dùng để tham khảo. FE (10/12/2026, yêu cầu người dùng "phải theo đơn vị của đơn hàng") hiển thị mọi lượng trong hộp thoại cảnh báo trước khi gửi duyệt theo đơn vị của dòng: dòng nhập theo hộp hiện "51 Hộp + 2 Viên", đơn vị khác chia theo hệ số của dòng, dòng nhập theo đơn vị gốc giữ nguyên. API không đổi.

### Điều kiện phát cảnh báo

- `OPEN_REQUEST` khi có lượng trên RR `DRAFT`, `SUBMITTED` hoặc phần duyệt còn có thể đặt của RR `APPROVED` cùng sản phẩm và kho nhận. PO nháp vẫn tính lượng qua RR. PO `OPEN` hoặc `PARTIAL` trừ lượng đã đặt khỏi lượng duyệt. Khi PO ở trạng thái kết thúc, phần duyệt chưa đặt trên RR đó thôi phát cảnh báo. Loại chính `requestId` đang đánh giá.
- `INCOMING_PO` khi PO `OPEN` hoặc `PARTIAL` cùng sản phẩm và kho nhận còn lượng dương sau khi lấy lượng đặt trừ lượng hủy và lượng nhập `POSTED`. Tính cả PO dự kiến sau `neededOn` hoặc chưa có ngày dự kiến. Loại PO liên kết trực tiếp với `requestId` đang đánh giá.
- `STOCK_SUFFICIENT` khi tồn khả dụng đạt `minimumQtyBase` lớn hơn 0. Với kho chưa cấu hình ngưỡng hoặc ngưỡng tối thiểu bằng 0, so tồn với lượng đề nghị sau quy đổi. Preview thiếu lượng trong trường hợp này sẽ bỏ qua phép so.

### Lưu, gửi duyệt và đặt mua

`POST /api/replenishments` (`SAVE_DRAFT` hoặc `SUBMIT`) và `PUT /api/replenishments/:id` tính lại cảnh báo. Dòng có cảnh báo cần `independentNeedConfirmed: true` và `independentNeedReason` khác rỗng. Người lập nhập lượng dương hợp lệ theo đơn vị và quy cách. `triggerReason` ở cấp phiếu là bắt buộc. `reasonNote` tùy chọn, tối đa 2.000 ký tự sau khi trim. Sửa cùng ID dòng và bỏ `reasonNote` sẽ giữ lý do đã lưu. Gửi `reasonNote: null` để xóa. `neededOn` phải từ hôm nay theo giờ Việt Nam hoặc giữ ngày đã lưu. Mã RR chứa mã kho nên `warehouseId` của phiếu đã lưu được cố định.

Tạo hoặc sửa RR trả HTTP 400 nếu gửi nguồn ngoài `MANUAL_OTHER`. Khi người lập lưu lại RR cũ, dòng cập nhật dùng `MANUAL_OTHER`, giữ ID nếu gửi ID dòng và lưu `sources: []`. Bản chụp gửi duyệt trước đó giữ nguồn lịch sử.

`POST /api/replenishments/:id/submit` đánh giá lại. Có thể gửi `evaluations: [{ lineId, independentNeedConfirmed, independentNeedReason }]` để bổ sung xác nhận cho từng dòng. Trường bỏ qua lấy giá trị đã lưu. Snapshot gửi duyệt giữ nguồn, lượng khả dụng, lượng RR mở, lượng PO còn phải nhận, ngưỡng, mục tiêu và giải trình tại lúc gửi.

Gửi thẳng một nháp lịch sử đã lưu dùng nguồn cũ để đánh giá. Nếu phiên bản nguồn khác phiên bản đã lưu, API trả HTTP 409 `ERR-RR-409-004` với `invalidLines[].reason: "SOURCE_VERSION_CHANGED"`. Người lập có thể mở nháp, lưu lại dưới dạng nhu cầu thủ công rồi gửi duyệt.

Thiếu xác nhận khi có cảnh báo trả HTTP 409 `ERR-RR-409-004` kèm `details.requiresReview`, `latestEvaluations` và `invalidLines`. Giao dịch lưu toàn bộ hoặc rollback. Thử lại khi chưa rõ kết quả cần cùng key và payload. Sửa payload sau khi đã xác định kết quả dùng key mới.

`POST /api/replenishments/:id/review` duyệt theo bản đã gửi. Người duyệt có thể gọi `POST /evaluate` để xem cảnh báo hiện tại. Khi duyệt cần người quyết định khác người lập, xét mọi dòng, đúng đơn vị gốc và lượng duyệt bằng đúng lượng đề nghị (03/12/2026; muốn đổi lượng thì yêu cầu sửa). PO tạo, sửa nháp và phát hành dựa trên RR `APPROVED`, bản và quyết định duyệt còn hiệu lực, sản phẩm/NCC hoạt động và lượng PO trong trần từng dòng.

`POST /api/replenishments/:id/cancel` dùng `expectedVersion`, `operationKey` và `reason`. RR `DRAFT` hoặc `SUBMITTED` cần quyền `replenishment_request:update` và người gọi phải là người lập. RR `APPROVED` cần quyền `replenishment_request:approve`. RR có PO liên kết đi theo quy trình xử lý PO. Lệnh lưu trạng thái trước khi hủy trong `operation_records.statusBefore` để kiểm lại đúng quyền khi gửi lại cùng mã thao tác. API danh sách và chi tiết trả `cancelReason`, `cancelledBy`, `cancelledAt` và `cancelledByUser: { id, fullName }` khi tìm được người hủy.

#### Sửa đề nghị đã duyệt (08/12/2026)

Theo quyết định D3 của kế hoạch đổi luồng mua và nhập hàng, `PUT /api/replenishments/:id` cho người lập có quyền `replenishment_request:update` và quyền vào kho sửa RR `DRAFT`, `SUBMITTED` hoặc `APPROVED` khi chưa có PO còn hiệu lực. PO nháp cũng chặn sửa, trả HTTP 400 `Đã có đơn mua <mã PO>`. Sau khi hủy PO liên kết cuối cùng, RR đủ điều kiện sửa lại. Tra sản phẩm và lô theo `requestId` dùng cùng điều kiện, chỉ đọc dữ liệu.

Lưu RR `APPROVED` đánh giá lại nhu cầu, tăng phiên bản và tạo bản chụp gửi duyệt mới ở trạng thái `SUBMITTED`. Cùng giao dịch đó, BE xóa `header.approvedRevision`, `header.latestDecisionId` và `items[].approvedQtyBase`. Các quyết định đã có vẫn nằm trong `approvals`. Lưu và duyệt dùng `expectedVersion`, nên bản cũ trả HTTP 409. Gửi lại cùng `operationKey` và payload trả biên nhận cũ sau khi kiểm lại quyền, kho và người lập.

`GET /api/replenishments/:id` trả `approvalEdits` mới nhất trước. Mỗi mục có `{ id, editedAt, editedBy: { id, fullName }, versionBefore, versionAfter }`. BE lấy tên từ tài khoản, rồi từ tên đăng nhập lúc ghi nhật ký, cuối cùng dùng “Chưa rõ”. Mảng rỗng khi chưa có lần sửa sau duyệt được ghi nhật ký. Dùng `header.latestDecisionId` để xác định quyết định hiện hành và dùng `approvals` để hiển thị các quyết định trước đó.

### Tương thích

Các input `evaluationKey` và `quantityAdjustmentReason` của RR, `evaluations` của lệnh review RR và các lệnh PO vẫn nhận theo schema cũ và bị bỏ qua. `POST /evaluate` trả hợp đồng cảnh báo mới. FE hiện vẫn đọc các trường lượng thiếu, token và lượng đề xuất theo hợp đồng trước. Màn hình cần cập nhật để hiển thị đúng từng loại cảnh báo và bỏ giới hạn lượng đề nghị phía FE.

Các snapshot coverage đời cũ có thể còn trên dữ liệu đã lưu. Khi tạo PO, transaction cập nhật `updatedAt` của RR nguồn. Nếu lệnh tạo PO chạy cùng lúc với lệnh sửa RR, cả hai cùng ghi một RR và MongoDB thử lại giao dịch gặp xung đột. Lệnh thử lại kiểm tra PO liên kết hoặc trạng thái RR mới nhất. Xem [hướng dẫn migration lịch sử](../09_phat_trien/DB_PHASE_ONE.md) và [nhật ký kiểm chứng](../../change_logs.md).

## Yêu cầu mua hàng từ đơn bán SIMPLE

`POST /api/replenishments` nhận `salesOrderId` tùy chọn ở đầu body, dưới dạng mã chứng từ hoặc ObjectId lịch sử. Người gọi cần `replenishment_request:create`, `sales_order:update`, là người tạo SO `SIMPLE` đang `DRAFT` và có quyền tại kho nhận đang hoạt động. Đơn ngoài phạm vi trả 404. Sai luồng hoặc trạng thái trả 400. Các dòng vẫn dùng `MANUAL_OTHER` và qua quy tắc cảnh báo hiện có. `PUT /api/replenishments/:id` từ chối trường `salesOrderId` trong body. Liên kết đã lưu được giữ khi sửa.

Một SO có tối đa một RR trong các trạng thái `DRAFT`, `SUBMITTED`, `APPROVED`, `CLOSED`. RR `REJECTED` và `CANCELLED` giữ liên kết để tra lịch sử và cho phép lập RR thay thế khi SO còn Nháp. Cùng `creationKey` và payload trả biên nhận cũ sau khi kiểm lại quyền, kể cả sau khi SO đổi trạng thái. Key khác đụng RR hiện hành trả 409 `ERR-RR-409-005`. Cảnh báo đánh giá vẫn trả `ERR-RR-409-004`. FE tải lại [chi tiết SO](sales-orders/README.md#replenishment-for-simple-orders) khi gặp `ERR-RR-409-005`.

`GET /api/replenishments/:id` trả `salesOrder: { id, documentNo, workflowStatus }` khi người gọi có `sales_order:read` và đọc được SO liên kết. RR lịch sử trả cùng trường theo quyền. Danh sách RR và `header` trong DTO chi tiết ẩn ID SO lưu nội bộ.

Chi tiết RR trả `purchaseOrders` có liên kết đúng RR qua `replenishmentRequestId` hoặc dấu vết nguồn lưu trên PO lịch sử, gồm PO hủy để đối chiếu. `purchaseLineLinks` tính tiến độ cho các PO chưa hủy. Từ 10/12/2026, với dòng PO đặt theo hộp, `receivedQtyBase` là số hộp đã nhận (mỗi lô theo số viên/hộp của lô) nhân hệ số của PO, cùng thang với `linkedQtyBase` và lượng duyệt; kèm `countsCartons` và `receivedCount` (số hộp đã nhận). Nhờ vậy dòng RR báo "Đã nhận đủ" khi nhận đủ số hộp, dù lô thực nhận khác số viên/hộp mặc định. Xem ngày dự kiến và các lượng theo dòng qua API chi tiết PO trong phạm vi quyền của người gọi. RR, PO và nhập hàng ở khu nhận chưa tạo giữ cho SO. Giữ hàng chỉ được tạo khi xác nhận SO thành công với tồn đã lên kệ.

Cài [index Phase 6](../09_phat_trien/DB_PHASE_ONE.md#index-rr-từ-đơn-bán--09122026) trước khi mở API trên DB triển khai.
