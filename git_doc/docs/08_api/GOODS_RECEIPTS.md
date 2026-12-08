# GoodsReceipt API

## Receiving corrections — 20 November 2026

The typed FAILED_DELIVERY list applies the same Sales-order ownership predicate as the unified list and detail before counting and pagination. Typed and unified TRANSFER receipt lists and details keep destination warehouse scope and also apply the BF04 linked-demand scope for Sales. Sales sees receipt identity and status metadata only, plus the authorized transfer request reference on detail. Operational lines, quantities, location/balance IDs and evidence are not returned; shared evidence and document-line lookups do not grant Sales broader receipt access.

OTHER evidence may be attached only in DRAFT (create permission) or POSTED (reverse permission). Both evidence APIs recheck the state in the transaction that updates the receipt version; PENDING_APPROVAL and APPROVED reject attachment so approval remains valid. The detail page exposes Hoàn tác for the reverse capability, checks fresh preflight/version, requires reason and evidence, and preserves the exact command/key after an uncertain response. Posting and reversal refresh inventory, location and lot caches.

The custody destination picker filters CUSTODY/QUARANTINE on the server and reads every page with the existing 100-row API limit. A failed page produces an error and disables posting rather than offering an incomplete list. No collection/index migration or shared-database write is required.

Mọi API có tiền tố `/api`. Một collection `goods_receipts`; mỗi router cố định `documentKind` và chỉ trả phiếu thuộc loại đó. ID loại khác trả `404`; thiếu quyền trả `403`; ngoài kho được giao trả `403`. Quyền được kiểm trước truy vấn và trước lệnh ghi, cùng phiên bản, trạng thái và nguồn nghiệp vụ.

| Loại | List, detail | Quyền đọc | Nơi tạo và quyền ghi |
|---|---|---|---|
| `PURCHASE` | `GET /goods-receipts/purchase`, `GET /goods-receipts/purchase/:id` | `goods_receipt_inspection:read` | Kiểm nhận mua; `goods_receipt_inspection:post/update/reverse`. |
| `CUSTOMER_RETURN` | `GET /goods-receipts/customer-return`, `GET /goods-receipts/customer-return/:id` | `customer_return:read` | `/customer-returns/:id/receipt`; `customer_return:post`. |
| `FAILED_DELIVERY` | `GET /goods-receipts/failed-delivery`, `GET /goods-receipts/failed-delivery/:id` | `failed_delivery:read` | `/failed-deliveries/:id/receipt`; `failed_delivery:inspect/post`. |
| `TRANSFER` | `GET /goods-receipts/transfer`, `GET /goods-receipts/transfer/:id` | `stock_transfer:read` | `/warehouse-transfers/...` nhận tại kho đích; `stock_transfer:receive`. |
| `OTHER` | `GET /goods-receipts/other`, `GET /goods-receipts/other/:id` | `goods_receipt_other:read` | Các lệnh bên dưới. |

List nhận `page` (mặc định 1), `limit` (mặc định 10, tối đa 100), `warehouseId` và `status`. Kết quả `{items,total,page,limit}`. Purchase còn nhận `purchaseOrderId`. BE chỉ truy vấn kho được phân công, Owner xem các kho. DTO trả ObjectId và Decimal128 dưới dạng chuỗi.

## Danh sách gộp và chi tiết

- `GET /goods-receipts` trả `{items,total,page,limit}`. Bộ lọc `kind`, `status`, `warehouseId`, `purchaseOrderId`, `q` (tìm theo số phiếu) và `from`/`to` (ISO 8601 theo `createdAt`) chạy trước phân trang. Mỗi dòng trả `documentKind`, header kèm tên kho/NCC nếu có, `lineCount` và `totalQtyBase` dạng chuỗi thập phân.
- `totalsByBaseUnit` gồm `{unit, quantity}`: tổng `qtyBase` theo từng `baseUnitSnapshot`, với `quantity` là chuỗi thập phân và `unit` là `null` nếu thiếu đơn vị. Mảng rỗng khi phiếu không có dòng; `totalQtyBase` được giữ để tương thích.
- Danh sách gộp áp dụng quyền đọc từng loại. Accountant có phạm vi toàn kho cho phiếu mua. SALES chỉ thấy phiếu khách trả từ yêu cầu do chính mình lập trong phạm vi kho. Nếu lọc loại nằm ngoài quyền đọc, kết quả rỗng.
- `GET /goods-receipts/:id` xác định loại từ collection chung và áp dụng cùng quyền với chi tiết từng loại. Dòng phiếu trả hàng và giao thất bại lấy phẩm cấp, vị trí nhận từ giao dịch ghi tồn. Chi tiết phiếu (`PURCHASE`, `OTHER`, `CUSTOMER_RETURN`, `FAILED_DELIVERY`, `TRANSFER`) còn bổ sung dữ liệu đọc từ danh mục hiện hành trên từng dòng qua `enrichLineItems`: `productSkuSnapshot`, `productSpec` (`sku`, `name`, `manufacturerCode`, `material`, `surface`, `color`, `lengthMm`, `widthMm`, `heightMm`, `description`, `baseUnit`, `wholeBaseUnits`), `lotSpec` (`manufacturerLot`, `tone`, `calibre`, `piecesPerCarton`), `destinationLocationCode` và `destinationLocationName`. Chi tiết điều chuyển trả `header.transferRequestId` để mở yêu cầu nguồn qua phiếu xuất.

## Transfer receipt and automatic putaway — 17 November 2026

Receiving a TRANSFER remains a destination operation in `/receipts`, independent
of the dispatcher. Posting GOOD lines automatically creates one OPEN ITR/PUTAWAY
TO in the same transaction. The TO waits for destination STORAGE choices on its
separate page; receipt posting never invents a storage target. All-DAMAGED receipts
remain in quarantine with defect records and need no PUTAWAY. The transfer request
groups linked receipts/dispatches under Đơn phiếu and TOs under Nhiệm vụ. Exact
full completion is automatic after related tasks/variance checks; stopping a short
transfer remains explicit with a reason. See [BF04 lifecycle and task API](transfers/BF04_API.md#main-flow).
### Purchase and transfer put-away queue (8 December 2026)

Posting a purchase receipt now creates one OPEN ITR and PUTAWAY order for the accepted GOOD lines in the same transaction, including approved custody accepted into ownership. Posting records stock at RECEIVING. Confirmation moves the quantity to STORAGE and records PURCHASE_PUTAWAY. A reversal cancels an unplanned OPEN task and its requirement atomically. A completed put-away remains a dependent document.

The warehouse screen at /putaways reads GET /warehouse-transfers/tasks with status (OPEN by default, CONFIRMED or CANCELLED), page, limit and optional search q across requirement, source receipt and task numbers before pagination. Each row returns the requirement number (requirementNo), task ID, source receipt, source kind and warehouse. The list labels the put-away purpose from the source kind. List, detail and confirmation use stock_transfer:read and stock_transfer:receive within warehouse scope. Purchase receipt detail returns putawayTaskId for authorized operators. Existing posted purchase receipts without a requirement retain the relocation action. Opening the list never backfills tasks.

## Kiểm hàng, hàng tạm giữ và hàng đợi ghi nhập

- `GET /goods-inspections` và chi tiết trả `items`, `arrival`, `receipts` và `custodyReceipts`. `GET /purchase-orders/:id/inspection-context` trả `purchaseOrder.items`, hạn mức theo đơn vị gốc, lô đã xác minh và vị trí kho. `products[]` trả thông tin sản phẩm, `baseUnit` và `wholeBaseUnits` để FE hiển thị quy cách và kiểm số lượng. Dòng kiểm (tạo/sửa) nhận `enteredUnit` tùy chọn. Khi bỏ trường này, BE dùng mã trên dòng kiểm đã lưu nếu có, rồi đến đơn vị gốc của sản phẩm. Xem [quy tắc giữ quy đổi và chọn đơn vị](CONVERSIONS.md). Dòng nháp nhận `receivingLocationId` tùy chọn cho quyết định `ACCEPT` tại vị trí `RECEIVING` cùng kho. Khi chốt, `destinations` tham chiếu ID dòng kiểm đã lưu. `resultRefs` trả ID phiếu nhập mua và phiếu tạm giữ phát sinh.

| Trường trong context kiểm hàng | Kiểu | Ý nghĩa |
|---|---|---|
| `cartonUnits` | Mảng mã | Các mã hộp đang hoạt động. |
| `inactiveCartonUnits` | Mảng mã | Các mã hộp đã tắt, dùng để nhận diện dòng đã lưu. |
| `products[].baseUnitAvailable` | Boolean | Mã đơn vị gốc tồn tại và đang hoạt động. |
| `purchaseOrder.items[].inactiveInspectionUom` | Đối tượng `{ code: string, isCarton: boolean }`, có điều kiện | Chỉ có khi PO đang mở nhận và mã đo của chính dòng PO đã tắt nhưng thuộc nhóm đơn vị gốc hoặc hộp. Khi lưu, BE kiểm tiếp quy đổi của lô thực nhận. |
- `GET /custody-receipts` dùng `goods_receipt_inspection:read`, nhận `status=DRAFT|POSTED|CANCELLED|REVERSED|CLOSED`, `warehouseId`, `purchaseOrderId`, `page`, `limit`. `CLOSED` được chấp nhận để tương thích bộ lọc cũ. Lọc PO theo hàng đến và biên bản kiểm. Chi tiết trả `sourceInspection`, mã PO, tên kho/NCC và vị trí đã ghi lấy theo giao dịch tồn. `POST /custody-receipts/:id/post` nhận `handedOverBy` tùy chọn (bỏ trống, rỗng hoặc null đều được) và yêu cầu vị trí `CUSTODY` hoặc `QUARANTINE` cho mỗi dòng. Có thể gửi quy cách cho hàng đã mở thùng hoặc hàng lẻ. Thể tích thực đo là tùy chọn khi đủ dữ liệu ước tính.
- `GET /purchase-receiving/queue` dùng `goods_receipt_inspection:read`. `stage` nhận `DRAFT_INSPECTION`, `AWAITING_POST` hoặc `CORRECTION`. Bộ lọc gồm `warehouseId`, `purchaseOrderId`, `page`, `limit` và `q` theo mã chứng từ của stage tương ứng.
- `GET /purchase-orders/:id/receiving-summary` trả `documents` gồm `INSPECTION`, `GR_PURCHASE` và `CUSTODY_RECEIPT`. `openWork` đếm `draftInspections` và `draftReceipts`. Lượng đã nhận trên PO tăng ngay khi phiếu nhập mua được ghi sổ.

`GET /goods-inspections` cần `goods_receipt_inspection:read`. Danh sách nhận `status=DRAFT|CONFIRMED|CANCELLED`, `warehouseId`, `purchaseOrderId`, `page`, `limit` và `q` tùy chọn dài 1–100 ký tự sau khi trim. `q` tìm đoạn chữ theo mã phiếu kiểm, số phiếu giao hoặc tên người giao từ hồ sơ hàng đến cùng kho. Phiếu cũ có số phiếu giao hoặc tên người giao trực tiếp trên header vẫn tìm được. Tìm kiếm không phân biệt hoa thường và coi ký tự regex là ký tự thường. Bộ lọc phạm vi được áp trước khi tính `total` và phân trang theo `createdAt DESC, _id DESC`. FE về trang 1 khi đổi từ khóa hoặc trạng thái, và dùng cùng bộ lọc để xuất Excel. `q` của hàng đợi ghi nhập tiếp tục tìm theo mã chứng từ của stage tương ứng.

Nếu mất phản hồi khi lưu nháp hoặc chốt kiểm, giữ màn hình đang mở và chọn **Thử lại**. FE gửi lại đúng payload và khóa ở bước còn chờ. Khi đã lưu nháp thành công, lần thử lại chốt kiểm chỉ gửi lệnh chốt. Dùng `resultRefs` từ biên nhận để mở lại đúng phiếu nhập hoặc phiếu tạm giữ.

### Lựa chọn trên form Kiểm hàng

| Trường | Lựa chọn và mã gửi từ form tạo, sửa nháp hoặc sửa kết quả |
|---|---|
| Chất lượng | **Đạt chuẩn** (`GOOD`), **Cần xử lý** (`PENDING`) |
| Bao bì | **Nguyên thùng** (`SEALED`), **Thùng mở/rách** (`OPENED`), **Hàng lẻ** (`LOOSE`) |
| Quyết định | **Nhận hàng** (`ACCEPT`), **Tạm giữ** (`CUSTODY`) |

Mỗi dòng **Hàng lẻ** (`LOOSE`) phải nhập theo đơn vị gốc dùng để đếm hàng rời, ví dụ **Viên**. Đơn vị thùng (`isCarton: true`) bị chặn. Form báo lỗi tại dòng sai đơn vị. API trả `400` khi tạo, cập nhật hoặc tạo bản kiểm thay thế có dòng sai đơn vị. Khi chốt kiểm, API kiểm tra lại đơn vị trên dòng đã lưu, nên bản nháp cũ phải được sửa trước khi chốt.

Chọn **Cần xử lý** tự đặt **Tạm giữ**. Mọi lần chuyển quyết định sang **Tạm giữ** đều bỏ bãi tiếp nhận. Người kiểm có thể ghi lý do vào `handlingNote`. API dùng các mã đã lưu để đọc và xử lý chứng từ cũ. Form cho lưu các chỉnh sửa khác trên nháp có dòng **Từ chối** (`REJECT`) và yêu cầu xử lý dòng đó trước khi tách dòng, chốt hoặc gửi bản sửa. Xem [quy tắc đóng gói và thể tích](NATIVE_MODEL_RUNTIME.md#mua-và-nhập) cho cách phân biệt thùng mở với viên rời.

## Chi tiết phiếu nhập mua

`GET /goods-receipts/purchase/:id` bổ sung `header.supplierName` và `header.warehouseName` theo tên hiện tại của NCC và kho trên phiếu. BE lấy các tên sau khi kiểm quyền và phạm vi đọc phiếu. Màn chi tiết dùng trực tiếp dữ liệu này trong phần thông tin chung.

`header.postedAt` là thời điểm ghi sổ (chuỗi ISO 8601), `header.postedBy` là ID người ghi sổ, và `header.postedByName` là họ tên hiện tại của người đó. BE lấy mốc và người thực hiện từ `GoodsReceipt.postedAt` và `GoodsReceipt.postedBy`, vốn được lưu trong cùng giao dịch ghi tồn. Phiếu đã đảo vẫn hiển thị mốc ghi sổ gốc. Trường tương ứng được bỏ qua nếu phiếu chưa có dữ liệu ghi sổ hoặc không tra được tên. FE hiển thị giờ Việt Nam và dùng `—` cho dữ liệu thiếu. Phiếu cũ dùng được với dữ liệu đã lưu, không cần migration.

Nếu có chứng từ hàng đến liên kết cùng kho và cùng PO của phiếu, `arrival.header` trả `arrivedAt`, `deliveredBy` và `deliveryReference`. FE tách số điện thoại đã lưu trong `deliveredBy` theo định dạng `tên - số điện thoại` của form kiểm nhận, hoặc hiển thị riêng số điện thoại nếu chỉ có số. Tên người giao không kèm số được hiển thị nguyên văn.

Mỗi dòng trả `inspectionResult` từ dòng kiểm nhận nguồn, cùng dữ liệu đọc bổ sung từ danh mục hiện hành (`productSkuSnapshot`, `productSpec`, `lotSpec`, `destinationLocationCode`, `destinationLocationName`, `poLineNote`). Nếu phiếu thiếu `lotLabelSnapshot`, API dùng nhãn trên dòng hàng đến liên kết khi ID lô khớp. `header.purchaseOrderNo` trả mã đơn mua hàng gốc; riêng vai trò `OWNER` và `ACCOUNTANT` nhận thêm `items[].unitPurchasePrice`, `items[].poEnteredUnit` và `items[].receivedLineAmount` để đối chiếu giá với hóa đơn nhà cung cấp (`WAREHOUSE` bị ẩn các trường giá qua `redactPrices`). `poEnteredUnit` trả đơn vị tính giá của PO. Khi một dòng nhận đủ đúng lượng của dòng PO, API đọc `lineAmount` đã lưu. Dòng nhận một phần tính `HALF_UP(unitPurchasePrice × qtyBase thực nhận × priceUnitsPerBase, 6)`.

| Trường | Kiểu | Điều kiện trả về |
| --- | --- | --- |
| `items[].receivingBalanceId` | Chuỗi ObjectId | Phiếu `POSTED` chưa đảo và bút toán gốc có `toBalanceId` khớp ID dòng. Bỏ qua trường khi thiếu dữ liệu. |
| `capabilities.relocate` | Boolean | `true` khi phiếu mua `POSTED` chưa đảo, người dùng có quyền thao tác tại kho và có `stock_relocation:create`. |

Thao tác **Chuyển vị trí** mở [form BF03](location-movements/README.md#purchase-receipt-shortcut). Phiếu nhập kết thúc ở `POSTED`. Việc chuyển hàng giữa các vị trí có vòng đời và bút toán riêng. Xem [điều kiện đảo phiếu](#hủy-nháp-và-đảo-phiếu).

## Lệnh `OTHER`

Khi sửa bản nháp, đọc `items[].productSpec.wholeBaseUnits` (boolean) từ chi tiết phiếu nhập. Giá trị `true` yêu cầu số lượng nguyên theo đơn vị gốc. Phản hồi chi tiết trả cờ này khi tìm thấy sản phẩm trong danh mục.

`POST /goods-receipts/other` dùng `operationKey`, `warehouseId`, `reason`, `note?` và `lines` (bắt buộc, 1–100 dòng). Mỗi dòng gồm `productId`, `lotId`, `enteredUnit`, `enteredQty` chuỗi decimal, `destinationLocationId`, `qualityCode`. Warehouse Staff cần `goods_receipt_other:create`.

`PUT /goods-receipts/other/:id` cho phép sửa phiếu `DRAFT` với `expectedVersion`, `operationKey`, `reason`, `note?` và `lines`. Kho lấy từ phiếu đã lưu. Lệnh dựng lại dòng qua cùng quy tắc tạo mới và trả `id`, `version`, `workflowStatus`, `resultRefs`.

Trên giao diện, đính kèm minh chứng nháp qua `POST /return-workflows/:id/evidence`. Có thể tải/gắn chứng cứ qua `POST /purchase-documents/:id/evidence/uploads` và `/purchase-documents/:id/evidence/attach` (API chứng cứ dùng chung vẫn giữ). `POST /goods-receipts/other/:id/submit` dùng `expectedVersion`, `operationKey`, yêu cầu ít nhất một chứng cứ đã gắn và luôn chuyển phiếu sang `PENDING_APPROVAL`.

Phiếu thay thế (`originalReceiptId`, tự duyệt theo hash nội dung phiếu gốc) đã bỏ ngày 22/11/2026 theo quyết định người dùng. Phiếu đã ghi tồn bị sai thì đảo phiếu đó, lập phiếu mới và trình duyệt lại.

`POST /goods-receipts/other/:id/approve` dùng `expectedVersion`, `operationKey`, `decision: APPROVE|REJECT`, `reason`; chỉ Owner khác người lập, với `goods_receipt_other:approve`. Duyệt lưu `ApprovalHistory` theo đúng phiên bản và ghi `approvedVersion`; phiếu đã duyệt không sửa được vì sửa, gửi duyệt và hủy đều đòi `DRAFT`. `POST /goods-receipts/other/:id/post` chỉ Warehouse Staff với `goods_receipt_other:post`; dùng `expectedVersion`, `operationKey`, `packaging?`. Khi bỏ trống `packaging`, hệ thống tách thùng nguyên và phần lẻ. Phần lẻ và phần `OPEN`/`LOOSE` khai thiếu thể tích dùng [công thức ước tính](NATIVE_MODEL_RUNTIME.md#mua-và-nhập). Hệ thống kiểm lại lô, quy đổi, kho/vị trí, sức chứa, khóa kiểm kê, chứng cứ, trạng thái `APPROVED` và `approvedVersion` bằng `version`. Tồn, quy cách, chứng từ và StockTransaction được ghi nguyên tử. Gửi lại cùng key/payload nhận kết quả replay; phiên bản khác bị từ chối.

`POST /goods-receipts/other/:id/cancel` hủy nháp với `expectedVersion`, `operationKey` và `reason`. Lệnh đảo phiếu `OTHER` tạo trực tiếp một `StockTransaction` có `reversedTransactionId` và đưa phiếu gốc sang `REVERSED`.

API ghi nhập mua dùng `/goods-receipts/purchase/:id/post`, `/:id/reverse`, `/:id/reversal-preflight`, `/:id/cancel` và `/:id/destinations`. Các đường dẫn `/putaway-tasks`, `/:id/putaway-context` và `/:id/putaway-tasks` đã gỡ theo quyết định 17/11/2026. API chứng cứ lịch sử của TransferOrder kiểm `stock_relocation:read` khi đọc và `stock_relocation:confirm` khi ghi, cùng phạm vi kho. Xếp hàng điều chuyển liên kho dùng [API ITR](transfers/BF04_API.md).

## Hủy nháp và đảo phiếu

Các lệnh ghi trong bảng nhận `expectedVersion` của phiếu, `operationKey` và `reason` bắt buộc. Các lệnh đảo chấp nhận `evidenceIds` tùy chọn gồm tối đa 20 ID khác nhau, đã gắn vào phiếu nguồn. Có thể bỏ trường hoặc gửi mảng rỗng. Gửi lại cùng khóa và payload trả kết quả đã ghi khi người gọi vẫn có quyền.

| API | Quyền trong kho | Trường bổ sung và kết quả |
|---|---|---|
| `POST /goods-receipts/purchase/:id/cancel` | `goods_receipt_inspection:update` | `expectedPoVersion`. Hủy phiếu `DRAFT`, trả hạn mức PO và giữ phiếu kiểm ở `CONFIRMED`. |
| `POST /custody-receipts/:id/cancel` | `goods_receipt_inspection:update` | Chỉ phiếu giữ hộ NCC `DRAFT`. Ghi `cancelledBy`, `cancelledAt`, `cancelReason` và chuyển phiếu sang `CANCELLED`. Lệnh chỉ ghi trên phiếu giữ hộ. |
| `GET /goods-receipts/purchase/:id/reversal-preflight`, `GET /custody-receipts/:id/reversal-preflight` | `goods_receipt_inspection:reverse` và `goods_receipt_inspection:post` | Trả `{ eligible, reason?, receiptVersion }`. Giữ hộ chỉ áp dụng cho phiếu NCC. |
| `POST /goods-receipts/purchase/:id/reverse` | `goods_receipt_inspection:reverse` và `goods_receipt_inspection:post` | Thêm `expectedPoVersion`. Tạo `StockReversal` ở `POSTED`, cập nhật PO và chuyển phiếu sang `REVERSED`. Phiếu nhập từ hàng giữ hộ trả hàng về số dư NCC gốc. |
| `POST /custody-receipts/:id/reverse` | `goods_receipt_inspection:reverse` và `goods_receipt_inspection:post` | Trừ hàng giữ hộ NCC, tạo `StockReversal` ở `POSTED` và chuyển phiếu sang `REVERSED`. ID trả về là ID phiếu đảo. Lệnh chỉ ghi trên phiếu giữ hộ và sổ tồn liên quan. |
| `GET /goods-receipts/other/:id/reversal-preflight` | `goods_receipt_other:read` và `goods_receipt_other:reverse` | Trả `{ eligible, reason?, receiptVersion }`. |
| `POST /goods-receipts/other/:id/reverse` | `goods_receipt_other:reverse` | Trả ID phiếu gốc ở `REVERSED`. |

BE kiểm phiếu `POSTED` và giao dịch gốc chưa từng bị đảo. Từng dòng phải còn đủ phần đóng gói mang ID của lần ghi nhập tại vị trí gốc. Phiếu khác cùng số dư có thể ghi nhập hoặc chuyển phần của chính phiếu đó. Nếu có giữ chỗ, tổng lượng đảo trên số dư phải nằm trong lượng khả dụng. Bút toán lịch sử thiếu `packagingPortionIds` dùng toàn bộ số dư để chọn phần đóng gói.

Lệnh chuyển `DRAFT`, `OPEN` hoặc `PARTIAL` trên cùng số dư, lượt đếm kiểm kê tại vị trí từ lúc ghi nhập, hoặc phần tồn bị giữ do báo lỗi đang hiệu lực đều chặn đảo. Các điều kiện này áp dụng trên số dư hoặc vị trí chung. Chứng từ phụ thuộc cũng chặn trừ khi đã `CANCELLED`, `REJECTED` hoặc `REVERSED`. Chứng từ trả NCC và xuất giữ hộ còn hiệu lực được báo theo loại, mã và trạng thái. Lệnh chuyển vị trí lấy các phần đóng gói theo thứ tự trên số dư sau khi lọc loại đóng gói nếu có.

Tái kiểm hàng giữ hộ được giữ làm lịch sử. Phiếu nhập từ giữ hộ còn hiệu lực phải hủy nếu nháp hoặc đảo nếu đã ghi. BE lần theo bút toán đảo để nhận diện phần thùng đã tách và trả về đúng dòng giữ hộ. Đảo giữ hộ tăng phiên bản và chấm dứt việc thực hiện quyết định cũ. Tái kiểm và quyết định xử lý giữ hộ vẫn yêu cầu bằng chứng.

Chi tiết phiếu giữ hộ NCC trả `capabilities.cancel` cho nháp với quyền cập nhật và `capabilities.reversePreflight` cho phiếu đã ghi với cả hai quyền đảo và ghi sổ trong kho. Preflight kiểm theo dữ liệu lúc đọc. Lệnh đảo kiểm lại điều kiện, phiên bản, khóa vị trí và sức chứa trong transaction. [Routes phiếu nhập mua](../../../src/modules/goods-receipts/purchase-receipt.routes.js), [routes giữ hộ](../../../src/modules/custody/custody.routes.js), [kiểm điều kiện và ghi đảo](../../../src/modules/stock-reversals/stock-reversal.service.js).

## Chuẩn hóa kiểm quyền ở route và định danh chứng từ lịch sử — 25/11/2026

- Theo quyết định ngày 25/11/2026, các route có quyền tĩnh trong `purchase-orders`, `po-receiving`, `goods-inspections`, `custody`, `stock-reversals` và `goods-receipts` (danh sách/chi tiết theo từng loại, lệnh `OTHER`, kiểm nhận, nhập mua, giữ hộ, trả giữ hộ, đảo phiếu) đều gắn `checkPermission(...)` ở tầng route trước `validate(...)`. Vì vậy người gọi thiếu quyền sẽ nhận `403` trước khi payload được kiểm tra `400`. Các route có hai quyền tĩnh (preflight/reverse) gắn đủ cả hai middleware `checkPermission`.
- Các route quyền động theo chứng từ (`/purchase-documents/:id/evidence*`, danh sách gộp `GET /goods-receipts`, chi tiết gộp `GET /goods-receipts/:id`) giữ kiểm quyền trong service (`purchase-evidence.service.js`, `goods-receipt.service.js`). `command()` vẫn nạp lại người dùng và kiểm quyền trong transaction/replay.
- Với PO lịch sử có `_id` dạng ObjectId và `documentNo` riêng, các truy vấn liên kết sau `findPurchase`/`getPurchaseOrder` (`getPurchaseOrder`, `receivingSummary`, `receivingTrips`, `receivingOperation`, `listEvidence`, `downloadEvidence`, `attachEvidence`) đều truy vấn theo `document._id` đã phân giải (vẫn giữ `targetId` truyền vào `command()` để tương thích replay). Bộ lọc `?purchaseOrderId=` của `GET /goods-inspections`, `GET /goods-receipts/purchase`, `GET /custody-receipts`, `GET /purchase-receiving/queue` và danh sách gộp `GET /goods-receipts` nhận cả `_id` lẫn `documentNo` của PO: BE phân giải sang `_id` qua `purchaseOrderRef` ([purchase-core.js](../../../src/shared/utils/purchase-core.js)); PO không tồn tại cho danh sách rỗng như trước.
- Hợp đồng API (path, payload, `{ success, message, data }`, HTTP `200` của `POST /purchase-orders`) giữ nguyên. [Routes phiếu nhập](../../../src/modules/goods-receipts/goods-receipt.routes.js), [controller phiếu nhập](../../../src/modules/goods-receipts/goods-receipt.controller.js), [service phiếu nhập](../../../src/modules/goods-receipts/goods-receipt.service.js).

## Mở lại phiếu kiểm đã xác nhận (04/12/2026)

`POST /goods-inspections/:id/reopen` cần `goods_receipt_inspection:update` và quyền vào kho. Body: `{ expectedVersion, expectedPoVersion, operationKey, reason }` (lý do 1–2000 ký tự). Điều kiện: phiếu `CONFIRMED` chưa có bản thay thế, PO `OPEN`/`PARTIAL`, mọi GR và phiếu giữ hộ phụ thuộc đều `DRAFT` hoặc `CANCELLED`. Một transaction: hủy các phiếu nháp (ghi `cancelledBy`, `cancelledAt`, `cancelReason`), đưa phiếu kiểm và hồ sơ hàng đến về `DRAFT`, xóa `confirmedBy`/`confirmedAt`/`recordedAt`, tăng version phiếu kiểm, hàng đến và PO. Mã phiếu kiểm giữ nguyên. Chứng từ đã ghi tồn chặn lệnh: 400, thông báo kèm mã chứng từ, danh sách ở `fieldErrors`. Phiên bản cũ trả 409; gửi lại cùng `operationKey` trả biên nhận cũ. Chi tiết phiếu trả `capabilities.reopen`; `receipts` và `custodyReceipts` xếp phiếu đã hủy sau cùng. [Nguồn](../../../src/modules/goods-inspections/goods-inspection.correction.js).

## Sửa kết quả kiểm đã xác nhận

`GET /goods-inspections/:id/correction-preflight` cần `goods_receipt_inspection:update` và quyền vào kho. API trả `{ eligible, blockers, inspectionVersion, reason? }`. Khi phiếu chưa `CONFIRMED` hoặc thiếu hàng đến, `eligible` là `false`, `blockers` rỗng và `reason` mô tả điều kiện chưa đạt. Chi tiết phiếu trả `capabilities.correct` nếu phiếu đã xác nhận, chưa có bản thay thế, người gọi có quyền cập nhật trong kho, và GR/phiếu giữ hộ phụ thuộc đã ghi tồn rồi đảo (không còn `DRAFT`/`POSTED`, có ít nhất một `REVERSED`; quyết định 03/12/2026). Khi không còn chứng từ chặn nhưng chưa phiếu nào ghi tồn, preflight trả `eligible: false` với `reason` "Phiếu nhập chưa ghi tồn: dùng Mở lại phiếu kiểm" và `POST corrections` trả 400 cùng thông báo. Chi tiết phiếu kiểm cũng trả `replacedBy: { _id, documentNo, workflowStatus } | null`, tức bản kiểm thay thế chưa hủy có `header.previousInspectionId` trỏ về phiếu này. FE dùng trường này để đánh dấu phiếu cũ chỉ còn là lịch sử và mở bản thay thế (bổ sung 20/11/2026 theo yêu cầu người dùng).

Mỗi phần tử trong `blockers` có `documentType`, `documentId`, `documentNo`, `workflowStatus`, `action` và `message`. Thứ tự là phiếu nhập từ giữ hộ, phiếu nhập trực tiếp, phiếu giữ hộ, bản kiểm thay thế rồi chứng từ trả NCC liên kết trực tiếp. BE dò cả phiếu nhập tham chiếu lần tái kiểm qua chứng từ giữ hộ. `action` nhận `CANCEL_RECEIPT`, `REVERSE_RECEIPT`, `CANCEL_CUSTODY`, `REVERSE_CUSTODY`, `USE_REPLACEMENT` hoặc `null` cho chứng từ chỉ báo loại, mã và trạng thái.

`POST /goods-inspections/:id/corrections` dùng cùng quyền và nhận form kiểm nhận mới (`expectedPoVersion`, `arrivedAt`, `deliveryReference?`, `deliveredBy?`, `lines`). Gửi dòng mới với ID dòng PO và bỏ ID dòng kiểm cũ. Thêm `expectedVersion`, `operationKey`, `reason` và `evidenceIds?`. Bằng chứng gửi kèm phải gắn vào phiếu kiểm gốc. Nếu còn chứng từ chặn, API trả HTTP `400`, `code: "ERR-CORE-400-001"`, thông báo tổng số và toàn bộ danh sách trong `fieldErrors` theo cùng định dạng với `blockers`. Thành công trả ID phiếu kiểm mới `DRAFT` có `header.previousInspectionId`. [Kiểm và tạo bản thay thế](../../../src/modules/goods-inspections/goods-inspection.correction.js).
