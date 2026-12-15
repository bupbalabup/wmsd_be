## Thông tin khách trên chứng từ và đơn trả hàng tồn kho

Đề nghị khách trả có thể lưu tổng lượng nguyên hộp theo đơn vị gốc tại `items[].details.cartonQtyBase`. Phiếu nhập trả khách và phiếu xuất NCC có thể lưu số lượng này tại `items[].cartonQtyBase`. Giá trị 0 ghi nhận hàng lẻ. Trường vắng mặt trên chứng từ chưa có thông tin tách quy cách.

Đơn bán, phiếu xuất, đề nghị khách trả và chứng từ ngoài lưu tên và thông tin liên hệ theo chứng từ. CustomerReturn lưu địa chỉ tùy chọn và giá theo đơn vị bán nếu nguồn có giá. SupplierReturn dùng stockOrder để chọn luồng độc lập, với giá trả theo đơn vị gốc. SupplierReturnIssue lưu tồn nguồn lấy hàng, tồn tập kết và ô tập kết. Xem [từ điển dữ liệu](docs/03_thiet_ke/DB_Current_2026-11-12_58/WMSD_Data_Dictionary.md) và [hợp đồng trả hàng](docs/08_api/RETURN_WORKFLOWS_NATIVE.md).

## Stocktake plan and simplified reconciliation — 22 November 2026

Mốc hàng phát hiện trong stocktake_snapshots có thể lưu conditionNote, correctsEmptyCountId và correctionReason để chuyển sang lần đếm đầu khi thủ kho nhập lượng sau.


### Return planned dates and inspection links (29 November 2026)

Customer and supplier return headers accept nullable `plannedDate` strings. Supplier inspection subdocuments store optional `draftDispatchIds` alongside `dispatchIds`. Customer receipt drafts populate the existing line `inspectionId` when the source line has been inspected.

### Return workflow additions (28 November 2026)

Customer returns carry a pending warehouse inspection snapshot validated by the inspection command. Supplier returns embed identified pre-dispatch inspection batches and optional per-line `shortClosedQty`. Stock movements for supplier dispatch carry optional exact portion and reservation debit snapshots for reversal. The collection count is unchanged.


User decision 22 Nov 2026 following lecturer feedback (separate plan/slip, remove blind count, simplified reconciliation, drop closing reason). New collection `stocktake_plans` (model `StocktakePlan`, nested `stocktake-plan-header.schema.js`, reusing `stocktake-header-scope.schema.js`) initially raised the registry to 59 collections. `stocktakes.header` adds optional `planId` (document identity of `StocktakePlan`), `planPeriodNo`, `planPeriodDueAt`, `settledLines[]` (`stocktake-settled-line.schema.js`) and `recountLines[]` (`stocktake-recount-line.schema.js`); unique partial index `stocktake_plan_period_once` on `stocktakes` `{header.planId, header.planPeriodNo}` (partial on non-cancelled `workflowStatus`, so a cancelled slip frees its period; amended 22 Nov 2026). The embedded `resolutionPlans` and their schemas stay for historical sessions only (no new writes). `src/shared/utils/blind-count.js` is deleted. Contracts: [STOCKTAKE_PLANS.md](docs/08_api/STOCKTAKE_PLANS.md), [STOCKTAKE_LIFECYCLE.md](docs/08_api/STOCKTAKE_LIFECYCLE.md#redesign--22-november-2026-current-contract). Index and collection are definitions in code only; nothing was built on a shared database.

## BF03 mixed packaging — 18 November 2026

`transfer_orders.items[].details.packagingState` (WAREHOUSE_TASK embedded schema) is optional `SEALED|LOOSE`, with no default. Explicit BF03 lines consume only that category; mixed entry creates separate items for independent partial progress. Historical absent values retain generic behavior. No collection, index, ref/relationship, ERD relationship or migration changes. See [contract](docs/08_api/location-movements/README.md#mixed-sealed-cartons-and-loose-pieces--18-november-2026) and current Data Dictionary. Other task kinds do not enable this mode.

## Customer details on documents — 17 November 2026

User decision: customers are not managed as catalogue records. New sales orders require `customerName` (1–160 characters) and allow `customerPhone` (up to 30 characters); the delivery address remains on the order. Creating an order does not query or create a Customer. Sales options return an empty compatibility `customers` array.

Customer-return creation sends warehouse and source lines only, without `customerId` or a customer selector. The server resolves name/phone from the source sales order or verified historical delivery and saves a snapshot on the return. Each new request is limited to one source document, while allowing multiple lines and split parts from that document. Warehouse access, source ownership/permissions, confirmed received quantity, claims, evidence, versions and idempotency remain enforced. Direct goods issues retain the sales-order link and no longer require a customer catalogue ID.

Historical verification requires customer name text and optional phone from the external document; verification/evidence remains mandatory. New historical sources with customer snapshots use the current inspection/acceptance/receipt flow without custody. Previously stored sources and custody ledgers retain their legacy behavior. Optional legacy customerId fields and the Customer collection remain readable; no records or collections are deleted or backfilled. Deploy FE and BE together; old clients sending customerId to new creation endpoints must update.

Validation: focused sales/return contract tests and the local direct-sales transaction test passed using an isolated database on the local rs0 replica set (port 27017). The transaction fixture creates a new sale and return with no Customer record, and separately verifies legacy custody compatibility. No Atlas write or migration was performed.

## Direct sales / returns — 17 November 2026

Latest explicit user decision supersedes manual-sale and custody requirements for new records. Sales Order → direct Goods Issue; Sales confirms evidenced customer receipt; Warehouse receives undelivered goods inline. New CR inspection records facts only, acceptance authorizes receipt, and only receipt posts STORE stock. Legacy mode markers are absent and retain original ledgers. Optional issue header/order/customer/sourceBalance and embedded customerReceipts, CR intakeMode/handbacks, and FAILED_DELIVERY receipt goodsIssueId add no collection. See [current contract](docs/08_api/GOODS_ISSUES.md) for permissions, exact caps, schema, compatibility and setup.

# Bản đồ model WMSD

Registry hiện hành ngày 13/12/2026 có 54 collection. Bốn loại phiếu nhập dùng chung `goods_receipts` gồm `PURCHASE`, `CUSTOMER_RETURN`, `FAILED_DELIVERY` và `OTHER`. Các snapshot thiết kế được giữ theo mốc lịch sử. [Sơ đồ hiện hành](docs/03_thiet_ke/DB_Current_2026-11-12_58/WMSD_DB_Design_Overview.drawio)

[Từ điển dữ liệu](docs/03_thiet_ke/DB_Current_2026-11-12_58/WMSD_Data_Dictionary.md) · [Rà trường từng bảng](docs/03_thiet_ke/DB_Rebuild_Review/38_Ra_soat_truong_58_bang.md) · [Phiếu duyệt](docs/03_thiet_ke/DB_Rebuild_Review/01_Danh_muc_duyet.md)

## 25/11/2026 — Bỏ năm trường sao chép trên chứng từ

Chứng từ và chứng từ nhúng không còn `tenLoaiPhieu`, `maDonVi`, `kyDanhSo`, `soThuTu`, `trangThaiTiengViet`. Mã phiếu giữ ở `_id`/`documentNo`, nhãn trạng thái tính lúc đọc từ `workflowStatus`. Dọn dữ liệu cũ trên localhost bằng `scripts/drop-vietnamese-document-fields.mjs`.

## Excel and opening stock — 16 November 2026

[Current contract](docs/08_api/EXCEL_AND_OPENING_STOCK.md): opening_stocks uses its existing document/item relationships. New optional item packagingState and measuredVolumeMm3 preserve physical packaging for opening imports; the one-initialization index was removed on 27/11/2026: a warehouse takes several opening documents for one cut-off (`warehouses.openingCutoffAt`) until the Owner closes it (`openingClosedAt`, `openingClosedBy`); `header.openingImportSource` accepts FILE or MANUAL. warehouses.stockOperationVersion (integer, default zero) serializes shared stock commands and location edits against opening posting without changing catalogue updatedAt. No collection or relationship was added. Legacy data needs the additive [local setup](docs/09_phat_trien/EXCEL_OPENING_SETUP.md) before exposing the feature. No remote rollout was performed.

## Registry và các file cùng tác động

`SalesOrder` chạy một luồng thống nhất cùng tham chiếu `PAPER` nội bộ. Khi lập phiếu xuất trực tiếp từ đơn bán (`DIRECT`), `StockReservation.demandRef` trỏ về đơn và dòng hàng, còn `executionRef` trỏ về phiếu và dòng xuất. Hợp đồng lịch giao cũ đã ngừng sử dụng ([hợp đồng lịch sử](docs/08_api/SALES_DELIVERY_SCHEDULE.md)).

Runtime dùng một registry qua `registerModels(connection)` từ `src/models/index.js`. `runtime.js` cung cấp model cho các API. Các schema nhúng và discriminator dùng chung collection của model cha. `registerReviewedModels` là alias tương thích. [Hợp đồng runtime](docs/08_api/NATIVE_MODEL_RUNTIME.md)

[Hợp đồng API hiện hành](docs/08_api/GOODS_RECEIPTS.md). Các bản v8/Atlas trước đây là bằng chứng triển khai có ngày; lượt đồng bộ này không ghi lên Atlas.

Các model có `documentNo` dùng `DocumentIdentity` cho `_id`. Kiểu này hỗ trợ mã mới nối bằng `-`, mã đã lưu có dấu cách quanh dấu nối và ObjectId lịch sử. [Hợp đồng định danh](docs/08_api/DOCUMENT_IDENTITIES.md).

## Toàn bộ collection

Put-away (14/12/2026) uses one `internal_transfer_requirements` record per eligible purchase or customer return receipt and one `transfer_orders` record per requirement. The unique partial indexes on `header.sourceDocumentId` and `header.requirementId` remain in place. Each receipt opens a shared PUTAWAY task with empty items. The receiving warehouse's staff can confirm placements in several trips. New tasks omit `header.assignedTo`, which remains required for all other transfer order kinds. Existing assignments remain readable. See the [Put-away API](docs/08_api/putaway/PUTAWAY_API.md) and [BF04 history](docs/99_lich_su/transfers_BF04/BF04_API.md).

| Collection | Một bản ghi dùng để làm gì | Nơi bắt đầu đọc trong src/models |
|---|---|---|
| `users` | Tài khoản nhân viên có một vai trò và được gán tối đa một kho đang hoạt động. Schema lưu mảng `warehouseIds`. Mật khẩu được băm, `lockReason` lưu lý do khóa và `lastLoginAt` ghi lần đăng nhập thành công gần nhất. | [user.model.js](../src/models/user.model.js) |
| `roles` | Metadata của một trong năm vai trò cố định. Quyền hiệu lực lấy từ [catalogue trong mã](../src/config/permissions.js). | [role.model.js](../src/models/role.model.js) |
| `warehouses` | Unique index có điều kiện trên isActive=true bảo đảm tối đa một kho hoạt động sau triển khai. Kho vật lý, kích thước; `layout3d` nháp gồm mặt bằng/khu vực/ô, `layout3dApplied` snapshot áp dụng và `layout3dAppliedAt`; `openingCutoffAt`/`openingClosedAt`/`openingClosedBy` là mốc và trạng thái chốt tồn đầu ([hợp đồng](docs/08_api/EXCEL_AND_OPENING_STOCK.md)). Ô thiết kế có thể giữ `locationId` của vị trí nghiệp vụ cùng kho; [hợp đồng chặng 2](docs/10_Kho3D/STAGE2_ZONES.md), [lớp hàng pallet](docs/10_Kho3D/STAGE3_PALLET_LAYERS.md) chỉ là phương án, không ghi tồn. Từ 09/12/2026 `weightEnforcement` (MONITOR mặc định / ENFORCED), `weightEnforcementChangedAt`, `weightEnforcementChangedBy` là chế độ [kiểm tải trọng theo kho](docs/08_api/RACK_STORAGE.md). | [warehouse.model.js](../src/models/warehouse.model.js) |
| `warehouse_locations` | Ô/vị trí thuộc một kho, loại ô, kích thước sử dụng và khoảng nâng phục vụ [kiểm sức chứa lúc xuất, cất và hoàn hàng](docs/08_api/RACK_STORAGE.md) (ô STAGING không giới hạn thể tích và nhận được hàng nhập, 09/12/2026); từ 09/12/2026 có `maxLoadKg` (tải trọng tối đa; tùy chọn; chặn cứng khi tăng tải ở kho `weightEnforcement = ENFORCED`, kho đó bắt buộc ô STORAGE khai báo). | [warehouse-location.model.js](../src/models/warehouse-location.model.js) |
| `categories` | Nhóm phân loại sản phẩm: 5 nhóm đã duyệt, mỗi sản phẩm thuộc một category. | [category.model.js](../src/models/category.model.js) |
| `conversions` | Hệ số Decimal128 có phiên bản theo sản phẩm, lô tùy chọn và mã đơn vị (`uomId` là chuỗi `Hộp`/`Viên`/`Mét vuông`; không có collection đơn vị). Dòng chứng từ giữ hệ số tại thời điểm lập. | [conversion.model.js](../src/models/conversion.model.js) |
| `products` | Hãng + SKU + màu; categoryId thuộc một nhóm; dài/rộng/cao từng viên (mm), `unitWeightKg` bắt buộc khi ghi (kg/đơn vị gốc, 13/12/2026), `baseUnit` bất biến thuộc Hộp, Viên, Mét vuông; imageUrls lưu tối đa 5 URL HTTPS theo thứ tự. `stockLockSeq` là bộ đếm kỹ thuật để giao dịch cùng sản phẩm được kiểm tra tuần tự. | [product.model.js](../src/models/product.model.js) |
| `suppliers` | Nhà cung cấp và thông tin liên hệ; theo dõi trạng thái chờ/kích hoạt/ngừng. | [supplier.model.js](../src/models/supplier.model.js) |
| `stock_holding_points` | Điểm theo dõi tồn tại vị trí kho. `IN_TRANSIT` và `dispatchLineId` phục vụ tương thích dữ liệu lịch sử. | [stock-holding-point.model.js](../src/models/stock-holding-point.model.js) |
| `inventory_balances` | Số dư theo điểm tồn, lô, chất lượng và chủ sở hữu; lượng dùng đơn vị gốc. OPEN/LOOSE parts retain measurements or use the existing estimate. Splits of known-volume stock, including partially received direct returns, can use a conservative `volumeUpperBoundMm3` instead of a fabricated measurement. | [inventory-balance.model.js](../src/models/inventory-balance.model.js) |
| `stock_transactions` | Một lần ghi tồn đã thành công, liên kết nghiệp vụ nguồn và mã chống ghi lặp. | [stock-transaction.model.js](../src/models/stock-transaction.model.js) |
| `stock_reservations` | Giữ hàng thực tế cho nhu cầu và lệnh thực hiện; theo dõi đã dùng, giải phóng hoặc chuyển. | [stock-reservation.model.js](../src/models/stock-reservation.model.js) |
| `supply_allocations` | Dữ liệu phân bổ nguồn PO/TR. Luồng đánh giá RR đã ngừng đọc. Chi tiết điều chuyển vẫn đọc bản ghi có sẵn. | [supply-allocation.model.js](../src/models/supply-allocation.model.js) |
| `approval_history` | Lịch sử quyết định theo đúng phiên bản phiếu/dòng, người quyết định và căn cứ. Dòng duyệt RR lưu lượng theo đơn vị gốc ở `itemDecisions[].approvedQtyBase`. | [approval-history.model.js](../src/models/approval-history.model.js) |
| `attachments` | Metadata ảnh/PDF và quyền truy cập bằng chứng; dữ liệu tệp lưu theo storageKey. | [attachment.model.js](../src/models/attachment.model.js) |
| `return_quantity_claims` | Giữ hạn mức theo nguồn giao/nhận để không đề nghị trả vượt lượng còn được trả. RELEASED and REACQUIRED preserve reassessment history; RECEIVED stays charged to the source. Prefix validation bounds resolved/reacquired quantities without a new field or index. | [return-quantity-claim.model.js](../src/models/return-quantity-claim.model.js) |
| `stocktake_snapshots` | Số tồn làm mốc theo ô/lô/chủ/chất lượng tại lúc khóa phạm vi. | [stocktake-snapshot.model.js](../src/models/stocktake-snapshot.model.js) |
| `stocktake_counts` | Các lần đếm/đếm lại, đơn vị/quy đổi và bằng chứng; chưa đếm khác với đã xác nhận 0. Correction hàng phát hiện giữ `correctsEmptyCountId` và `correctionReason` để liên kết append-only với xác nhận trống bị sửa. | [stocktake-count.model.js](../src/models/stocktake-count.model.js) |
| `stocktake_location_locks` | Lịch sử khóa ô khi kiểm kê; mỗi ô chỉ có một khóa đang hiệu lực. | [stocktake-location-lock.model.js](../src/models/stocktake-location-lock.model.js) |
| `notifications` | Thông báo theo nhân viên và trạng thái đọc; kèm theo dõi gửi email SMTP (`emailDelivery` PENDING/SENT/FAILED/SKIPPED, gửi thật từ 23/11/2026). Cảnh báo tồn dưới ngưỡng dùng `conditionKey`/`conditionState` (BELOW/RESOLVED) với nguồn `products`. | [notification.model.js](../src/models/notification.model.js) |
| `audit_logs` | Nhật ký người thao tác, kết quả và thay đổi; tách khỏi lịch sử số lượng tồn. Với phiếu nhập khác, `changes[].after` của trường `otherReceiptVersion` lưu nội dung từng lần ghi, gồm phiên bản nguồn nếu khôi phục. [Hợp đồng đọc lịch sử](docs/08_api/GOODS_RECEIPTS.md). Index `{occurredAt:-1,_id:-1}` và `{actorId:1,occurredAt:-1}` phục vụ màn hình Nhật ký hệ thống (23/11/2026). | [audit-log.model.js](../src/models/audit-log.model.js) |
| `system_events` | Công việc sau khi lưu thành công, như gửi thông báo/email và thử lại độc lập. | [system-event.model.js](../src/models/system-event.model.js) |
| `operation_records` | Ghi kết quả thao tác theo mã yêu cầu để chống xử lý lặp và liên kết kết quả. Lệnh hủy RR ghi `statusBefore` để kiểm lại quyền theo trạng thái trước khi hủy. Lệnh xác nhận đơn bán giữ theo số lượng. Kết quả lệnh lịch sử có thể chứa ID `stock_reservations` trong `resultRefs`. | [operation-record.model.js](../src/models/operation-record.model.js) |
| `return_source_locks` | Phối hợp xử lý đồng thời theo nguồn trả; hạn mức thực tế ở return_quantity_claims. | [return-source-lock.model.js](../src/models/return-source-lock.model.js) |
| `external_references` | Hồ sơ chứng từ nguồn bên ngoài. D07 còn chờ chốt người/quy trình xác minh; không tích hợp MISA. | [external-reference.model.js](../src/models/external-reference.model.js) |
| `product_batches` | Lô theo productId + manufacturerLot; số viên/thùng cố định và kích thước ngoài thùng (mm). Tone (`tone`) là mã tối đa 20 ký tự ngoài khóa duy nhất. API tạo lô VERIFIED yêu cầu Tone; `verificationReference`/`notes` (tối đa 500 ký tự) và `verifiedAt`/`verifiedBy` (đặt khi lô chuyển sang VERIFIED). | [product-batch.model.js](../src/models/product-batch.model.js) |
| `replenishment_requests` | Yêu cầu bổ sung cho một kho. Các dòng lưu lượng đề nghị theo đơn vị nhập và đơn vị gốc, cùng lượng duyệt `approvedQtyBase` theo đơn vị gốc. `reasonNote` tùy chọn trên dòng hiện tại và snapshot gửi duyệt. `closedBy`, `closedAt`, `closureReason` tùy chọn khi đóng RR. `header.salesOrderId` là `DocumentIdentity` tùy chọn, bất biến, trỏ tới SO. Index `rr_current_sales_order_unique` giới hạn một RR hiện hành mỗi SO và giữ các RR kết thúc để tra lịch sử. [Hợp đồng](docs/08_api/REPLENISHMENT_COVERAGE.md#yêu-cầu-mua-hàng-từ-đơn-bán) | [replenishment-request.model.js](../src/models/replenishment-request.model.js) |
| `purchase_orders` | Đơn mua từ một RR hoặc lập độc lập, với một nhà cung cấp và một kho. Lưu mã đơn vị giá `items[].priceUnit`, hệ số snapshot `items[].priceUnitsPerBase`, giá mua, tổng tiền và ngày dự kiến chung `header.expectedOn` cho phần chưa nhận. Chỉ sửa nội dung khi còn nháp. Từ 11/11/2026, `OPEN` và `PARTIAL` có lệnh đổi ngày dự kiến. Từ 29/11/2026, một RR có thể lập nhiều PO (mỗi PO một NCC), hạn mức kiểm trên tổng lượng các PO chưa hủy theo từng dòng RR; `replenishmentRequestId` dùng non-unique partial index và hủy PO vẫn gỡ trường này để tách khỏi PO đang hiệu lực. Các lần nhận thực tế liên kết qua hàng đến, phiếu kiểm và phiếu nhập. | [purchase-order.model.js](../src/models/purchase-order.model.js) |
| `goods_arrivals` | Mỗi lần hàng mua thực đến; giữ lịch sử kể cả khi từ chối toàn bộ, chưa tự tăng tồn sở hữu. | [goods-arrival.model.js](../src/models/goods-arrival.model.js) |
| `goods_inspections` | Phiếu nhập kho theo từng phần hàng đến. Phiếu mới lưu `GOOD`, `ACCEPT` và nguyên/lẻ theo đơn vị nhập. Vị trí tiếp nhận do BE gán lúc nhập kho. Thông tin kiểm nhận cũ còn nằm trên chứng từ lịch sử. | [goods-inspection.model.js](../src/models/goods-inspection.model.js) |
| `goods_receipts` | Phiếu nhập PURCHASE, CUSTOMER_RETURN, FAILED_DELIVERY, OTHER. `documentKind` chọn header và ràng buộc dòng. Ghi tồn theo luồng nguồn. | [goods-receipt.model.js](../src/models/goods-receipt.model.js) |
| `transfer_orders` | TO dùng chung cho chuyển ô, lấy hàng và xếp hàng; ghi nguồn/đích. PICK xác nhận trọn lệnh một lần. BF03 và từ 09/12/2026 cả PUTAWAY hỗ trợ nhiều lần OPEN/PARTIAL→CONFIRMED (PUTAWAY: lượng còn lại tính từ stock_transactions của TO, không đổi schema); mỗi chuyến là StockTransaction, hủy chỉ phần còn lại. Từ 09/12/2026 TO PUTAWAY có `destinationReservations[]` ([destination-reservation.schema.js](../src/models/destination-reservation.schema.js)) giữ chỗ ô đích ACTIVE→CONSUMED/RELEASED/EXPIRED; bỏ từng giữ chỗ ghi `releaseReasonCode`, `releaseNote`, `releasedBy`. Gợi ý ô cất xếp theo `putawayPriority` trong `capacity.js`: cùng lô, cùng mã hàng, ô trống, ô ghép (ô trống trước ô ghép từ 10/12/2026). | [transfer-order.model.js](../src/models/transfer-order.model.js) |
| `internal_transfer_requirements` | Yêu cầu cất hàng từ phiếu nhập mua hoặc khách trả đủ điều kiện, dùng để sinh TO cất hàng. | [internal-transfer-requirement.model.js](../src/models/internal-transfer-requirement.model.js) |
| `sales_orders` | Một luồng duy nhất (`DRAFT` → `CONFIRMED` → `PARTIAL` → `COMPLETED` \| `CANCELLED`), không còn `header.flow`. Lưu khách, ngày giao và hệ số quy đổi theo từng dòng. `confirmedAt` (Date) và `confirmedBy` (User) ghi lúc xác nhận. Khi chốt thiếu, ghi `shortClosedAt` (Date), `shortClosedBy` (User), `shortCloseReason` (String) và `items[].closedShortQtyBase` (Decimal128) theo đơn vị gốc. Các trường chốt thiếu là tùy chọn; bản đọc `toObject` tự bỏ `header.flow` lịch sử nếu còn trên DB. | [sales-order.model.js](../src/models/sales-order.model.js) |
| `delivery_schedules` | One schedule per scheduled SalesOrder, with planned deliveries, quantities per line, and FIFO reservation links. | [delivery-schedule.model.js](../src/models/delivery-schedule.model.js) |
| `warehouse_issue_requests` | Yêu cầu xuất do Sales chia từ đơn bán; mới lập chưa giữ hoặc trừ tồn. | [warehouse-issue-request.model.js](../src/models/warehouse-issue-request.model.js) |
| `delivery_orders` | Lệnh giao một đợt từ một kho theo WIR; có lịch, người nhận, địa chỉ và lượng cam kết. | [delivery-order.model.js](../src/models/delivery-order.model.js) |
| `sales_goods_issues` | GI_SALE/GI_OTHER: mã tham chiếu tay, sản phẩm/lượng/ghi chú; SALE có snapshot khách tùy chọn (`header.customerName`, `header.customerPhone`); SALES tạo PENDING_APPROVAL, Owner duyệt cùng ID sang DRAFT, không đổi tồn. Kho phân bổ lô/ô vào PICK TO rồi PGI. OD/giá nguồn cũ vẫn tương thích; approval User refs và bàn giao nhúng. [Goods Issue + sơ đồ quan hệ](docs/08_api/GOODS_ISSUES.md). | [sales-goods-issue.model.js](../src/models/sales-goods-issue.model.js) |
| `defect_reports` | Hồ sơ phần hàng nghi lỗi, nguồn phát hiện, dấu hiệu, bằng chứng và các lần kiểm. | [defect-report.model.js](../src/models/defect-report.model.js) |
| `stock_scrap_records` | Phiếu thực hủy theo phương án duyệt; chỉ trừ đúng lượng thực hủy. | [stock-scrap-record.model.js](../src/models/stock-scrap-record.model.js) |
| `stocktakes` | Đợt kiểm kê theo kho/phạm vi, lịch, mốc kích hoạt và chốt. `header.activatedByName` lưu tên người kích hoạt tại thời điểm kích hoạt; dòng phương án xử lý chênh lệch mang lý do (`details.reasonCode`, `details.reasonNote`, từ 18/11/2026). Từ 22/11/2026 header thêm `planId`/`planPeriodNo`/`planPeriodDueAt` (phiếu sinh từ kế hoạch), `settledLines[]` (dòng đã duyệt chênh lệch) và `recountLines[]` (dòng Owner yêu cầu đếm lại); `resolutionPlans` chỉ còn là lịch sử. Từ 23/11/2026 header thêm `countReasons[]` (`stocktake-count-reason.schema.js`): lý do chênh lệch do người đếm chọn cho lần đếm mới nhất của từng dòng. | [stocktake.model.js](../src/models/stocktake.model.js) |
| `stocktake_plans` | Kế hoạch kiểm kê định kỳ (22/11/2026): kho, phạm vi (vị trí/khu vực/lô/sản phẩm), tần suất MONTHLY/QUARTERLY/YEARLY, kỳ kế tiếp và phiếu đã sinh; không ghi tồn, không khóa ô. Mã `KHKK-<kho>-YYMMDD-<số>`. | [stocktake-plan.model.js](../src/models/stocktake-plan.model.js) |
| `app_settings` | Cài đặt hệ thống theo khoá (23/11/2026): `SALES_POLICY` (chính sách bán hàng & ngưỡng kho, có `version`, audit từng trường) và mốc `LOW_STOCK_LAST_SCAN` của tác vụ quét tồn. `value` do API sở hữu khoá kiểm tra. | [app-setting.model.js](../src/models/app-setting.model.js) |
| `error_logs` | Lỗi máy chủ (5xx), tác vụ nền và tiến trình (23/11/2026), gộp theo `fingerprint` (đếm `count`, `firstSeenAt`/`lastSeenAt`); có trạng thái đã xử lý. Không lưu body, query, cookie hay token. | [error-log.model.js](../src/models/error-log.model.js) |
| `stock_adjustments` | Phiếu điều chỉnh số lượng theo phần thiếu/thừa được duyệt khi chốt kiểm kê. | [stock-adjustment.model.js](../src/models/stock-adjustment.model.js) |
| `failed_deliveries` | Phần hàng đã xuất nhưng khách không nhận, gồm lý do, lượng và người đang giữ. | [failed-delivery.model.js](../src/models/failed-delivery.model.js) |
| `stock_quality_changes` | Phiếu chuyển lượng giữa trạng thái chất lượng; tổng lượng và vị trí không tự thay đổi. | [stock-quality-change.model.js](../src/models/stock-quality-change.model.js) |
| `customer_returns` | Yêu cầu trả sau khi khách đã nhận. `header.arrivalMode` bật xử lý nhiều đợt cho đề nghị trả trực tiếp. `header.inspectionMode=ACCEPTED_ONLY` ghi nhận lượng chấp nhận theo đợt cho đề nghị mới. Phiếu cũ giữ quy trình bàn giao đã có. Dòng kiểm và phần chưa đến giữ các hạn mức liên kết với nguồn. `items[].details.plannedDate` lưu ngày dự kiến theo từng dòng. Ngày cấp phiếu cũ dùng khi dòng chưa có giá trị. Phần hàng đã kiểm có thể lưu `qualityCode` và bao bì. Điều kiện thời hạn và tình trạng sử dụng chỉ có trên các bản ghi từ hợp đồng cũ. `shortClosure` lưu người chốt, thời điểm, lý do và số lượng theo dòng. `inspectionCorrections` liên kết kết quả kiểm đã thay và giữ dấu vết những dòng tách đã hoàn trả hạn mức. | [customer-return.model.js](../src/models/customer-return.model.js), [return-inspection-portions.schema.js](../src/models/return-inspection-portions.schema.js) |
| `supplier_returns` | Đề nghị trả NCC do chủ cửa hàng duyệt toàn bộ trước khi kế toán xác minh thỏa thuận theo dòng. Quyết định duyệt lưu trong `approval_history` với phạm vi `SUPPLIER_RETURN_REQUEST`. Mã tệp chứng cứ của thỏa thuận là tùy chọn. Các phần kiểm trong một dòng nguồn lưu số lượng, ghi chú và các trường chất lượng, bao bì tùy chọn. Phiếu xuất lấy số lượng và ghi chú từ phần tương ứng. `header.relatedStocktakeId` lưu chứng từ kiểm kê cùng kho khi có liên kết. | [supplier-return.model.js](../src/models/supplier-return.model.js), [supplier-return-inspection.schema.js](../src/models/supplier-return-inspection.schema.js) |
| `supplier_return_issues` | Phiếu thực xuất trả phần thuộc cửa hàng theo lượng đã thống nhất với NCC. | [supplier-return-issue.model.js](../src/models/supplier-return-issue.model.js) |
| `custody_receipts` | Nhận vật lý hàng thuộc khách/NCC; chiếm chỗ nhưng chưa thuộc cửa hàng. | [custody-receipt.model.js](../src/models/custody-receipt.model.js) |
| `custody_releases` | Bàn giao lại hàng giữ hộ chưa chuyển sang sở hữu cửa hàng. | [custody-release.model.js](../src/models/custody-release.model.js) |
| `stock_reversals` | Phiếu đề nghị/duyệt đảo toàn bộ lần ghi tồn sai đủ điều kiện, giữ liên kết giao dịch gốc. | [stock-reversal.model.js](../src/models/stock-reversal.model.js) |
| `opening_stocks` | Phiếu số dư ban đầu đã đối chiếu/xác minh theo ô, lô, chất lượng và chủ hàng; mỗi kho nhiều phiếu (nhập từng phần) cho một mốc cho tới khi chốt. | [opening-stock.model.js](../src/models/opening-stock.model.js) |

## Khi thay một model

Tìm collection, ref, model name và các trường liên quan bằng `rg` trong `src/modules`, `src/seeds`, `src/migrations`, `test` và `git_doc`. Kiểm bên tiêu thụ trước khi đổi tên/kiểu. Cập nhật mục tương ứng trong Data Dictionary và sơ đồ nếu cấu trúc đổi, thêm test hành vi cần bảo vệ, ghi cả hai changelog. Lưu ý source reference tới `_id` dòng nhúng phải kèm chứng từ đúng cha.

## Cách lưu sau gộp

[Quyết định gộp 10 bảng](docs/03_thiet_ke/DB_Rebuild_Review/36_Gop_10_bang.md). Số dư tồn chứa packagingPortions[] thay chồng hàng. Registry migration chỉ dùng đọc dữ liệu lịch sử.

[Gộp tiếp 5 bảng](docs/03_thiet_ke/DB_Rebuild_Review/37_Gop_them_5_bang.md): hiện còn 58 collection.

Đã bỏ ba builder không còn importer: reviewed-events.js, reviewed-support.js, reviewed-workflows.js. [Category v8 và kiểm thư mục](docs/03_thiet_ke/DB_Rebuild_Review/40_Category_va_don_model.md).

## Native return workflows — 7 November 2026

See [current return API and compatibility rules](docs/08_api/RETURN_WORKFLOWS_NATIVE.md). SupplierReturn item details now distinguish an honest PROPOSED request from VERIFIED agreement facts, bind sourceBalanceId and optionally an evidenced defectHoldId. Embedded dispositions preserve targetQuality; defect headers preserve sourceKind. ExternalReference and its embedded items carry verified historical customer/warehouse/evidence, lot/conversion and prior returns without synthetic POD. CustodyRelease also holds supplier acknowledgements when supplier-owned goods are returned. Holds, plans, inspections, movements and claims retain their existing parents and IDs. These return changes added no collections or nested schema files. The 59-collection baseline preceded the local UOM and replenishment changes described below. Missing historical warehouse/source facts are not invented; no database migration or rollout was executed.

Mốc Iteration 1 ngày 06/11: [Data Dictionary 60 collections](docs/03_thiet_ke/DB_Current_2026-11-06_60/WMSD_Data_Dictionary.md), [quan hệ thay đổi](docs/03_thiet_ke/DB_Current_2026-11-06_60/Iteration1_Model_Relationships.mmd). Phiếu nhập đã được gộp trong schema 09/11 ở đầu bản đồ.

## Nguồn và cảnh báo RR — 11/11/2026

`ReplenishmentRequest.items[].details.source` giữ tham chiếu đã kiểm, `evaluatedAt`, các snapshot cảnh báo và giải trình. `submissions[].lines[].evaluation` giữ bản tại thời điểm gửi duyệt. `canonicalSourceKey`, `evaluationKey`, lượng đề xuất và các snapshot coverage cũ là trường tương thích dữ liệu lịch sử. Đợt 1 gỡ collection `replenishment_locks`, bộ đếm `SalesOrder.replenishmentPlanningVersion` và `WarehouseTransferRequest.header.executionStatus`. Xem [migration và rollback](docs/09_phat_trien/DB_PHASE_ONE.md). `SupplyAllocation` còn được đọc trong luồng điều chuyển và không tham gia đánh giá RR. Xem [hợp đồng RR](docs/08_api/REPLENISHMENT_COVERAGE.md).

## Lưu theo ô kệ ngày 05/12/2026

Ô kệ có địa chỉ kho/kệ/tầng/ô ngang và chứa tối đa một pallet của một lô (thay thế 09/12/2026: một ô STORAGE chứa nhiều mã hàng, nhiều lô trong sức chứa thể tích; mỗi số dư vẫn tách theo lô, chất lượng, chủ sở hữu). Chiều cao sử dụng lấy từ tầng sau khi trừ khoảng nâng. Quy cách lô và số đo thực tế xác định kích thước cả khối gồm đế. [Quy cách và cách chuyển đổi](docs/08_api/RACK_STORAGE.md).

Từ 15/12/2026, `header.assignedCounterIds` của phiếu và kế hoạch kiểm kê chỉ còn để đọc dữ liệu cũ. Mọi nhân viên kho có quyền thuộc kho đó đều được đếm, từng lần lưu ghi `countedBy`. Với RELOCATE, `createdBy` quyết định quyền sửa và hủy, không giới hạn người xác nhận trong nhóm Warehouse Staff cùng kho.

`inventory_balances.fitAcceptedFor` là trường tùy chọn của dữ liệu cũ. Từ 15/12/2026, giá trị này không cho phép cất hoặc chuyển hàng vượt giới hạn thể tích của ô đích.

Không đổi schema. Nếu tổng thể tích dự kiến vượt sức chứa, máy chủ từ chối lần xác nhận với HTTP 400 `DESTINATION_SPACE_INSUFFICIENT`. Xem [quy tắc sức chứa](docs/08_api/RACK_STORAGE.md).
