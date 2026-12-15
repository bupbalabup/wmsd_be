## 15/12/2026 — Tên người kích hoạt phiếu kiểm kê

Thêm trường tùy chọn `stocktakes.header.activatedByName`. Phiếu đã lưu vẫn đọc được. Không cần chuyển đổi dữ liệu.

## 15/12/2026 — Phạm vi thực hiện theo kho

Không đổi schema. `assignedCounterIds` trên phiếu và kế hoạch kiểm kê giữ để tương thích dữ liệu cũ. Quyền đếm dựa trên vai trò và kho hiện tại. Với `RELOCATE`, nhân viên kho xác nhận được dù người lập là tài khoản khác. Quyền sửa và hủy vẫn xét `createdBy`. Chứng từ cũ không phải chuyển đổi.

## 15/12/2026 — Giới hạn thể tích ô

Theo yêu cầu của người dùng, `checkBinCapacity` từ chối tổng thể tích tồn và phần giữ chỗ còn hiệu lực nếu vượt sức chứa của ô. Cất hàng và chuyển vị trí không còn bước xác nhận vượt giới hạn. Trường `inventory_balances.fitAcceptedFor` cũ không còn tác dụng. Giữ nguyên schema và dữ liệu, không cần chuyển đổi. Quy tắc của khu tập kết không đổi.

## 14/12/2026 — Cất hàng theo kho

Theo yêu cầu của người dùng, `transfer-order-header.schema.js` chỉ bỏ ràng buộc bắt buộc của `assignedTo` với PUTAWAY. Lệnh mới lưu người tạo tại `createdBy`. Các lệnh đang có vẫn được xử lý theo kho. Không thay đổi chỉ mục, không cần cập nhật dữ liệu cũ. Kiểm tra API bằng hai nhân viên cùng kho trong `test/sales-order-simple.integration.test.js`.

## 14/12/2026 — Bỏ `SalesOrder.header.flow`

- Bỏ trường `flow` khỏi `src/models/sales-order-header.schema.js`. `SalesOrder` dùng một luồng duy nhất (`DRAFT` → `CONFIRMED` → `PARTIAL` → `COMPLETED` | `CANCELLED`).
- `src/models/sales-order.model.js` xóa `header.flow` trên kết quả `toObject` khi đọc bản ghi lịch sử nếu trường này còn tồn tại trong DB.

## 13/12/2026 — Siết ràng buộc đơn vị và dữ liệu kho

Đơn vị trên sản phẩm, quy đổi và dòng chứng từ dùng enum chuỗi cố định. Quy cách đóng gói dùng Hộp. Khối lượng phải dương khi ghi sản phẩm. Đối chiếu hệ số khi kiểm kê và lọc lô chưa xác minh. Scripts cũ không tạo lại uoms. Migration harden-unit-catalogue bổ sung index, giới hạn một kho hoạt động, bỏ index nhập tồn đầu cũ, siết validator và bù diện tích. Không thay hệ số lịch sử hoặc ID người tạo cũ.

## 13/12/2026 - conversions.uomId lưu mã đơn vị

`Conversion.uomId` đổi từ ObjectId sang String (enum `Hộp`, `Viên`, `Mét vuông`), giữ tên trường và hai unique index. Đơn vị là const trong `src/shared/utils/units.js`. Dữ liệu cũ phải chuyển bằng `scripts/migrate-conversion-unit-codes.mjs`; Atlas `wmsd_database` đã chuyển 770 bản ghi ngày 13/12/2026. Gỡ `Object.freeze` khỏi các hằng số. Xem [change log](../../git_doc/change_logs.md).

## 12/12/2026 - Danh mục quyền chuyển khỏi thư mục seed

`role.model.js` nhập `ROLE` từ `src/config/permissions.js` (trước là `src/seeds/data/permissions.data.js`). Không đổi schema, index hay dữ liệu.

## 12/12/2026 - Gỡ chuyển kho liên kho (BF04), tách module cất hàng

Theo yêu cầu người dùng (cửa hàng chỉ có một kho): xóa BF04 khỏi code, dữ liệu mẫu, giao diện và tài liệu hiện hành; giữ cất hàng mua và BF03. Toàn bộ mã cũ nằm ở nhánh `backup/warehouse-transfer-bf04` của cả hai kho mã (tạo từ HEAD của HieuDT trước khi gỡ) để mở lại khi cần.

**Gỡ.** Module `src/modules/transfers`; model `WarehouseTransferRequest`, `TransferDispatch`, `StockDiscrepancy` và các schema lồng liên quan (còn 56 collection nghiệp vụ, 59 gồm hệ thống); loại `TRANSFER` của phiếu nhập (`GoodsReceipt`) và phiếu xuất (`issueKind`); nguồn `TRANSFER_REQUEST` ở đề nghị bổ sung và trả hàng; hàng đợi chuyển kho và chênh lệch ở dashboard; thông báo chuyển kho; số tài liệu TR, TD, MWTR, DISC, YCĐC, PXĐC, PNĐC, CLCK; quyền `stock_transfer:create/update/approve/dispatch/approve_variance` (106 xuống 101 mục). Giữ `stock_transfer:read` và `stock_transfer:receive` (nay là đọc và xác nhận cất hàng), cùng tên lệnh `CREATE_TRANSFER_REQUIREMENT` và `CONFIRM_TRANSFER_TASK`.

**Tách.** Module mới `src/modules/putaway` (gắn tại `/api/putaway`) chứa dịch vụ, route, validation, gợi ý vị trí, giữ chỗ ô đích, tiến độ và nhật ký cất hàng, cùng `destination-capacity.js` và `bin-candidates.js` mà chuyển vị trí và khách trả trực tiếp dùng chung. Thêm `GET /api/putaway/locations` cho ô chọn vị trí. `TransferOrder` và `InternalTransferRequirement` giữ lại vì cất hàng mua, BF03 và lấy hàng bán dùng chung. Phía giao diện: `src/features/putaway`, không còn trang `/transfers`.

**Dữ liệu mẫu.** `drop-transfers.js` loại phần chuyển kho khỏi bộ mẫu lịch sử; ví dụ chuyển vị trí thay cho ví dụ chuyển kho.

**Tài liệu.** MODEL_MAP, PROJECT_GUIDE, README, ba file luật, context; hợp đồng mới [PUTAWAY_API](docs/08_api/putaway/PUTAWAY_API.md); tài liệu BF04 cũ chuyển sang `docs/99_lich_su/transfers_BF04`. Các ảnh chụp từ điển dữ liệu theo ngày giữ nguyên làm lịch sử.

**Kiểm tra đã chạy.** `npm test` (36 test, 32 đạt, 4 bỏ qua), kiểm cú pháp, nạp `app.js`, `node src/seeds/rebuild/run.js` (xem trước, kiểm tham chiếu, sổ kho, giữ chỗ), `npm run docs:check`. Frontend: `tsc --noEmit`, các test `putawayAllocation`, `putawayRouteAccess`, `PurchasingLists`, `LotDetailPage`, nhóm receipts và goods-issues. **Chưa chạy**: các test tích hợp cần MongoDB replica set (không có trên máy này); một số test tích hợp đã bỏ ca chuyển kho nên cần chạy lại khi có DB.

## 12/12/2026 - Gỡ collection customers và customerId

Theo yêu cầu người dùng: không có danh mục khách hàng và hệ thống không còn lưu `customerId`. Xóa model `Customer` (collection `customers`), API `/api/customers`, quyền `customer:read|create|update` và trường `customerId` trên đơn bán, phiếu xuất bán, tham chiếu ngoài và phiếu trả hàng. Chứng từ lưu `customerName`, `customerPhone` và địa chỉ giao. Hàng khách gửi giữ hộ (custody `ownerType=CUSTOMER`) nay có `ownerId` là `_id` của yêu cầu trả hàng đã nhận hàng. Nguồn lịch sử xác minh nhập tên khách thay cho mã khách. Còn 57 collection (54 nghiệp vụ, 3 hệ thống).

## 12/12/2026 - Đơn vị tính cố định, gỡ collection uoms

Chỉ dùng ba đơn vị Hộp (đơn vị hộp), Viên và Mét vuông (1.000.000 mm²). Xóa model `Uom`, collection `uoms`, API `/api/uoms/*` và quyền `uom:*`. Danh sách đơn vị là hằng số trong `src/shared/utils/units.js` với `_id` cố định, nên `conversions.uomId` đã lưu vẫn trỏ đúng đơn vị; `Conversion.uomId` là ObjectId thuần. Dữ liệu mẫu không còn sinh collection `uoms`. Frontend đọc danh sách cố định, không gọi API.

## 12/12/2026 - Số lượng nguyên hộp trên chứng từ trả hàng

Dòng đề nghị khách trả lưu `details.cartonQtyBase`. Dòng phiếu nhập khách trả và dòng phiếu xuất NCC lưu `cartonQtyBase`. Trường Decimal128 tùy chọn đếm lượng nguyên hộp theo đơn vị gốc và nhận 0 cho hàng lẻ. [Hợp đồng trả hàng](../../git_doc/docs/08_api/RETURN_WORKFLOWS_NATIVE.md)

## 10/12/2026 - Customer contacts and stock returns

Customer adds optional address. CustomerReturn adds optional address and sale-price facts. SupplierReturn adds an optional stockOrder flag and STOCK_ORDER item phase with return price. SupplierReturnIssue adds optional pick and staging balance references and a staging location. Existing collections and document identifiers carry forward. [Return workflows](../../git_doc/docs/08_api/RETURN_WORKFLOWS_NATIVE.md)

## 10/12/2026 - Bỏ calibre khỏi product_batches

Model chỉ còn Tone cho mã nhận diện bổ sung của lô. API tạo lô VERIFIED yêu cầu Tone. Khóa duy nhất `productId + manufacturerLot`, quy cách, thông tin xác minh và tham chiếu giữ nguyên. Seed gỡ khóa cũ trước khi dựng qua schema. Các trường `requiredCalibre` trên dòng chứng từ thuộc hợp đồng riêng. [Migration và rollback](../../git_doc/docs/09_phat_trien/LOT_CALIBRE_MIGRATION.md).

## 10/12/2026 — Ô trống trước ô ghép khi gợi ý cất hàng

Theo yêu cầu người dùng, `putawayPriority` (`src/models/capacity.js`) trả 3 cho ô trống và 4 cho ô đang có mã hàng khác (trước đó ngược lại). `allocateBins` vì vậy chọn ô trống trước ô ghép. Không đổi schema, index hay dữ liệu. [Quy tắc](../../git_doc/docs/08_api/RACK_STORAGE.md)

## 09/12/2026 - Chốt thiếu đơn bán SIMPLE

`sales_orders` có thêm ba trường tùy chọn ở gốc: `shortClosedAt`, `shortClosedBy` (User) và `shortCloseReason`. Dòng đơn lưu `closedShortQtyBase` dưới dạng Decimal128 không âm. Tiến độ dùng 0 với dòng cũ chưa có trường. Giữ cấu trúc collection và chỉ mục hiện hành. [Hợp đồng đơn bán](../../git_doc/docs/08_api/sales-orders/README.md#warehouse-issue-orders-and-short-closure)

## 09/12/2026 — Bộ đếm kiểm khả dụng theo sản phẩm

`products.stockLockSeq` mặc định 0, tự sinh khi cập nhật sản phẩm cũ. Xác nhận SO SIMPLE giữ số lượng. Khóa tồn vật lý dùng `executionRef` hiện có để trỏ đến từng dòng phiếu xuất trực tiếp. [Hợp đồng](../../git_doc/docs/08_api/sales-orders/README.md#availability-and-commitments).

## 09/12/2026 — Ô tập kết không giới hạn thể tích

Quyết định người dùng: `checkBinCapacity` (`src/models/capacity.js`) bỏ qua ô `warehouse_locations.locationType = STAGING`. Không đổi schema, không migration. Ô tập kết cũng nhận được hàng nhập (xem [RACK_STORAGE.md](../../git_doc/docs/08_api/RACK_STORAGE.md) và [change_logs.md](../../git_doc/change_logs.md)).

## 09/12/2026 — Kiểm tải trọng theo kho và bỏ từng giữ chỗ ô đích

## 2026-12-09
StocktakeSnapshot hỗ trợ lưu ghi chú và liên kết sửa xác nhận trống trước lần đếm đầu. Mọi trường mới là tùy chọn. StocktakeCount chấp nhận sửa xác nhận trống có lý do và bằng chứng tùy chọn.

Thay mục "`maxLoadKg` bắt buộc với ô STORAGE" cùng ngày (chưa commit, đã bỏ). Chỉ thêm trường tùy chọn, không migration, không gán giá trị:

- `warehouses.weightEnforcement` (`MONITOR` / `ENFORCED`, thiếu = MONITOR), `weightEnforcementChangedAt`, `weightEnforcementChangedBy`.
- `destinationReservations[]`: `closeReason` thêm `RELEASED_BY_USER`; trường mới `releaseReasonCode`, `releaseNote`, `releasedBy`.
- `warehouse_locations.maxLoadKg` vẫn tùy chọn; chỉ bắt buộc với ô STORAGE khi kho ENFORCED. Chi tiết: [RACK_STORAGE.md](../../git_doc/docs/08_api/RACK_STORAGE.md).

## 09/12/2026 — Tải trọng ô và giữ chỗ ô đích (Phase 5D/5E)

Chỉ thêm trường, không đổi trường cũ, không migration, không xóa dữ liệu:

- `products.unitWeightKg` (Decimal128, tùy chọn, > 0, tối đa 3 chữ số thập phân).
- `warehouse_locations.maxLoadKg` (Decimal128, tùy chọn, > 0, tối đa 3 chữ số thập phân).
- `transfer_orders.destinationReservations[]` (schema mới [destination-reservation.schema.js](destination-reservation.schema.js)): locationId, receiptLineId, productId, batchId, reservedQty, consumedQty, status ACTIVE/CONSUMED/RELEASED/EXPIRED, expiresAt, createdBy, createdAt, closedAt, closeReason. Index partial `{ destinationReservations.locationId: 1, destinationReservations.status: 1 }` với status ACTIVE.

`capacity.js` thêm `productWeight`, `locationLoadCheck`, `binRoom`; `allocateBins` nhận `freeLoadKg`/`unitWeightKg`; `checkBinCapacity` nhận `data.reserved_volumes`. Rollback: bỏ code mới; dữ liệu cũ vẫn đọc được vì các trường đều tùy chọn (có thể `$unset` ba trường nếu muốn xóa hẳn). Quy tắc: [RACK_STORAGE.md](../../git_doc/docs/08_api/RACK_STORAGE.md), [BF04_API.md](../../git_doc/docs/08_api/transfers/BF04_API.md).

## 09/12/2026 — Mixed SKU, gợi ý vị trí, cất hàng một phần

Không đổi schema, index hay collection; không migration. `checkBinCapacity` bỏ lỗi "Ô chỉ chứa một lô", cộng thể tích mọi số dư của ô và báo cảnh báo theo m³ khi ô có nhiều mã hàng (`productCount`, các trường số lượng một mã để null; có nhiều lô thì kèm `batchIds`). Thêm hàm thuần `fitsDimensions`, `putawayPriority`, `allocateBins` trong `capacity.js`. `transfer_orders.workflowStatus = 'PARTIAL'` nay dùng cho cả TO PUTAWAY. Tải trọng (unitWeightKg/maxLoadKg) hoãn. [Quy tắc](../../git_doc/docs/08_api/RACK_STORAGE.md)

## 09/12/2026 - Liên kết yêu cầu mua hàng với đơn bán SIMPLE

`ReplenishmentRequest.header.salesOrderId` thêm `DocumentIdentity` tùy chọn, bất biến, tham chiếu `SalesOrder`. Index `rr_current_sales_order_unique` chỉ giữ duy nhất trong `DRAFT`, `SUBMITTED`, `APPROVED`, `CLOSED` và chỉ nhận ref BSON string/ObjectId. RR thủ công, RR lịch sử và dữ liệu đang có không cần backfill. [Cài index](../../git_doc/docs/09_phat_trien/DB_PHASE_ONE.md#index-rr-từ-đơn-bán--09122026)

## 09/12/2026 - Biên nhận xác nhận đơn bán

`operation_records.resultRefs[].documentType` chấp nhận `stock_reservations`. Lệnh xác nhận đơn bán `SIMPLE` dùng các tham chiếu này để trả ID của bản ghi giữ hàng. Không cần backfill hoặc đổi index. [Hợp đồng đơn bán](../../git_doc/docs/08_api/sales-orders/README.md)

## 09/12/2026 - Đơn bán nháp

`SalesOrder.header.flow` là enum tùy chọn `SIMPLE`. `confirmedAt` (Date) và `confirmedBy` (User) ở gốc, để trống khi lưu nháp. Các trường mới tương thích với bản ghi cũ và không cần backfill. [Hợp đồng đơn bán](../../git_doc/docs/08_api/sales-orders/README.md)

## 08/12/2026 - Ngày dự kiến theo dòng khách trả

Dòng đề nghị khách trả có `details.plannedDate` tùy chọn. Phần tách từ một đợt kiểm giữ cùng ngày với dòng nguồn. Ngày cấp phiếu cũ vẫn đọc được. Xem [hợp đồng trả hàng](../../git_doc/docs/08_api/RETURN_WORKFLOWS_NATIVE.md).

## 08/12/2026 - Trạng thái trước khi hủy RR

`operation_records.statusBefore` là chuỗi tùy chọn. Lệnh hủy RR lưu trường này cùng biên nhận để kiểm lại quyền khi gửi cùng mã thao tác. Biên nhận cũ được kiểm theo dấu vết duyệt và người lập trên RR. [Hợp đồng RR](../../git_doc/docs/08_api/REPLENISHMENT_COVERAGE.md)

## 07/12/2026 — Cảnh báo thiếu khoảng nâng ở ô đích BF04

Không đổi schema. `checkBinCapacity(data, destinations, onLiftWarning)` báo riêng trường hợp ô đích vừa mặt đáy nhưng thiếu khoảng nâng, thay vì chặn ngay. `verifyCapacity` dùng báo cáo này để trả `RACK_FIT_WARNING` hoặc ghi `inventory_balances.fitAcceptedFor` khi token khớp. Xem [quy tắc vận hành](../../git_doc/docs/08_api/RACK_STORAGE.md).

## 07/12/2026 - Nhãn hộp khi kiểm sức chứa

Cảnh báo kiểm lưới bao bì của ô sàn dùng nhãn hộp. [Quy tắc sức chứa](../../git_doc/docs/08_api/RACK_STORAGE.md)


## 06/12/2026 — Kiểm sức chứa khi ghi tồn

`checkBinCapacity` kiểm lưới thùng cho ô STORAGE sàn và chặn vượt sức chứa ở ô kệ đích. Dữ liệu kích thước, quy cách lô và tồn hiện có tiếp tục được dùng. Xem [quy tắc vận hành](../../git_doc/docs/08_api/RACK_STORAGE.md).

## 06/12/2026 - Đổi mã đơn vị thùng cũ "Thùng" thành "Hộp" trên dữ liệu mua hàng và tồn kho

Không đổi schema. Dữ liệu: `items[].enteredUnit`, `items[].priceUnit`, `items[].packagingSnapshot.packageUnit` của `replenishment_requests`, `purchase_orders`, `goods_inspections`, `goods_receipts` và `packagingPortions[].packagingSnapshot.packageUnit` của `inventory_balances` đổi từ "Thùng" sang mã hiện tại của cùng đơn vị (`uoms` `_id 6845204b…15ae`, "Hộp"); `version` của tài liệu bị đổi tăng 1. Đã chạy trên Atlas `wmsd_database` ngày 06/12/2026 bằng `scripts/rename-unit-code-snapshots.mjs`. Không đổi chứng từ của module khác, `stock_transactions`, `audit_logs` và lịch sử gửi duyệt RR (`submissions[].lines`). Xem [change log](../../git_doc/change_logs.md).

## 01/12/2026 - Chứng cứ thỏa thuận trả NCC tùy chọn

Dòng đã xác minh giữ số lượng thỏa thuận, phiên bản, người xác minh và thời điểm xác minh. `agreementEvidenceId` chỉ lưu khi có tệp được chọn. Dữ liệu cũ vẫn đọc được và không cần migration.

## 30/11/2026 - Chất lượng và bao bì trên phiếu kiểm hàng trả

Phần kiểm khách trả thêm `qualityCode` tùy chọn và cho phép vắng tình trạng sử dụng và điều kiện thời hạn. Dòng và phần kiểm trả NCC thêm `qualityCode` và `packagingCondition` tùy chọn. Phiếu đã lưu tiếp tục đọc được theo các trường có sẵn. Không có migration.

## 30/11/2026 - Snapshot đơn vị giá PO

`purchase_orders.items[]` lưu mã Uom `priceUnit` và hệ số Decimal128 `priceUnitsPerBase` bắt buộc. Seed ghi theo hợp đồng mới. PO hiện có cần migration trước khi phục vụ bằng phiên bản này. Xem [hướng dẫn migration](../../git_doc/docs/09_phat_trien/HUONG_DAN_CODE_RR_NHAP_CAT_HANG.md#migration-đơn-vị-giá-po).

## 29/11/2026 - Cho phép 1 RR lập nhiều PO và bổ sung đóng RR (`CLOSED`)

- `purchase_orders`: bỏ `unique: true` khỏi partial index `{ replenishmentRequestId: 1 }` để 1 RR có thể liên kết nhiều PO đang hiệu lực (mỗi PO một NCC, hạn mức kiểm theo tổng lượng từng dòng RR). DB cũ cần chạy `node scripts/migrate-multi-po-rr.mjs --apply` (thêm `--allow-remote` cho Atlas) để drop unique index cũ và tạo lại non-unique index.
- `replenishment_requests`: thêm 3 trường tùy chọn `closedBy`, `closedAt`, `closureReason` và trạng thái `CLOSED`. Dữ liệu cũ không cần migration.
- Seed `src/seeds/rebuild/data.js`: bổ sung điền `items[].purchaseOrderItemId` cho phiếu nhập mua (`PURCHASE`, như `PN-202610-001` của `PO-202610-001`); DB cũ có thể backfill an toàn bằng cùng script `migrate-multi-po-rr.mjs`.

## 29/11/2026 - Thay kết quả kiểm khách trả và tham chiếu kiểm kê NCC

`customer_returns` lưu lịch sử thay kết quả và liên kết dòng/phiên kiểm đã thay. `supplier_returns.header.relatedStocktakeId` là tham chiếu tùy chọn cùng kho. Các trường mới đều có thể vắng trên dữ liệu cũ. Không có collection mới hoặc yêu cầu migration.

## 29/11/2026 — Tách dòng kiểm và khách trả nhiều đợt

Thêm chế độ nhận nhiều đợt trên đề nghị khách trả trực tiếp, cờ chờ xử lý ngoại lệ và thông tin chốt thiếu theo dòng. Phiếu kiểm trả NCC lưu các phần số lượng và tình trạng trên cùng dòng nguồn. Các trường đều tùy chọn với dữ liệu cũ.

## 27/11/2026 — Nhập tồn đầu kỳ từng phần


### 28 November 2026 — Customer-return receipt draft fields

Customer return receipt lines now accept the existing optional destination and quality fields. No new collection, persisted field, or migration.



### 29 November 2026 — Return planned dates and inspection links

Added optional calendar dates to customer and supplier return headers and draft dispatch IDs to supplier inspections. Customer receipt drafts use the existing inspection reference on receipt lines. Existing documents require no migration.

### 28 November 2026 — Return workflow additions

Add optional pending inspection snapshot to customer returns. Add optional supplier inspection requirement, embedded inspection batches and short-closed quantity to supplier returns. Add optional dispatch packaging and reservation snapshots to stock movements. Customer return claims recognize a linked `RECEIPT_REVERSED` event. Existing records remain readable with no migration.


Theo plan `PLAN_import_san_pham_va_ton_dau_ky.md` đã chốt với người dùng:

- `warehouses` thêm `openingCutoffAt` (mốc số đếm tồn đầu của kho), `openingClosedAt` và `openingClosedBy` (Chủ cửa hàng chốt tồn đầu). Đều tùy chọn.
- `opening_stocks.header.openingImportSource` nhận thêm `MANUAL`.
- Bỏ unique index `opening_stock_file_import_once` trên `opening_stocks`: một kho được nhiều phiếu POSTED.
- Không đổi `products` (giữ unique hãng + SKU + màu) và `product_batches`.
- DB đã chạy setup cũ phải chạy lại `scripts/setup-opening-stock.mjs --apply` (hoặc bản mongosh) trước khi deploy: xóa index và backfill `openingCutoffAt` từ phiếu POSTED cũ. Chi tiết: [hợp đồng API](../../git_doc/docs/08_api/EXCEL_AND_OPENING_STOCK.md), [setup](../../git_doc/docs/09_phat_trien/EXCEL_OPENING_SETUP.md).

## 26/11/2026 — Hoàn tất phiếu xuất bán theo yêu cầu khách

Thêm vào `sales_goods_issues`: `header.completedAt`, `header.completedBy` (thời điểm và người bấm Hoàn tất; có giá trị thì phiếu khóa) và `items[].deliveredQtyBase` (Decimal tùy chọn, số lượng khách thực nhận, sửa được sau khi bàn giao cho tài xế tới khi Hoàn tất). Không đổi index, quan hệ; phiếu cũ không có các trường này coi như chưa hoàn tất, không cần migration.

## 26/11/2026 — Địa chỉ giao không bắt buộc

`sales_orders.header.deliveryAddressSnapshot` và `warehouse_issue_requests.header.deliveryAddressSnapshot` chuyển thành chuỗi tùy chọn (tối đa 500 ký tự) theo quyết định người dùng: yêu cầu mua hàng của khách không bắt buộc địa chỉ. Không đổi index, quan hệ; dữ liệu cũ có địa chỉ vẫn hợp lệ, không cần migration.

## 26/11/2026 — Tên người lấy hàng trên TO

Thêm `transfer_orders.header.pickerName` (chuỗi tùy chọn, tối đa 160 ký tự) lưu tên người lấy hàng & bàn giao gõ tay cho TO lấy hàng. Không đổi `assignedTo`, index, quan hệ hay migration; dữ liệu cũ không có trường này vẫn đọc bình thường.

## 25/11/2026 — Optional customer return order reference

Adds `customer_returns.header.salesOrderReference` as optional plain text. No Sales Order relationship, index, migration or backfill is needed.

## 25/11/2026 — Bỏ năm trường sao chép trên chứng từ

Theo quyết định người dùng ngày 25/11/2026, gỡ `tenLoaiPhieu`, `maDonVi`, `kyDanhSo`, `soThuTu`, `trangThaiTiengViet` khỏi `addDocumentIndexesAndRules` (mọi chứng từ và chứng từ nhúng dùng hàm này) và khỏi `StocktakePlan`, cùng hai hook đồng bộ nhãn. Không đổi index, quan hệ hay mã phiếu.

- Dữ liệu cũ còn các trường này vẫn đọc và sửa được; dựng lại bằng `new Model(dữ liệu cũ)` (ví dụ `validateTarget` khi verify DB) sẽ báo `StrictModeError` cho tới khi dọn.
- Dọn: `node scripts/drop-vietnamese-document-fields.mjs` (xem trước), thêm `--apply` để ghi; chỉ localhost. Ảnh chụp trong `approval_histories` giữ nguyên.

## 25/11/2026 — Delivery schedule

Adds one delivery_schedules record per new sales order, with embedded deliveries, lines and allocations. Preserves existing SalesOrder source and evidence fields, and adds schedule references to delivery orders.

## 23/11/2026 — Mở lại PO đã đóng sau khi đảo phiếu nhập

Không đổi model. Lệnh mới `REOPEN_PURCHASE_ORDER` chỉ đổi `workflowStatus` và gỡ `header.closedAt` có sẵn; PO nhận hết phần còn lại khi có dòng chốt thiếu thì về `CLOSED`. Chi tiết ở `git_doc/change_logs.md`.

## 23/11/2026 — Collection quản trị hệ thống và `users.lastLoginAt`

Theo yêu cầu người dùng ngày 23/11/2026 (dashboard thật, chính sách bán hàng lưu DB, danh mục API trong DB, nhật ký lỗi cho admin, sửa "Lần đăng nhập cuối"):

- Thêm `app_settings` (`key` duy nhất, `value` Mixed, `version`, `updatedBy`), `api_endpoints` (`method`, `url`, `name`, `description`, `module`, `source` SYSTEM/MANUAL, `isPresent`, `isActive`, `discoveredAt`; duy nhất `{method,url}`) và `error_logs` (`fingerprint` duy nhất, `level`, `source`, `statusCode`, `method`, `path`, `message`, `errorName`, `stack`, `count`, `firstSeenAt`, `lastSeenAt`, `lastUserId`, `resolvedAt`, `resolvedBy`). Registry 58 → 61.
- `users` thêm `lastLoginAt` (tuỳ chọn), ghi khi đăng nhập thành công, không đổi `updatedAt`.
- `audit_logs` thêm index `{occurredAt:-1,_id:-1}` và `{actorId:1,occurredAt:-1}`.
- Không cần migration: collection mới bắt đầu rỗng; tài khoản cũ có `lastLoginAt` rỗng (hiển thị "Chưa ghi nhận") tới lần đăng nhập kế tiếp. Index mới được Mongoose tạo khi `autoIndex` bật hoặc qua quy trình triển khai index hiện có.
- Seed demo: ba collection mới là mảng rỗng; danh mục quyền thêm 7 quyền (xem [SYSTEM_ADMIN](../../git_doc/docs/08_api/SYSTEM_ADMIN.md)).
- Kiểm thử: `test/consolidation`, `database-seed`, `document-identities`, `reviewed-demo` cập nhật số collection/bản ghi và đạt.

## 22/11/2026 — Tinh gọn DB đợt 1

User decision (23 Nov 2026): the Warehouse Staff counter chooses why a counted line differs from the book; the Owner only approves or requests a recount. `stocktakes.header` adds `countReasons[]` (new embedded `stocktake-count-reason.schema.js`): `snapshotId` (StocktakeSnapshot), `countId` (StocktakeCount), `reasonCode` (`DISCREPANCY_REASONS`), optional `reasonNote` (≤ 500), `setBy`, `setAt`. Additive, default `[]`; no index, migration or backfill. Contract: [STOCKTAKE_LIFECYCLE](../../git_doc/docs/08_api/STOCKTAKE_LIFECYCLE.md#post-idcount-reason-23-november-2026); dictionary and `schema.json` updated by hand (the ERD was not regenerated, see `git_doc/change_logs.md`).

## 22 November 2026 — OTHER receipt drops replacement link and approval hash

User decision (22/11/2026): `goods_receipts` `OTHER` header removes `originalReceiptId`; the `OtherGoodsReceipt` discriminator removes `approvedStockHash`. `approvedVersion` and `approvalDecisionId` stay. No index or collection change, no migration or compatibility code; local data with the old fields is reseeded. See [GOODS_RECEIPTS](../../git_doc/docs/08_api/GOODS_RECEIPTS.md) and the [current dictionary](../../git_doc/docs/03_thiet_ke/DB_Current_2026-11-12_58/WMSD_Data_Dictionary.md).


## 22 November 2026 — Source locations on transfer request lines

User decision: select multiple bins and validate quantities per selected product and lot. `warehouse_transfer_requests.items[]` adds optional `lotLabelSnapshot` and optional `sourceLocations[]` with `sourceBalanceId`, `locationId`, `locationCode`, and positive Decimal128 `qtyBase`. The transaction checks the balance scope, available stock, and the total. No new collection, index, or backfill is required. See the [BF04 contract](../../git_doc/docs/08_api/transfers/BF04_API.md#source-locations-on-transfer-requests--22-november-2026).

## 22 November 2026 — `stocktake_plan_period_once` frees cancelled slips

Decision source: user "fix all" follow-up, 22 Nov 2026. The unique partial index `stocktake_plan_period_once` on `stocktakes` `{header.planId, header.planPeriodNo}` now has `partialFilterExpression: { "header.planId": { $exists: true }, workflowStatus: { $in: ["PLANNED","COUNTING","RECONCILING","PENDING_APPROVAL","APPROVED","IN_PROGRESS","COMPLETED","CLOSED","POSTED"] } }`, so a `CANCELLED` slip no longer blocks regenerating its plan period (`$ne` is not allowed in partial filters, hence the allow-list). No field was added or removed. Definition in code only; never built on a shared database. Contract: `git_doc/docs/08_api/STOCKTAKE_PLANS.md`.

## 22 November 2026 — Stocktake plan collection and reconciliation fields

Decision source: User decision 22 Nov 2026 following lecturer feedback (separate plan/slip, remove blind count, simplified reconciliation, drop closing reason). Contract: `git_doc/docs/08_api/STOCKTAKE_PLANS.md` and `STOCKTAKE_LIFECYCLE.md#redesign--22-november-2026-current-contract`.

- New collection `stocktake_plans` (`StocktakePlan`, `stocktake-plan.model.js`; embedded `stocktake-plan-header.schema.js` reusing `stocktake-header-scope.schema.js`). Document identity `KHKK-<warehouse>-YYMMDD-<n>` (`ST_SCHEDULE` in `document-number.js`); `workflowStatus` ACTIVE/PAUSED/ENDED; header holds warehouse, title, reason, scope (locationIds/areaCodes/batchIds/productIds), assignedCounterIds, frequency MONTHLY/QUARTERLY/YEARLY, startDate, endDate, nextPeriodNo, nextDueAt, reminderDays, lastGeneratedAt, lastStocktakeId, generatedCount and pause/resume/end metadata. Indexes `{workflowStatus, header.nextDueAt}`, `{header.warehouseId, workflowStatus}`. Registry: 58 → 59 collections; `docType()` accepts `stocktake_plans` for operation/audit subjects.
- `stocktakes.header` adds optional `planId` (document identity), `planPeriodNo`, `planPeriodDueAt`, `settledLines[]` (`stocktake-settled-line.schema.js`) and `recountLines[]` (`stocktake-recount-line.schema.js`). New unique partial index `stocktake_plan_period_once` on `{header.planId, header.planPeriodNo}`.
- Unchanged but now history-only: embedded `resolutionPlans` and `stocktake-resolution-plan*.schema.js`, `stocktake-resolution-details.schema.js` (its `DISCREPANCY_REASONS` is reused), `stock_adjustments.header.resolutionPlanId`.
- Compatibility: additive; no backfill, migration or index build was run on any shared database (definitions in code only). Seed fixture `src/seeds/rebuild/data.js` gets an empty `stocktake_plans` so the seed validator covers 59 models.
- Verification: `test/reviewed-model-files`, `consolidation`, `database-seed`, `reviewed-demo`, `document-identities` pass with the 59-model count; isolated local replica-set runs listed in `git_doc/change_logs.md` (22 Nov 2026).

## 20 November 2026 — Preserve customer-return claims and inspection packaging

`return_quantity_claims.events` uses the existing kind field for REACQUIRED. Model validation checks event prefixes against the original claim and released allowance; RECEIVED remains charged to the source. Services lock and recheck source allowance before reassessment increases, preserving existing events.

`customer_returns.inspections[].portions` adds optional `packagingState`, `measuredVolumeMm3` and `packagingSnapshot` for new DIRECT inspections. Whole measured portions keep the measurement at receipt; partial fragments can use the existing inventory volume bound. Sealed packaging is checked against the fixed verified lot, not against a client-provided replacement. Existing documents remain readable; no collection, relationship, index, migration or backfill changed.

## 19 November 2026 — Append-only correction of an empty-location count

`stocktake_counts` adds optional `correctsEmptyCountId` (ref to the superseded `StocktakeCount`) and `correctionReason` (String ≤ 2000). A correction records a new discovered `STOCK` count with evidence; the original `EMPTY_LOCATION` attempt remains unchanged. Optional fields are compatible with existing documents; no collection or index change, migration, or backfill.

18/11/2026: thêm `reasonCode` (tùy chọn, `DAMAGED`/`LOST`/`MISPLACED`/`FOUND`/`RECORD_ERROR`/`OTHER`) và `reasonNote` (≤ 500) vào `stocktakes.resolutionPlans[].items[].details`; phương án mới luôn gửi lý do, phương án cũ không cần sửa dữ liệu.

19/11/2026. Gỡ `approvedEnteredQty` khỏi `replenishment_requests.items[]` và `approval_history.itemDecisions[]`. Lượng duyệt được ghi theo đơn vị gốc ở `approvedQtyBase`. Các bản ghi cũ vẫn đọc được qua lượng gốc. Áp dụng quy tắc chuẩn hóa diện tích ở lớp nghiệp vụ.

18/11/2026: `product_batches` thêm lại `tone` và `calibre` (String, tùy chọn, tối đa 20 ký tự, trim). Đảo quyết định 06/11/2026 (v6) theo yêu cầu mới của người dùng; khóa duy nhất vẫn là `productId + manufacturerLot`, không đổi index. `field-cleanup.js` không còn gỡ hai trường này. Lô cũ không có giá trị, không backfill. Thêm `verificationReference`, `notes` (String ≤ 500, tùy chọn), `verifiedAt` (Date), `verifiedBy` (ref User), đặt `verifiedAt/By` khi lô chuyển sang VERIFIED.

## 18 November 2026 — Existing warehouse positions on 3D design slots

`warehouses.layout3d` and `layout3dApplied` accept optional `zones[].slots[].locationId` (ObjectId string). The layout API validates each reference against warehouse_locations from the same warehouse. The existing Mixed fields need no Mongoose schema change, new index, migration or backfill; operational locations and transactions are unaffected. See [Kho 3D stage 2](../git_doc/docs/10_Kho3D/STAGE2_ZONES.md).

## 18 November 2026 — BF03 mixed sealed cartons and loose pieces

User requested optional cartons plus loose entry. WAREHOUSE_TASK embedded details adds optional `packagingState` enum SEALED/LOOSE with no default. BF03 stores separate items for each category, preserves independent partial progress and matches category when editing. Explicit LOOSE may split known-volume stock using existing conservative bounds; SEALED cannot open. Old absent values retain existing behavior. No collection/index/ref/relationship changes, ERD relationship changes, migration or backfill; deploy paired FE/BE. Updated model map, dictionary, API, project guide and contexts. Focused validation and isolated local transaction checks passed, including 10 cartons × 4 + 1 loose, source remainder 21, retry and conservation. No application database write or remote rollout.
18/11/2026: thêm `approvedEnteredQty` (tùy chọn, Decimal128 ≥ 0) vào dòng `replenishment_requests` và `approval_history.itemDecisions`; `approvedQtyBase` được BE tính từ trường này.

## Customer details on documents — 17 November 2026

User decision: customers are not managed as catalogue records. New sales orders require `customerName` (1–160 characters) and allow `customerPhone` (up to 30 characters); the delivery address remains on the order. Creating an order does not query or create a Customer. Sales options return an empty compatibility `customers` array.

Customer-return creation sends warehouse and source lines only, without `customerId` or a customer selector. The server resolves name/phone from the source sales order or verified historical delivery and saves a snapshot on the return. Each new request is limited to one source document, while allowing multiple lines and split parts from that document. Warehouse access, source ownership/permissions, confirmed received quantity, claims, evidence, versions and idempotency remain enforced. Direct goods issues retain the sales-order link and no longer require a customer catalogue ID.

Historical verification requires customer name text and optional phone from the external document; verification/evidence remains mandatory. New historical sources with customer snapshots use the current inspection/acceptance/receipt flow without custody. Previously stored sources and custody ledgers retain their legacy behavior. Optional legacy customerId fields and the Customer collection remain readable; no records or collections are deleted or backfilled. Deploy FE and BE together; old clients sending customerId to new creation endpoints must update.

Validation: focused sales/return contract tests and the local direct-sales transaction test passed using an isolated database on the local rs0 replica set (port 27017). The transaction fixture creates a new sale and return with no Customer record, and separately verifies legacy custody compatibility. No Atlas write or migration was performed.

## 17 November 2026 — direct sales and no-custody customer returns

User explicitly restored Sales Order and requested removal of picking/delivery/custody complexity. Added direct order-backed issue creation/posting, Sales-only evidenced customer receipt and inline undelivered goods receipt. New CR inspections have no inventory effect; accepted receipt posts STORE stock; rejected handback is an embedded event. Preserved legacy flows and history through optional mode markers. Added embedded customer receipt/handback schemas, issue stock/order/customer references and FAILED_DELIVERY receipt direct issue reference. No collection, backfill, stored identity change, commit/push or remote write. Updated current API, model map, dictionary, relationship view, contexts and local setup. Tests: isolated direct/legacy integration and standard backend suites; focused frontend tests and production build. Broader frontend verification limitations are tracked in setup/hand-off rather than claimed as passing.

17/11/2026: Kho 3D mở rộng hợp đồng Mixed warehouses.layout3d / layout3dApplied bằng pallets[].layers[] (height/items nhãn mã sản phẩm/lô/số thùng) và measuredCargoHeight? (m, không gồm đế). Không thêm schema collection/index/ref hay migration. actualHeight cũ giữ tổng cao; cảnh báo vượt cao không chặn áp dụng. Hợp đồng và sơ đồ trường: git_doc/docs/10_Kho3D/STAGE3_PALLET_LAYERS.md. Kiểm schema 6 test đạt, chưa rollout/transaction DB.

## 17/11/2026 — Outbound carton opening

User permits fractional cartons and carton opening for issues. Embedded packaging portions add optional Decimal128 volumeUpperBoundMm3 (mm³), absent by default, for OPEN/LOOSE fragments. Capacity uses actual measurement first, then the conservative bound; splitting retains safe bounds without inventing measured volume. Quantities, whole cartons and residual identity remain exact. No collection/index change, backfill or remote DB write. Default relocation/receiving splitting is unchanged. Unit and isolated issue transaction tests cover opening, loose-first reuse, unknown-volume rejection and capacity overflow. Current contract: ../../git_doc/docs/08_api/GOODS_ISSUES.md.

## 16/11/2026 — Goods Issue manual references and Sales approval

User explicitly replaces the mandatory internal sale-order prerequisite with manual MISA eShop order references, product quantities and notes. SalesGoodsIssue now accepts GI_OTHER alongside GI_SALE; header.issueKind adds OTHER (SALE remains default), optional referenceNo max160 and reasonText max500. Optional approvedBy(User)/approvedAt record the same-document PENDING_APPROVAL → DRAFT transition. SalesGoodsIssueDetails.outboundDeliveryLineId is optional for manual planned rows, still checked at legacy command boundaries. No new collection/index, required field on old documents, backfill or stored ID rewrite. New GI_OTHER numbering uses PXK and the existing transactional allocator. Updated MODEL_MAP, current Data Dictionary and Goods Issue contract with its relationship diagram and compatibility notes. Isolated integration tests exercise source-free creation/approval/picking/posting and legacy compatibility; no remote write.

## 16/11/2026 - Hàng lẻ và thể tích chiếm chỗ

`inspection-details.schema.js` và `return-inspection-portions.schema.js` nhận thêm `LOOSE` từ `PACKAGING_CONDITIONS`. `inventory_balances.packagingPortions[].measuredVolumeMm3` lưu giá trị thực đo hoặc giá trị ước tính lúc ghi tồn. Dữ liệu cũ vẫn hợp lệ và không cần migration. Xem [hợp đồng ước tính](../../git_doc/docs/08_api/NATIVE_MODEL_RUNTIME.md#mua-và-nhập).

## 16/11/2026 — Lý do quyết định từng dòng 2.000 ký tự

`approval-history-item-decisions.schema.js`: `reason` tăng từ 1.000 lên 2.000 ký tự để khớp API duyệt RR và quyết định giữ hộ (trước đây lý do 1.001–2.000 ký tự làm lỗi khi lưu; giữ hộ phải cắt còn 1.000). Không đổi field, index; dữ liệu cũ hợp lệ, không cần migration. `capacity.js`: portion `SEALED` luôn tính tối thiểu thể tích thùng ngoài × số thùng.

## 16/11/2026 — PO hủy được và giải phóng RR; index danh sách RR

`purchase_orders.replenishmentRequestId` chuyển từ bắt buộc sang tùy chọn. Hủy PO (`DRAFT`, hoặc `OPEN` chưa có chứng từ nhận) gỡ trường này để RR lập PO mới; unique index một phần trên trường giữ nguyên nên vẫn chỉ một PO còn hiệu lực cho mỗi RR. `sources[]` và `items[].requestItemId` giữ liên kết lịch sử. Dữ liệu cũ hợp lệ, không cần migration. `replenishment_requests` thêm index `{documentKind:1, "header.warehouseId":1, createdAt:-1, _id:-1}` cho danh sách; `createIndexes` khi triển khai sẽ tạo index này.

## 16 November 2026 — Opening-stock authorization correction

The latest explicit user decision makes opening stock Owner-only with Owner self-confirmation, once per warehouse, superseding the preparer/verifier split in the earlier entry below. No schema/index changes in this correction. Existing opening records retain their history; posted warehouses cannot be initialized again. See [current contract](../../git_doc/docs/08_api/EXCEL_AND_OPENING_STOCK.md).

## 16 November 2026 — Opening-stock import and concurrent warehouse guard

User requested Excel list exports and Owner-accessible opening-stock file import. Added optional opening item packagingState and positive measuredVolumeMm3; new service requires exact packaging and independently verifies before posting. Added a unique partial POSTED file-import index on opening_stocks.header.warehouseId and warehouses.stockOperationVersion (integer default zero), incremented transactionally by shared stock/location guards without changing catalogue updatedAt. The local setup replaces the earlier broad warehouse index while preserving historical opening documents. No collections/relationships changed. Existing legacy records remain readable. Setup is additive and local-only; no live data was migrated. See [contract](../../git_doc/docs/08_api/EXCEL_AND_OPENING_STOCK.md), [setup](../../git_doc/docs/09_phat_trien/EXCEL_OPENING_SETUP.md) and [dictionary](../../git_doc/docs/03_thiet_ke/DB_Current_2026-11-12_58/WMSD_Data_Dictionary.md). Isolated opening transaction and reviewed-demo model tests pass; full verification is recorded in the documentation log.


## 14/11/2026 — Ràng buộc qtyBase của dòng chứng từ

`document-item.schema.js` chấp nhận `qtyBase` bằng `enteredQty × baseUnitsPerUnit` hoặc bằng `ceil(round(tích, 6))` (số nguyên) để lưu được dòng theo đơn vị diện tích. Không đổi field, index hay dữ liệu cũ. Xem [CONVERSIONS](../../git_doc/docs/08_api/CONVERSIONS.md).

## 14/11/2026 — uoms.areaMm2

`uoms` thêm `areaMm2` (Decimal128 dương, tùy chọn, mặc định null, bất biến): mm² của một đơn vị, M2 = 1000000. Dữ liệu cũ hợp lệ (null); `backfillConversions --apply` gán 1000000 cho UOM M2/M². Không thêm collection hay index. Quy tắc tự sinh quy đổi và làm tròn tới viên: [CONVERSIONS](../../git_doc/docs/08_api/CONVERSIONS.md).

## 13/11/2026 — Stocktake reconciliation metadata

13/11/2026: `stocktake-header.schema.js` (header của `stocktakes`) thêm `selectedCounts[]` (`snapshotId`, `countId`), `lastReconciledBy`, `lastReconciledAt` để ghi kết quả đối chiếu BF-05; chốt UC-93 yêu cầu đã đối chiếu và `selectedCounts` khớp. Trường nhúng tùy chọn, không đổi collection/index, không cần migration; đợt cũ chưa đối chiếu phải đối chiếu lại trước khi chốt. Snapshot `origin: DISCOVERED` (đã có trong model) nay được tạo bởi lệnh đếm hàng phát hiện ngoài sổ. Chi tiết [vòng đời kiểm kê](../../git_doc/docs/08_api/STOCKTAKE_LIFECYCLE.md).

## 12/11/2026 — Mã chứng từ nối bằng dấu gạch ngang

`DocumentIdentity` nhận mã mới nối bằng `-` liền, mã đã lưu có dấu cách quanh dấu nối và ObjectId lịch sử. Mỗi chứng từ đã lưu giữ nguyên giá trị định danh. [Hợp đồng định danh](../../git_doc/docs/08_api/DOCUMENT_IDENTITIES.md).

## 12/11/2026 — Bãi tiếp nhận trên dòng kiểm hàng

`inspection-details.schema.js` nhận `receivingLocationId` tùy chọn. Khi lưu nháp hoặc chốt kiểm nhận mua, backend kiểm vị trí `RECEIVING` cùng kho và chỉ lưu cho dòng nhận mua. Dữ liệu cũ vẫn hợp lệ. Không có collection, index hoặc migration mới.

13/11/2026: `stocktake-header.schema.js` (header của `stocktakes`) thêm `selectedCounts[]` (`snapshotId`, `countId`), `lastReconciledBy`, `lastReconciledAt` để ghi kết quả đối chiếu BF-05; chốt UC-93 yêu cầu đã đối chiếu và `selectedCounts` khớp. Trường nhúng tùy chọn, không đổi collection/index, không cần migration; đợt cũ chưa đối chiếu phải đối chiếu lại trước khi chốt. Snapshot `origin: DISCOVERED` (đã có trong model) nay được tạo bởi lệnh đếm hàng phát hiện ngoài sổ. Chi tiết [vòng đời kiểm kê](../../git_doc/docs/08_api/STOCKTAKE_LIFECYCLE.md).

12/11/2026: Kho 3D chặng 2 thêm danh mục chức năng theo kho, vùng chữ nhật xoay, ô local có tính kích thước theo lưới pallet; vẽ/kéo khu vực và kéo ô trong 2D, phản ánh màu/vạch trên 3D. Schema layout3d mở rộng; warehouses thêm layout3dApplied/layout3dAppliedAt. API lưu nháp giữ snapshot áp dụng, apply:true kiểm containment và ghi snapshot/audit nguyên tử với optimistic updatedAt; đổi functions cần access_control:update. Chặn chồng vùng/ô, kiểm vùng trong kho lõm theo cả cạnh; vùng ngoài do sửa đường bao lưu nháp được nhưng chặn apply. Catalogue kho loại field layout nặng khỏi response danh sách. Cập nhật MODEL_MAP, Data Dictionary, sơ đồ nhúng STAGE2_ZONES, PROJECT_GUIDE, context FE/BE và model log. Không migration/seed/ghi DB chung, không đổi tồn hoặc enum vị trí nghiệp vụ. FE 13 test Kho 3D và 6 test trang kho đạt; BE 8 test hình học/schema đạt; build (kèm typecheck), lint module và docs:check đạt. Chưa kiểm WebGL trực tiếp hoặc tích hợp ghi DB.

12/11/2026: Kho 3D chặng 1 thêm warehouses.layout3d tùy chọn cho mặt bằng/tường/cửa; lưu qua PUT warehouse-catalogue/:id/layout với optimistic updatedAt, scope, transaction và audit. Không đổi collection/index hoặc tồn, không backfill/rollout DB. FE thêm Three.js, vẽ 2D theo kích thước và góc, dựng 3D có cửa, lưu/mở theo kho. Thực hiện gộp main BE với backup stash theo lựa chọn người dùng; giữ cả hai phía changelog. Hợp đồng và sơ đồ field: git_doc/docs/10_Kho3D/IMPLEMENTATION.md. FE build/lint và 9 test, BE 3 test hình học đạt; chưa kiểm DB transaction hoặc browser GPU. Các phần khu vực/ô/pallet còn tiếp theo.

# 12/11/2026 — User.lockReason

Thêm `users.lockReason` tùy chọn, tối đa 2000 ký tự, lưu lý do khoá hiện tại; dữ liệu cũ không cần backfill. API khoá ghi lý do và mở khoá xoá lý do. Không đổi collection hoặc index. Chi tiết tại [hợp đồng trạng thái tài khoản](../../git_doc/docs/08_api/USER_ACCESS_STATUS.md).


12/11/2026: bỏ document_sequences và đổi định danh chứng từ mới: mọi model có documentNo dùng _id DocumentIdentity = mã phiếu [Loại Phiếu] - [Mã kho/Bộ phận] - [YYMMDD] - [Số thứ tự]. Các ref documentId/sourceId/subjectId và hậu tố liên kết chứng từ chấp nhận mã mới hoặc ObjectId lịch sử; warehouse/product/lot/location và embedded item vẫn ObjectId. Registry còn 58 collection. Chứng từ cũ không migration/đổi _id; kiểm thử concurrency và rollback chạy DB loopback riêng. Xem git_doc/docs/08_api/DOCUMENT_IDENTITIES.md.

## 11/11/2026 — Chi tiết dòng RR theo cảnh báo

Theo quyết định người dùng, `replenishment-details.schema.js` yêu cầu `evaluatedAt` và loại nguồn khớp khi có `source`. Dòng xác nhận nhu cầu phải có giải trình. Các trường `canonicalSourceKey`, `evaluationKey`, lượng đề xuất và snapshot coverage đời cũ còn để đọc dữ liệu lịch sử. Nhánh validation cho dữ liệu không có `source` giữ quy tắc cũ. Lần đánh giá mới ghi nguồn, giải trình và các snapshot tồn, RR mở, PO còn phải nhận, ngưỡng và mục tiêu. Không đổi collection, index hoặc chạy migration. Xem [nhật ký kiểm chứng](../../git_doc/change_logs.md).

## 11/11/2026 — Bỏ lịch giao từng dòng PO

Theo quyết định người dùng, `purchase-order.model.js` bỏ `items[].deliverySchedule` và xóa `purchase-order-delivery-schedule.schema.js`. Seed PO dùng ngày dự kiến chung `header.expectedOn` cho phần chưa nhận. Không thêm collection hay index. BSON chưa ghi lại có thể còn dữ liệu lịch cũ. DTO lọc trường cũ, còn `saveVersion` loại trường khi thay mảng `items`. Không cần migration. Đã kiểm tương thích bản ghi cũ qua HTTP và kiểm PO mẫu từ bộ dựng seed. [Nhật ký thay đổi](../../git_doc/change_logs.md).

## 11/11/2026 — Đảo phiếu nhập giữ PO đã đóng

Không đổi model. Logic đảo phiếu giữ `CLOSED` cho PO đã đóng; DTO PO thêm trường dẫn xuất `hasOpenReceivingWork`. Chi tiết ở `git_doc/change_logs.md`.

## 11/11/2026 — Bỏ dữ liệu xác nhận NCC khỏi PO

`purchase-order.model.js` và `purchase-order-header.schema.js` bỏ `supplierConfirmedQtyBase`, `supplierConfirmedBy`, `supplierConfirmedAt` và `header.supplierConfirmation` theo quyết định user, 2026-11-11. Khi đọc và lưu phiên bản mới, schema PO lọc riêng các trường cũ. Bộ dựng seed loại các trường này và vẫn tạo `deliverySchedule` cho PO mẫu.

PO cũ có thể còn các trường này trên MongoDB cho đến lần ghi tiếp theo. Để có dữ liệu demo mới, seed vào DB demo trống. Lượt này không có migration. API nháp chỉ nhận ngày dự kiến chung, chưa ghi lịch giao từng dòng. Đã kiểm thử PO cũ qua HTTP, đánh giá RR theo lịch giao và xác minh PO mẫu trên MongoDB local. Xem [nhật ký thay đổi](../../git_doc/change_logs.md).

11/11/2026: theo yêu cầu người dùng thêm document_sequences và metadata tiếng Việt tùy chọn của phiếu HieuDT; documentNo tăng max cuối+1 theo loại/đơn vị/tháng, transaction an toàn; giới hạn mã 160 ký tự. Registry 59 collection, gồm 58 nghiệp vụ và 1 bộ đếm kỹ thuật. Phiếu cũ giữ mã và ID. Xem hợp đồng HIEUDT_ITERATIONS_NATIVE.


## 10/11/2026 — Lý do từng dòng yêu cầu bổ sung

`reasonNote` là tùy chọn trong chi tiết dòng và snapshot gửi duyệt. Các lý do đã lưu được giữ nguyên khi cập nhật cùng ID dòng và bỏ trường này. Không cần migration. Kiểm tra lưu nháp, cập nhật và tạo snapshot qua HTTP trên MongoDB local.

## 09/11/2026 — Conversion theo sản phẩm và lô

Thêm `conversions` với hệ số Decimal128, phạm vi sản phẩm hoặc lô, phiên bản và ngày hiệu lực. Thêm `uoms.isCarton` để đồng bộ hệ số từ quy cách lô. Registry có 58 collection. Dòng chứng từ giữ snapshot, kiểm nhận ghi hệ số lô thực. Xem [hợp đồng](../../git_doc/docs/08_api/CONVERSIONS.md) và [backfill](../../git_doc/docs/09_phat_trien/CONVERSION_BACKFILL.md).

## 09/11/2026 — URL ảnh theo thứ tự trên Product

Thêm `products.imageUrls` kiểu mảng String, mặc định `[]`, để lưu tối đa 5 URL ảnh theo thứ tự; không thêm collection/index hoặc migration. API Product kiểm cú pháp HTTPS, giới hạn 2.048 ký tự mỗi URL và loại URL trùng sau trim. Client cũ tạo sản phẩm không gửi trường vẫn nhận mảng rỗng; bản ghi cũ thiếu trường được DTO chuẩn hóa thành `[]`. Hợp đồng sửa chỉ đổi ảnh khi request gửi `imageUrls`, giữ nguyên khi bỏ trường và ghi audit khi có thay đổi. Cập nhật Model Map, Data Dictionary hiện hành, ERD và API contract. Kiểm tra 18 test Product và một test tích hợp API Product qua MongoDB local được ghi trong `git_doc/change_logs.md`.

## 2026-11-07 — Native return workflow contracts

Supplier-return details add PROPOSED/VERIFIED phase, sourceBalanceId and optional defectHoldId; actual agreement facts remain required for VERIFIED records. Defect report headers retain sourceKind; disposition details retain targetQuality. ExternalReference adds optional customer/warehouse/evidence/status/note; embedded items add historical lot/conversion/prior returns. CustodyRelease embeds the existing supplier acknowledgement schema for actual supplier-owned handbacks. These additions introduced no collections or nested schema files. The return workflow branch had 59 collections and 96 nested schema files. No bulk data rewrite or Atlas index creation. Current dictionary/schema and SQL-style diagram regenerated from the registry; runtime and compatibility rules are in ../../git_doc/docs/08_api/RETURN_WORKFLOWS_NATIVE.md. Verification is recorded in the PR evidence.

# 06/11/2026 — Iteration 1 native theo kế hoạch được duyệt

Thêm Uom, metadata sản phẩm/NCC, xử lý giữ hộ trọn vòng đời và Warehouse tự đảo nhập. Registry 60 collections; giữ items/source/snapshot native. Quyết định mới trong git_doc/docs/08_api/ITERATION1_NATIVE_2026-11-06.md. Có migration dry-run chỉ test DB local; không chạy Atlas, không commit/push. Kết quả kiểm thử ghi trong tài liệu bàn giao cùng đợt.

## 2026-11-07 — BF03/BF04 API consistency

Added partial unique indexes on ITR sourceDocumentId and TO requirementId to
enforce the existing one-source/one-requirement/one-task flow. No fields or
collections changed. Existing databases need a duplicate audit before index
deployment; only isolated local test databases were indexed in this task.
Stock movement retains original embedded packaging timestamps and IDs when
removing a preceding portion. Native integration: 5/5 passed.

## 2026-11-06 — Flat native runtime

Removed the three model directories with user approval. Registered 59 collections and 96 nested schemas from the root model directory; runtime services use this single registry. Renamed the former reviewed registry entry file and reference configurator to neutral runtime names. Added native transaction integration coverage. Seed v9 has 642 records. See ../../git_doc/docs/08_api/NATIVE_MODEL_RUNTIME.md for verification limits.

## 06/11/2026 — Giải quyết merge main và giữ ranh giới model

Merge baf5fb4 vào HieuDT; giữ API PO/nhận mua, auth, field sản phẩm/lô/NCC của main trong registry legacy (44 collection), giữ bộ schema/category v8 (59 collection). Union scripts/dependencies, sửa import API/test/tool và bổ sung export ReplenishmentSubmission. Fixture reviewed/migration tách khỏi seed PO_INSPECTION runtime bằng EJSON tổng hợp từ 5f4a296; schema lịch sử dùng connection riêng. Không đổi schema/ERD 59 collection, không ghi DB và không port API trong lượt này. Cập nhật MODEL_MAP, PROJECT_GUIDE, context, README và hướng dẫn MERGE_MAIN_2026-11-06. Kiểm chứng cuối ghi trong hướng dẫn merge.

## 2026-11-03 — Quantity-only purchase receiving v3

- Purchase inspection requires clientLineKey/planned Receiving location; removes disposition/holding/custody fields. GR lines reference PO/inspection only and receive GOOD from outside STORE. Unique draft row keys; replacement inspection links preserve the physical trip.
- Add PurchaseEvent append-only authority/correction history, PurchaseSourceClaim (zero for draft; guarded RR allowance on OPEN), ReceiptPlacement (receipt provenance/claims/actual/reversal) and PurchaseEvidenceUpload (actor/parent/private upload lifecycle). 44 collections; 36 document kinds and 22 line kinds unchanged.
- Add RR purchasingVersion guard without invalidating approval snapshots, PO creation key, schedule/replacement refs, purchase task source refs, line label snapshots, optional Evidence.lineId and command receipt references.
- Shared quality/custody/INSPECTION schemas remain for CR/FD/transfer. This decision supersedes the purchase supplier-custody notes below.

# Model changelog

## 06/11/2026 — Category 1–n Product và bỏ builder không dùng (v8)

Người dùng yêu cầu bảng category, tham khảo Gạch Tốt và duyệt 5 nhóm, mỗi product 1 category. Thêm category.model.js (code unique/immutable, name, description, isActive, timestamps), products.categoryId bắt buộc ref Category và index, registry reviewed 59 collection. Profile migration lịch sử giữ hợp đồng cũ. Seed v8 gắn 18 product theo hãng/SKU: lát nền 9, ốp tường 3, trang trí 2, sân vườn 2, giả gỗ 2. Không đổi nghiệp vụ tồn, giá, lô hay quyền API; chưa làm API category.

Rà 315 file JS/MJS trong src/scripts/test: 96 schema embedded có nơi gọi; ít nhất 12 file module API dùng legacy; registry/ref/capacity/seed/migration dùng rebuild. Chỉ bỏ reviewed-events.js, reviewed-support.js, reviewed-workflows.js vì không có importer ngoài chính nhóm ba file này. Giữ các thư mục đang dùng. Báo cáo git_doc/outputs/model_folder_usage_2026-11-06.json.

Khi kiểm tra, local v7 không còn và Atlas wmsd_database đang trống; công cụ nâng v7 dừng trước ghi. Không có nguồn để bảo toàn ID v7, nên tạo mới mẫu local wmsd_demo_tile_shop_v8, rồi deploy vào Atlas rỗng: 59 collection/638 bản ghi. Đọc lại Atlas khớp hash local và toàn bộ index, schema/ref/tồn/hạn mức/sức chứa/hóa đơn. Báo cáo categories_v8_local_seed_2026-11-06.json, categories_v8_atlas_deployed_2026-11-06.json, categories_v8_atlas_verified_2026-11-06.json. Không đổi kết nối ứng dụng, không lưu URI có mật khẩu vào Git.

Bổ sung công cụ nâng category cho máy vẫn có đúng v7: chỉ thêm category/categoryId, không ghi đè dữ liệu khác; bảo vệ bằng so sánh snapshot và transaction Atlas. Nhánh nâng v7 chưa chạy thành công trên môi trường này do nguồn trống; guard và tính bảo toàn dữ liệu có test. 57/57 test DB/model/category/deploy đạt. Cập nhật MODEL_MAP, Data Dictionary 59_v8, SQL-style diagram (11 tab/493 quan hệ), context, PROJECT_GUIDE, hướng dẫn local/seed/category/Atlas, README và ba file luật giống nhau. Đã xuất và xem ảnh tab Warehouse & catalogue; tăng chiều cao theo dòng quấn và khoảng hàng để tránh cắt trường. Các báo cáo v7 giữ nguyên là lịch sử. API legacy chưa port; D07/D08 vẫn chờ; không commit/push Git.

## 06/11/2026 — Tách model từng file, seed chỉ gạch và đưa DB lên Atlas

Theo yêu cầu trực tiếp: mỗi schema hiện hành một file .model.js. 58 collection có file riêng ngay src/models; 96 schema nhúng có file riêng trong embedded, không tăng collection. reviewed-registry nạp factory mới; model cũ chuyển vào legacy cho API chưa port, rebuild giữ registry/helper/profile migration lịch sử. Không đổi trường, ref, default, index hay dữ liệu BSON sau serialize khi tách. Đã đối chiếu metadata trước/sau và hash serialize trên cùng fixture; xem git_doc/outputs/model_files_split_2026-11-06.json.

Người dùng chọn bỏ thiết bị vệ sinh. Giữ nguyên local v6, sao dữ liệu thực đang có sang v7, loại các lô/tồn/ô/điểm tồn/phiếu đầu kỳ/giao dịch/NCC liên quan, kiểm không còn tham chiếu bị bỏ; giữ ID và dữ liệu khác. Seed v7 chỉ gạch: 58 collection, 633 bản ghi, 18 sản phẩm, 39 lô. Atlas wmsd_database trước khi ghi rỗng; đã triển khai từ v7, đọc lại đối chiếu hash toàn bộ dữ liệu cùng index và kiểm nghiệp vụ; xác minh độc lập đạt. Bí mật chỉ nhận qua biến môi trường, không đưa vào Git/tài liệu. Công cụ không ghi đè đích đã có dữ liệu khác.

Cập nhật MODEL_MAP trỏ đúng 58 file, Data Dictionary v7 có sourceFile, hướng dẫn Atlas/local/seed/registry, context, PROJECT_GUIDE, ba file luật giống nhau và README. 52/52 test DB/model/deploy đạt. Full suite ở mốc trước seed v7: 114 đạt, 10 lỗi legacy (9 import thiếu src/shared/utils/domain.js, 1 fixture thiếu INTERNAL_TRANSFER_REQUIREMENT), 13 bỏ qua. Chưa port API/service, chưa đổi kết nối ứng dụng; D07/D08 vẫn chờ. Tiếp tục HieuDT không merge main theo lựa chọn đã có; không commit/push Git trong lượt này.

## 06/11/2026 — Kích thước sản phẩm, màu và thùng theo lô (v6)

Theo quyết định trực tiếp: products bỏ nominalSize, thêm dài/rộng/cao (mm) và màu bắt buộc; mỗi màu một ID, khóa hãng/SKU/màu. product_batches bỏ calibre/tone, khóa productId/manufacturerLot, số viên/thùng cố định và kích thước ngoài thực tế. Snapshot quy cách giữ trên dòng, số thùng trên lần nhập; kiểm quy cách khớp lô, cạnh thùng vừa ô và dung tích. Không suy kích thước ngoài từ thể tích viên. Helper chỉ ước tính lượng xếp được khi chưa có tọa độ/3D. Cập nhật schema, seed v6, validator, tests, dictionary, diagram, MODEL_MAP và hướng dẫn. 48 test DB/model đạt; kết quả local tại git_doc/outputs/product_carton_v6_local_2026-11-06.json. Vẫn 58 collection/654 bản ghi; DB trước giữ nguyên. API legacy chưa port, không ghi DB nhóm, không commit/push.

## 06/11/2026 — Rà trường 58 bảng, seed v5

Bỏ 44 đường dẫn trường: revision trùng version ở đầu phiếu; version trên bốn danh mục và các phần nhúng theo cha; FK lặp lại trong ngưỡng, dòng nguồn và phần đóng gói tồn. Giữ phiên bản kho/tồn/quyền, mốc phê duyệt và snapshot nguồn. Converter dừng nếu revision/version khác nhau. Cập nhật schema, seed, validator sức chứa, dictionary, diagram và báo cáo từng bảng. 43 test DB/model đạt; xác minh DB mẫu v5 tại localhost. Không port API legacy, không merge main theo lựa chọn đang có của người dùng.

## 06/11/2026 — Gộp tiếp 5 bảng, 63 → 58

Theo yêu cầu người dùng: movements vào stock_transactions; holds và resolutionPlans vào defect_reports; resolutionPlans vào stocktakes; deliveryConfirmations vào sales_orders. Giữ ID/lịch sử, kiểm hồ sơ cha và trùng dòng, index truy vấn, preflight BSON. Seed v4 riêng ở localhost, API legacy chưa port. Kiểm 41 test và docs:check; kết quả local ở git_doc/outputs. Người dùng chọn tiếp tục HieuDT, chưa merge 5 commit mới của main do file trùng đang sửa; không commit/push.


## 06/11/2026 — Gộp 10 collection theo duyệt của người dùng

Reviewed registry giảm 73 → 63. Giữ ID và lịch sử trong bảng cha; packagingPortions thay chồng, ô dùng chiều cao kho. Cập nhật seed v3, bộ chuyển/kiểm dữ liệu, schema refs tới phần nhúng, sơ đồ và từ điển hiện hành. Migration profile lịch sử/API legacy tách riêng. Không ghi DB nhóm. Kiểm test:db-rebuild, seed preview/local và docs:check; báo cáo ở git_doc/outputs.


## 2026-11-05 — removed delivery-team catalogue

- Removed the reviewed `delivery_teams` collection and `DeliveryTeam` model. Handover records now keep an optional `vehiclePlate` directly on each handover; removed `carrierId` and `teamNameAtHandover` from the reviewed schema.
- Updated migration behavior: legacy carrier references cannot be converted into a plate, so they are not represented as a new catalogue record; missing historical plates are flagged for source review.
- Updated the local demo design to 73 collections / 849 records and bumped its seed version to v2. Existing v1 MongoDB demo data is preserved; load v2 into a new demo database.

## 2026-11-05 — promoted reviewed registry and local Compass database

- Promoted the approved 74-collection registry through `src/models/index.js` as `registerReviewedModels(connection)`. Legacy API modules now import explicitly from `src/models/legacy/index.js`, keeping the two schema profiles from sharing a connection.
- Removed the `_db_rebuild` marker and marker-based startup guard. Seed and verification now inspect only the registered business collections.
- Changed the local target to `mongodb://localhost:27017/wmsd_demo_tile_shop`. The synthetic tile-shop dataset was verified there with 74 collections and 851 records. Standalone MongoDB can seed/read the demo; transactional API commands still require a replica set or Atlas.

## 2026-11-05 — shared reviewed-model documentation and shop seed

- Centralized the approved design, field dictionary, diagrams and migration/local guidance under git_doc. MODEL_MAP covers all 74 collections and PROJECT_GUIDE explains the legacy/reviewed registry boundary.
- Root AGENTS.md, CLAUDE.md and GEMINI.md now require corresponding documentation updates in the same task as model or project changes. The module READMEs point to the canonical documents.
- The reviewed schemas are exercised by the new local tile-shop seed, including carton/lot identity, packaging snapshots, opening-stock ledger and physical stack reconciliation. Detailed changes and verification are in git_doc/change_logs.md.

## 2026-11-03 — reviewed schemas and synthetic demo

- Replaced the reused support schemas in the reviewed registry: reservations/expected supply, decisions/evidence, return inspections/claims, delivery reopening/commitment changes/cancellations, holds, stocktake snapshots/counts/lock history, notifications/audits/events and operation/concurrency records.
- Added reviewed workflow header/item fields, including frozen sale prices, source references, warehouse tasks, inspection/ownership, stocktake resolution and posting information. Fixed extensions on embedded item discriminators. Migration and reviewed profiles require separate connections.
- Added isolated wmsd_demo_v2 seeding with approved synthetic values, BF03/BF04 examples, multiple dispatch/receipt records, a two-dispatch invoice, recount history, capacity examples and a custom role. Preserved old databases and the current application URI.
- Added cross-document/quantity/capacity/permission checks, idempotent apply, canonical BSON fingerprinting and 17 focused tests (27 including prior migration tests). Legacy API migration remains pending; current API cannot use the demo schema yet.

## 2026-11-02 — isolated DB rebuild

- Added the public registerRebuildModels factory with 74 target schemas, explicit collection names and readable model names. Reuses existing typed workflow details while introducing embedded items, explicit source references, handovers, inline unit conversion, split party catalogues, typed stock ownership, warehouse dimensions, stacks and accepted-quantity invoices.
- Added native-driver snapshot migration, backup, source/reference/quantity reconciliation and post-write verification. Applied to sep490_rebuild_20261102 and retained sep490 as the application database.
- The rebuilt database remains REVIEW_REQUIRED. Missing source values and incomplete runtime/field mappings are listed in src/models/rebuild/README.md. D07/D08 retain existing schemas pending their business decision.
- Added migration regressions and a pre-connection guard against starting the legacy API or seeder on the rebuilt/backup database.

## 2026-11-03 — Remove the old purchase receiving chain

- Remove ARRIVAL discriminator/catalogue entry; 36 document kinds remain. Shared INSPECTION remains for customer returns and failed deliveries.
- GR_PURCHASE now requires purchaseOrderId, poInspectionId and supplierId. PO/supplier readers support only PO_INSPECTION purchase sources, without legacy chain traversal.
- Remove old purchase arrival/inspection fixtures from seed. The approved local sep490 reset uses the new chain only; prior data was backed up before recreation.

## 2026-11-03 — Receiving draft identity and planned destination

- PO_INSPECTION lines optionally preserve clientLineKey and plannedReceiptLocationId. Draft saves retain line IDs when the same key is supplied; confirmed facts remain immutable. Legacy clients without keys retain their existing behavior.

## 2026-11-02 — PO receiving and supplier custody

- Add PO_INSPECTION typed header and line; PURCHASE_RECEIPT lines preserve PO/inspection/custody source and destination.
- GR_PURCHASE adds optional PO/inspection/supplier and deliverer snapshots; commands enforce their presence/consistency for new purchase receipts. One GR per inspection is indexed uniquely.
- BusinessOperation result can preserve custody/GR/posting batch IDs for idempotent replay. Existing CR/FD INSPECTION representation is retained.
- Demo purchasing now records supplier custody before ownership transfer; reset CLI is restricted to explicitly selected local sep490 with a completed external EJSON backup.


Record future changes to model files here, including the date, affected models, and a concise description of the change. This log starts on 2026-10-28; it does not reconstruct earlier model history.

## 2026-10-30 — Iteration 1 master, lot, RR snapshot and audit history

- Product: version and optional tile metadata/dimensions; status index.
- ProductUomVersion: createdBy/verificationReference and current-version index.
- Party: version, supplier contact fields, cooperationStatus/statusReason and
  supplier status index.
- Lot: version/createdBy/notes/verification facts/identityLocked.
- Approval line: optional reason.
- BusinessOperation: optional result.workflowStatus/approvalId.
- AuditEvent: optional entityType/entityId/changes and entity history index.
- New append-only ReplenishmentSubmission collection
  (`replenishment_submissions`), unique per document/version.
- REPLENISHMENT line details: optional removedAt.
- Collection representation changes from 39 to 40.
- Migration: `npm run migrate:iteration-1` (dry-run default).

## 2026-10-29 — UC-35 / UC-36 relocation source and planning guard

- WAREHOUSE_TASK details add optional sourceBalanceId, sourceBalanceVersion and ownerPartyId. New UC-36 tasks always record them; existing tasks remain readable. No quantity or reservation is changed on creation.
- Location adds planningVersion (default 0) to serialize overlapping task planners. Existing rows acquire it on the first guarded write; no bulk migration or new collection/index is required. Future stocktake/task/posting writers must share this guard.
- API and verification contract: [location movements](../modules/location-movements/README.md).

## 2026-10-30 — BF04 internal requirements

Added INTERNAL_TRANSFER_REQUIREMENT with warehouse, source document and PICK/PUTAWAY kind.
Added TRANSFER_OUTBOUND line details linking TR line, source balance and staging bin.
TRANSFER_RECEIPT optionally stores destination balance and receiving location;
TRANSFER_REQUEST optionally stores approvedVersion so read projections retain the
approved quantity after closure. Existing records remain valid. No production data migration was run.

## 07/11/2026 — Nguồn và kiểm soát đồng thời RR

Theo kế hoạch người dùng duyệt: thêm STOCK_THRESHOLD, nested ReplenishmentSource, canonicalSourceKey/xác nhận nhu cầu độc lập và snapshot evaluation trên submission. SO thêm replenishmentPlanningVersion mặc định 0. Không tăng collection (60); nested schemas 97. Lock có unique kho/sản phẩm hiện hữu được dùng trong transaction; không migrate/xóa dữ liệu từ schema. Hợp đồng tại ../../git_doc/docs/08_api/REPLENISHMENT_COVERAGE.md.
## 09/11/2026 — GoodsReceipt chung cho năm loại phiếu

Thay bốn collection phiếu nhập bằng `goods_receipts`, đăng ký GoodsReceipt và năm discriminator `documentKind`. Giữ trường chung, header riêng, 19 cấu trúc dòng và hai lịch sử giao thất bại; index mã phiếu theo loại. `OTHER` có trường duyệt/hash phiên bản và liên kết phiếu thay thế. Seed dựng sạch gộp bốn mảng sau khi xử lý fixture lịch sử; không có migration DB cũ. Xem [từ điển hiện hành](../../git_doc/docs/03_thiet_ke/DB_Current_2026-11-09_57/WMSD_Data_Dictionary.md).
## 25 November 2026 — standalone SALE customer snapshots

`sales_goods_issues.header` adds optional `customerName` (max 160) and
`customerPhone` (max 30) for manually created SALE issues. The fields are
additive snapshots used by customer-return source lookup; no collection,
index, migration or backfill is required.


## Lưu theo ô kệ ngày 05/12/2026

Ô kệ có địa chỉ kho/kệ/tầng/ô ngang và chứa tối đa một pallet của một lô. Chiều cao sử dụng lấy từ tầng sau khi trừ khoảng nâng. Quy cách lô và số đo thực tế xác định kích thước cả khối gồm đế. [Quy cách và cách chuyển đổi](../../git_doc/docs/08_api/RACK_STORAGE.md).

05/12/2026 · Ô kệ: `inventory_balances.fitAcceptedFor` lưu cấu hình kích thước ô đã được chấp nhận khi pallet vượt chỗ trống. Trường tùy chọn cho số dư cũ, xóa khi hết hàng. Xem `RACK_STORAGE.md` cho quy trình xác nhận.
