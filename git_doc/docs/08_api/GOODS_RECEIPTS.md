# GoodsReceipt API

Customer returns with direct receiving use the [return inspection command](RETURN_WORKFLOWS_NATIVE.md#phone-search-and-direct-receiving). Purchase receiving continues to use its inbound staging and put-away steps.

## Receiving corrections — 20 November 2026

The typed FAILED_DELIVERY list applies the same Sales-order ownership predicate as the unified list and detail before counting and pagination. Typed and unified TRANSFER receipt lists and details keep destination warehouse scope and also apply the BF04 linked-demand scope for Sales. Sales sees receipt identity and status metadata only, plus the authorized transfer request reference on detail. Operational lines, quantities, location/balance IDs and evidence are not returned; shared evidence and document-line lookups do not grant Sales broader receipt access.

OTHER evidence may be attached only in DRAFT (create permission) or POSTED (reverse permission). Both evidence APIs recheck the state when saving a version. PENDING_APPROVAL and APPROVED reject attachments. Hoàn tác checks current eligibility and version, requires a reason and accepts optional evidence. A retry after an uncertain response uses the original key and payload. Posting and reversal refresh inventory, location and lot caches.

The custody destination picker filters CUSTODY/QUARANTINE on the server and reads every page with the existing 100-row API limit. A failed page produces an error and disables posting rather than offering an incomplete list. No collection/index migration or shared-database write is required.

Mọi API có tiền tố `/api`. Một collection `goods_receipts`; mỗi router cố định `documentKind` và chỉ trả phiếu thuộc loại đó. ID loại khác trả `404`; thiếu quyền trả `403`; ngoài kho được giao trả `403`. Quyền được kiểm trước truy vấn và trước lệnh ghi, cùng phiên bản, trạng thái và nguồn nghiệp vụ.

| Loại | List, detail | Quyền đọc | Nơi tạo và quyền ghi |
|---|---|---|---|
| `PURCHASE` | `GET /goods-receipts/purchase`, `GET /goods-receipts/purchase/:id` | `goods_receipt_inspection:read` | Nhập kho từ PO hoặc quyết định mua hàng giữ hộ. Quyền `goods_receipt_inspection:post/update/reverse`. |
| `CUSTOMER_RETURN` | `GET /goods-receipts/customer-return`, `GET /goods-receipts/customer-return/:id` | `customer_return:read` | `/customer-returns/:id/receipt`; `customer_return:post`. |
| `FAILED_DELIVERY` | `GET /goods-receipts/failed-delivery`, `GET /goods-receipts/failed-delivery/:id` | `failed_delivery:read` | `/failed-deliveries/:id/receipt`; `failed_delivery:inspect/post`. |
| `TRANSFER` | `GET /goods-receipts/transfer`, `GET /goods-receipts/transfer/:id` | `stock_transfer:read` | `/warehouse-transfers/...` nhận tại kho đích; `stock_transfer:receive`. |
| `OTHER` | `GET /goods-receipts/other`, `GET /goods-receipts/other/:id` | `goods_receipt_other:read` | Các lệnh bên dưới. |

List nhận `page` (mặc định 1), `limit` (mặc định 10, tối đa 100), `warehouseId` và `status`. Kết quả `{items,total,page,limit}`. Purchase còn nhận `purchaseOrderId`. BE chỉ truy vấn kho được phân công, Owner xem các kho. DTO trả ObjectId và Decimal128 dưới dạng chuỗi.

## Danh sách gộp và chi tiết

- `GET /goods-receipts` trả `{items,total,page,limit}`. Bộ lọc `kind`, `status`, `warehouseId`, `purchaseOrderId`, `q` (tìm theo số phiếu) và `from`/`to` (ISO 8601 theo `createdAt`) chạy trước phân trang. Mỗi dòng trả `documentKind`, header kèm tên kho/NCC nếu có, `lineCount` và `totalQtyBase` dạng chuỗi thập phân.
- `totalsByBaseUnit` gồm `{unit, quantity}`: tổng `qtyBase` theo từng `baseUnitSnapshot`, với `quantity` là chuỗi thập phân và `unit` là `null` nếu thiếu đơn vị. Mảng rỗng khi phiếu không có dòng; `totalQtyBase` được giữ để tương thích.
- Danh sách gộp áp dụng quyền đọc từng loại. Accountant có phạm vi toàn kho cho phiếu mua. SALES chỉ thấy phiếu khách trả từ yêu cầu do chính mình lập trong phạm vi kho. Nếu lọc loại nằm ngoài quyền đọc, kết quả rỗng.
- `GET /goods-receipts/:id` xác định loại từ collection chung và áp dụng cùng quyền với chi tiết từng loại. Dòng phiếu trả hàng và giao thất bại lấy phẩm cấp, vị trí nhận từ giao dịch ghi tồn. Chi tiết phiếu (`PURCHASE`, `OTHER`, `CUSTOMER_RETURN`, `FAILED_DELIVERY`, `TRANSFER`) còn bổ sung dữ liệu đọc từ danh mục hiện hành trên từng dòng qua `enrichLineItems`: `productSkuSnapshot`, `productSpec` (`sku`, `name`, `manufacturerCode`, `material`, `surface`, `color`, `lengthMm`, `widthMm`, `heightMm`, `description`, `baseUnit`, `wholeBaseUnits`), `lotSpec` (`manufacturerLot`, `tone`, `piecesPerCarton`), `destinationLocationCode` và `destinationLocationName`. Chi tiết điều chuyển trả `header.transferRequestId` để mở yêu cầu nguồn qua phiếu xuất.

### Bản nháp nhập mua trong danh sách phiếu nhập kho

`GET /api/goods-receipts` nhận `includePurchaseDrafts=true|false`. Mặc định `false` trả các phiếu đã lưu trong `goods_receipts`, với `q` tìm theo số phiếu. Giá trị khác trả HTTP 400.

- Khi bật và có quyền `goods_receipt_inspection:read`, danh sách không lọc loại hoặc lọc `kind=PURCHASE` có thêm phiếu kiểm nhận ở `DRAFT` và `CANCELLED`. Mỗi phiếu kiểm phải nối được với hồ sơ hàng đến cùng kho qua `header.arrivalId` hoặc `sources`. Phạm vi kho theo quyền đọc phiếu nhập mua. Owner và Kế toán xem mọi kho.
- `status` và `from`/`to` lọc theo `workflowStatus` và `createdAt` của từng phiếu. `purchaseOrderId` của bản nháp lấy từ hồ sơ hàng đến, ưu tiên `header.purchaseOrderId` rồi tới `sources`. Khi bật gộp, `q` tìm số phiếu, số chứng từ giao và tên người giao của bản nháp và phiếu nhập mua. Các loại khác tìm theo số phiếu.
- Dòng phiếu kiểm có `documentKind: "PURCHASE"` và `draftSource: "INSPECTION"`. `_id` và `documentNo` lấy từ phiếu kiểm. Kho lấy từ phiếu kiểm, NCC lấy từ hồ sơ hàng đến và số lượng lấy từ các dòng phiếu kiểm. `draftSource` chỉ xuất hiện trên dòng phiếu kiểm.
- Một lần đọc trả trang và `total` từ cùng một snapshot, sắp xếp theo `createdAt` rồi `_id`, đều giảm dần. Sau khi giao dịch Nhập kho hoàn tất, phiếu `CONFIRMED` nhường chỗ cho phiếu nhập mua đã ghi sổ. Nếu dữ liệu thay đổi giữa hai lần tải trang, dòng có thể dịch trang.

Danh sách `/receipts` gửi `includePurchaseDrafts=true`. Với `draftSource: "INSPECTION"`, FE mở `/receipts/purchase/:id` và đọc `GET /api/goods-inspections/:id` bằng ID phiếu kiểm. Với các dòng khác, FE dùng API chi tiết phiếu nhập.

Chế độ gộp yêu cầu MongoDB 5.0 trở lên để dùng read concern `snapshot` cho aggregation ngoài transaction. [MongoDB snapshot](https://www.mongodb.com/docs/manual/reference/read-concern-snapshot/)

### Tìm theo sản phẩm

Tham số [`skuOrName`](NATIVE_MODEL_RUNTIME.md#tìm-chứng-từ-theo-sản-phẩm) lọc theo mặt hàng thực tế trên phiếu nhập và, khi bật `includePurchaseDrafts`, trên phiếu kiểm nháp hoặc đã hủy. Lọc trước khi đếm và phân trang, giữ nguyên tổng số lượng của tất cả các dòng trên phiếu khớp. Có thể gửi `skuOrName` cùng `q`, `purchaseOrderId`, kho, loại, trạng thái và khoảng ngày.

Khi tìm theo sản phẩm, danh sách và tổng chỉ gồm phiếu người gọi được quyền đọc dòng hàng. Sales gửi `skuOrName` với `kind=TRANSFER` nhận `items: []` và `total: 0`. Khi tra các loại gộp, phiếu điều chuyển cũng bị loại trước khi đếm. Truy vấn `q` riêng vẫn trả mã và trạng thái của phiếu điều chuyển Sales được phép xem.

### API xuất phiếu nhập kho (11/12/2026)

`GET /api/goods-receipts/export` tiếp tục trả JSON cho bên gọi API. Trên giao diện Mua & nhập hàng, chỉ danh sách Nhà cung cấp hiển thị nút Xuất Excel. Với các bộ lọc của API xuất, BE dùng cùng phạm vi đọc từng loại, từng kho và từng chứng từ với `GET /api/goods-receipts`. Sales chỉ thấy thông tin định danh và trạng thái với phiếu điều chuyển thuộc phạm vi được đọc. API dùng quyền đọc phiếu hiện có.

- Các tham số tùy chọn là `includePurchaseDrafts` (mặc định `false`), `kind`, `status`, `warehouseId`, `purchaseOrderId`, `q`, `from` và `to`. Quy tắc tìm chuyến giao giống danh sách gộp. Gửi `page`, `limit`, `skuOrName`, tham số lạ hoặc khoảng ngày không hợp lệ trả 400.
- `data` chứa `{ items, total }`. Mỗi phần tử dùng DTO của danh sách và thứ tự `createdAt`, `_id` giảm dần. `total` bằng số phiếu đã đọc. Lọc loại hoặc kho ngoài phạm vi trả danh sách rỗng. Thiếu xác thực trả 401, không có bất kỳ quyền đọc phiếu nào trả 403.
- Sau khi xác định phạm vi, BE đọc toàn bộ phiếu, nháp và tên kho/NCC trong một truy vấn `snapshot`, kể cả khi chỉ xuất Nhập khác. Cursor đọc theo đợt 500, tối đa 100.001 chứng từ. Đủ 100.000 phiếu vẫn xuất được. Nếu có thêm phiếu, trả 400 và yêu cầu thu hẹp bộ lọc. Nếu đọc cursor thất bại, trả 503. Cả hai lỗi đều không trả dữ liệu một phần.

Phát hành BE trước FE. MongoDB đích cần hỗ trợ `snapshot` ngoài giao dịch. Không thay đổi model, luồng nhập, nghiệp vụ chốt thiếu hoặc dữ liệu hiện có.

## Transfer receipt and automatic putaway — 17 November 2026

Receiving a TRANSFER remains a destination operation in `/receipts`, independent
of the dispatcher. Posting GOOD lines automatically creates one OPEN ITR/PUTAWAY
TO in the same transaction. The TO waits for destination STORAGE choices on its
separate page; receipt posting never invents a storage target. All-DAMAGED receipts
remain in quarantine with defect records and need no PUTAWAY. The transfer request
groups linked receipts/dispatches under Đơn phiếu and TOs under Nhiệm vụ. Exact
full completion is automatic after related tasks/variance checks; stopping a short
transfer remains explicit with a reason. See [BF04 lifecycle and task API](putaway/PUTAWAY_API.md).
### Purchase and transfer put-away queue (8 December 2026)

Posting a purchase receipt creates one OPEN ITR and PUTAWAY order for the accepted GOOD lines in the same transaction, including approved custody accepted into ownership. Put-away moves stock from its recorded STAGING or RECEIVING location to STORAGE and records PURCHASE_PUTAWAY. A reversal cancels an unplanned OPEN task and its requirement atomically. A completed put-away remains a dependent document.

The warehouse screen at /putaways reads GET /warehouse-transfers/tasks with status (OPEN by default, CONFIRMED or CANCELLED), page, limit and optional search q by product SKU on put-away lines or source receipt number before pagination. Each row returns the requirement number (requirementNo), task ID, source receipt, source kind and warehouse. The list labels the put-away purpose from the source kind. List, detail and confirmation use stock_transfer:read and stock_transfer:receive within warehouse scope. Purchase receipt detail returns putawayTaskId for authorized operators. For an eligible posted purchase receipt without a task, Cất hàng opens or creates the linked requirement and task. The operator selects destination bins for lines from that receipt. Opening the task does not post stock. Opening the list never backfills tasks.

<a id="kiểm-hàng-hàng-tạm-giữ-và-hàng-đợi-ghi-nhập"></a>

## Phiếu nhập kho theo PO

Nhân viên kho có quyền tạo, sửa, hủy nháp, nhập kho và đảo phiếu nhập mua trong kho được giao. Chủ cửa hàng và Kế toán đọc được phiếu. API trả HTTP `403` cho hai vai trò này khi gọi lệnh ghi hoặc kiểm tra trước khi đảo. Màn `/inspections/create` yêu cầu quyền tạo, còn danh sách và chi tiết yêu cầu quyền đọc. [Ma trận quyền](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md#quyền-có-hiệu-lực)

| API | Quyền tại kho | Dữ liệu chính |
|---|---|---|
| `POST /purchase-orders/:id/inspections` | `goods_receipt_inspection:create` | `creationKey`, `expectedPoVersion`, `arrivedAt`, `deliveryReference?`, `deliveredBy?`, `lines`. Tạo cặp INS/ARR `DRAFT`. |
| `PUT /goods-inspections/:id` | `goods_receipt_inspection:update` | Cùng nội dung tạo, với `expectedVersion` và `operationKey` thay `creationKey`. |
| `POST /goods-inspections/:id/cancel` | `goods_receipt_inspection:update` | `expectedVersion`, `operationKey`, `reason`. Hủy cả INS và ARR nháp. |
| `POST /goods-inspections/:id/receive` | `goods_receipt_inspection:update` và `goods_receipt_inspection:post` | Body chỉ gồm `expectedVersion`, `expectedPoVersion`, `operationKey`. |

Mỗi phiếu có 1–100 dòng gồm `poLineId`, `lotId`, `enteredQty`, `enteredUnit?`, `handlingNote?` và `id?` của dòng đã lưu. BE dùng đơn vị trên dòng đã lưu rồi đến đơn vị gốc nếu thiếu `enteredUnit`. Đơn vị đóng gói `isCarton` vào tồn `SEALED` và số thùng phải nguyên. Đơn vị gốc vào tồn `LOOSE` kể cả khi đủ một hoặc nhiều thùng. Muốn nhận cả hai phần thì tách dòng. Các trường cũ `qualityCode`, `ownershipDecision`, `packagingCondition`, `receivingLocationId` còn được xác thực nếu gửi trong form nháp và bị bỏ qua khi lưu. Mọi dòng nhập mua được ghi `GOOD` và `ACCEPT`. Phiếu nháp chưa giữ hạn mức PO.

Số chứng từ giao là tùy chọn. Khi có số, tạo, sửa và Nhập kho đều kiểm trùng trên cùng PO sau khi khóa PO. Phép so sánh bỏ khoảng trắng ở hai đầu và bỏ khác biệt hoa thường. Có thể tái sử dụng số sau khi phiếu cũ đã hủy hoặc mọi GR còn hiệu lực của phiếu đã đảo.

Khi xác nhận **Nhập kho** từ phiếu kiểm hàng, hệ thống dùng ô khu tập kết (`STAGING`) đang hoạt động có mã nhỏ nhất trong kho của PO. Nếu kho thiếu ô tập kết đang hoạt động, API trả `400` và phiếu vẫn ở trạng thái nháp. Vượt hạn mức, khóa kiểm kê hoặc sai quy cách lô làm giao dịch bị từ chối. [STAGING được miễn trần thể tích](../../../src/models/capacity.js#L112), vẫn kiểm lượng, quy cách và dữ liệu kích thước cần để tính thể tích. Một transaction ghi INS `CONFIRMED`, ARR `RECORDED`, GR `POSTED`, tồn `STORE` và công việc cất hàng. GR có phiên bản 2. Phiên bản PO tăng hai lần. Lỗi phiên bản trả `409`. Gửi lại cùng payload và khóa thao tác trả biên nhận cũ khi vẫn đủ cả hai quyền và có quyền vào kho. `resultRefs` chứa `{ documentType: "goods_receipts", documentId, revision: 2 }`. Audit và OperationRecord ghi `RECEIVE_GOODS_INSPECTION` trên INS. OperationRecord lưu liên kết GR và giao dịch tồn.

### Danh sách, chi tiết và lịch sử PO

`GET /goods-inspections`, `GET /goods-inspections/:id` và `GET /purchase-orders/:id/receiving-trips` trả cùng `displayStatus`, `receiptCode` và `receiptId` trên phiếu INS. Mã và ID ưu tiên GR đã ghi tồn, sau đó là GR mới nhất, hoặc `null` khi chưa có GR. `capabilities.receive` chỉ bật cho INS nháp khi có cả hai quyền nhập kho.

| Giá trị | Điều kiện |
|---|---|
| `DRAFT`, `CANCELLED` | Theo trạng thái INS. |
| `RECEIVED` | INS đã chốt có ít nhất một GR `POSTED`. |
| `REVERSED` | Có ít nhất một GR chưa hủy và mọi GR chưa hủy đều `REVERSED`. |
| `CONFIRMED` | Nhãn dự phòng cho INS đã chốt, chẳng hạn phiếu lịch sử chỉ ghi hàng giữ hộ. |

Danh sách cần `goods_receipt_inspection:read` và nhận `status` (`DRAFT`, `CONFIRMED` hoặc `CANCELLED`), `warehouseId`, `purchaseOrderId`, `page`, `limit` và `q`. `q` tìm đoạn khớp theo mã INS, mã GR, số chứng từ giao hoặc người giao trong phạm vi đọc. Dùng `receiptId` để mở trang GR và gọi preflight hoặc đảo qua API GR. Sau khi đảo, nhập lại bằng phiếu mới từ PO.

### Dữ liệu form và hàng đợi

`GET /purchase-orders/:id/inspection-context` trả thông tin PO, hạn mức theo đơn vị đếm từng dòng (`quantities[].quantityUnit`, hộp nếu `countsCartons`, còn lại là đơn vị gốc), lô đã xác minh, vị trí kho và sản phẩm. `batches[]` trả mã lô, Tone và quy cách hộp. API loại khóa `calibre` kể cả khi dữ liệu lô cũ vẫn còn lưu. `cartonUnits` và `inactiveCartonUnits` liệt kê mã đóng gói đang hoạt động hoặc đã tắt. `products[].baseUnitAvailable` cho biết đơn vị gốc đang hoạt động. Dòng PO đang mở có thể trả `inactiveInspectionUom` để chọn lại mã đã tắt nếu còn hệ số hợp lệ. Xem [quy đổi đơn vị](CONVERSIONS.md).

`GET /purchase-receiving/queue` cần quyền đọc phiếu nhập và nhận `stage` (`DRAFT_INSPECTION` hoặc `AWAITING_POST`) cùng bộ lọc kho, PO, trang và `q`. Nhánh chờ ghi tồn phục vụ GR từ quyết định mua hàng giữ hộ. API giữ hộ NCC tiếp tục dùng `GET /custody-receipts` và `POST /custody-receipts/:id/post`. Lệnh ghi giữ hộ nhận vị trí `CUSTODY` hoặc `QUARANTINE` cho mỗi dòng, cho phép `handedOverBy` và quy cách bao gói tùy chọn.

Các route `/confirm`, `/reopen`, `/corrections`, `/correction-preflight` của INS và `/destinations` của GR trả `404`. `POST /goods-receipts/purchase/:id/post` và `/:id/cancel` tiếp tục phục vụ GR từ quyết định mua hàng giữ hộ. Cần [dọn dữ liệu cũ](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md#dọn-dữ-liệu-trước-khi-chuyển-luồng-nhập) trước khi đưa API mới vào sử dụng.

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

### Lịch sử và khôi phục bản nháp (15/12/2026)

- UC-16, UC-17. Warehouse Staff trong kho nhận và Store Owner được xem chi tiết và lịch sử. Bộ lọc Nhập khác yêu cầu quyền đọc. Việc thu hồi phân công kho không chuyển quyền sở hữu hay xóa các phiên bản.
- UC-40–43. Bất kỳ Warehouse Staff nào cùng kho đều có thể tiếp tục phiếu nháp. Người tạo ban đầu được giữ nguyên. Khi từ chối, Store Owner ghi lý do và trả phiếu về `DRAFT` để sửa. Sau quyết định, hệ thống gửi thông báo cho các nhân viên trong kho có quyền xử lý bước tiếp theo.
- UC-44, UC-38, UC-39. Chỉ Store Owner khác người lập được duyệt. Chỉ Warehouse Staff cùng kho được nhập đúng phiên bản đã duyệt hoặc hoàn tác giao dịch nhập đủ điều kiện. Phiếu đã gửi duyệt, đã duyệt, đã nhập, đã hủy hoặc đã đảo không thể khôi phục nháp.

`GET /goods-receipts/other/:id/history?page=1&limit=10` yêu cầu `goods_receipt_other:read`. Trả về `currentVersion`, các phiên bản mới nhất trước trong `items` và một bản kế tiếp `previous` nếu còn trang để so sánh. Mỗi bản có số phiên bản, tài khoản, thời điểm, thao tác, trạng thái, lý do, ghi chú, các dòng hàng, số tệp và phiên bản nguồn nếu có. Phiên bản lưu thành công được ghi trong `audit_logs.changes` với trường `otherReceiptVersion` cùng giao dịch lưu phiếu. Màn nhật ký quản trị ẩn nội dung này. Không cần chuyển đổi dữ liệu. Lịch sử chi tiết bắt đầu từ lần lưu đầu tiên sau khi triển khai, các lần sửa trước đó không có đủ nội dung để khôi phục.

`POST /goods-receipts/other/:id/restore` yêu cầu quyền đọc và `goods_receipt_other:create`. Ví dụ khi khôi phục V1 từ V3, gửi `{"expectedVersion":3,"sourceVersion":1,"operationKey":"restore-example-1"}`. Máy chủ chỉ đọc bản nháp trước đó thuộc đúng phiếu và kho. Kiểm tra lại sản phẩm, lô, số lượng, quy đổi đã lưu và khu nhận đang hoạt động. Lưu lý do nhập, ghi chú và dòng hàng thành V4. Giữ nguyên mã phiếu, người tạo, tệp, lịch sử và tồn kho. Bản nháp này cần gửi duyệt lại. Gửi lại cùng yêu cầu và khóa chỉ trả kết quả đã ghi. Từ chối bản đã lỗi thời (409), bản nguồn không hợp lệ hoặc trạng thái sai (400), thiếu quyền hoặc ngoài kho (403).

### Tạo, sửa, duyệt và ghi tồn

Khi sửa bản nháp, đọc `items[].productSpec.wholeBaseUnits` (boolean) từ chi tiết phiếu nhập. Giá trị `true` yêu cầu số lượng nguyên theo đơn vị gốc. Phản hồi chi tiết trả cờ này khi tìm thấy sản phẩm trong danh mục.

`POST /goods-receipts/other` dùng `operationKey`, `warehouseId`, `reason`, `note?` và `lines` (bắt buộc, 1–100 dòng). Mỗi dòng gồm `productId`, `lotId`, `enteredUnit`, `enteredQty` chuỗi decimal và `qualityCode` (`destinationLocationId` là tùy chọn và bị bỏ qua nếu truyền). Theo quyết định ngày 13/12/2026, khi nhập kho không chọn tay vị trí nhận: BE tự gán ô khu tập kết (`STAGING`) đang hoạt động có mã nhỏ nhất cho dòng `GOOD` (giống phiếu nhập mua) và ô khu cách ly (`QUARANTINE`) đang hoạt động có mã nhỏ nhất cho dòng khác `GOOD`. Chỉ Warehouse Staff có quyền lập/sửa/gửi duyệt/hủy (`goods_receipt_other:create`), ghi sổ (`goods_receipt_other:post`) và đảo (`goods_receipt_other:reverse`); Owner bị loại khỏi 3 quyền thực thi này trong `ownerInheritanceExclusions` và chỉ có quyền xem (`goods_receipt_other:read`) và duyệt (`goods_receipt_other:approve`).

`PUT /goods-receipts/other/:id` cho phép sửa phiếu `DRAFT` với `expectedVersion`, `operationKey`, `reason`, `note?` và `lines`. Kho lấy từ phiếu đã lưu. Lệnh dựng lại dòng qua cùng quy tắc tạo mới (tự gán vị trí tập kết/cách ly) và trả `id`, `version`, `workflowStatus`, `resultRefs`.

Trên giao diện, tài liệu/bằng chứng nằm trong **Thông tin chung** và là **tùy chọn** (đính kèm nháp qua `POST /return-workflows/:id/evidence`, đọc/tải qua `GET /purchase-documents/:id/evidence` và `/:id/evidence/:evidenceId/download`). `POST /goods-receipts/other/:id/submit` dùng `expectedVersion`, `operationKey`, không bắt buộc có chứng cứ nhưng nếu có `evidenceIds` vẫn kiểm tra hợp lệ và không trùng, sau đó chuyển phiếu sang `PENDING_APPROVAL`.

Phiếu thay thế (`originalReceiptId`, tự duyệt theo hash nội dung phiếu gốc) đã bỏ ngày 22/11/2026 theo quyết định người dùng. Phiếu đã ghi tồn bị sai thì đảo phiếu đó, lập phiếu mới và trình duyệt lại.

`POST /goods-receipts/other/:id/approve` dùng `expectedVersion`, `operationKey`, `decision: APPROVE|REJECT`, `reason`; chỉ Owner khác người lập, với `goods_receipt_other:approve`. Duyệt lưu `ApprovalHistory` theo đúng phiên bản và ghi `approvedVersion`; phiếu đã duyệt không sửa được vì sửa, gửi duyệt và hủy đều đòi `DRAFT`. `POST /goods-receipts/other/:id/post` chỉ Warehouse Staff với `goods_receipt_other:post`; dùng `expectedVersion`, `operationKey`, `packaging?`. Khi bỏ trống `packaging`, hệ thống tách thùng nguyên và phần lẻ. Phần lẻ và phần `OPEN`/`LOOSE` khai thiếu thể tích dùng [công thức ước tính](NATIVE_MODEL_RUNTIME.md#mua-và-nhập). Hệ thống kiểm lại lô, quy đổi, kho/vị trí, sức chứa, khóa kiểm kê, tính hợp lệ của chứng cứ nếu có (không bắt buộc), trạng thái `APPROVED` và `approvedVersion` bằng `version`. Tồn, quy cách, chứng từ, StockTransaction và lệnh cất hàng tự động (`ITR`/`TO` `PUTAWAY` cho các dòng `GOOD`) được ghi nguyên tử. Chi tiết phiếu `OTHER` trả thêm `header.createdByName`, `header.postedByName`, `header.postedAt`, `putawayTaskId`, `putawayStatus` và `capabilities.putaway` khi đủ quyền cất hàng. Gửi lại cùng key/payload nhận kết quả replay; phiên bản khác bị từ chối.

`POST /goods-receipts/other/:id/cancel` hủy nháp với `expectedVersion`, `operationKey` và `reason`. Lệnh đảo phiếu `OTHER` tạo trực tiếp một `StockTransaction` có `reversedTransactionId`, hủy luôn cặp `ITR`/`TO` `PUTAWAY` chưa lập kế hoạch còn `OPEN` (nếu có) và đưa phiếu gốc sang `REVERSED`.

API ghi nhập mua dùng `/goods-receipts/purchase/:id/post`, `/:id/reverse`, `/:id/reversal-preflight`, và `/:id/cancel`. Các đường dẫn `/putaway-tasks`, `/:id/putaway-context` và `/:id/putaway-tasks` đã gỡ theo quyết định 17/11/2026. API chứng cứ lịch sử của TransferOrder kiểm `stock_relocation:read` khi đọc và `stock_relocation:confirm` khi ghi, cùng phạm vi kho. Xếp hàng điều chuyển liên kho dùng [API ITR](putaway/PUTAWAY_API.md).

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
