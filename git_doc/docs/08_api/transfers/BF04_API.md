# BF04 — Inter-warehouse transfer

Từ ngày 06/12/2026, lệnh xác nhận PICK kiểm khả năng lưu số hàng thực xuất ở kho đích trước khi bàn giao. Thiếu vị trí phù hợp trả HTTP 400 và giữ nguyên phiếu lấy, tồn nguồn, lượng giữ hàng. PUTAWAY kiểm lại các ô đã chọn và cho chia dòng sang nhiều ô đủ chỗ. [Cách tính sức chứa](../RACK_STORAGE.md).

## Giữ chỗ ô đích cho lệnh cất hàng — 09/12/2026 (Phase 5E)

Nguồn: chỉ thị Phase 5 của người dùng ngày 09/12/2026. Giữ chỗ chỉ tạo khi nhân viên kho xác nhận kế hoạch; gợi ý vị trí vẫn chỉ đọc.

**`POST /api/warehouse-transfers/tasks/:id/destination-reservations`** (quyền `stock_transfer:read` + `stock_transfer:receive`, đúng kho): `{ idempotencyKey, expectedVersion, destinations: [{ receiptLineId, locationId, qtyBase }] }`. Chỉ TO PUTAWAY đang OPEN hoặc PARTIAL.

- Thay toàn bộ giữ chỗ ACTIVE của TO: giữ chỗ cũ chuyển `RELEASED` (`REPLANNED`), giữ chỗ mới `ACTIVE` hết hạn sau `DESTINATION_RESERVATION_TTL_MINUTES` (mặc định 30 phút). Danh sách rỗng chỉ giải phóng (`CANCELLED`).
- Máy chủ kiểm lại: tổng mỗi dòng không vượt lượng còn chờ cất (tính từ sổ kho), số nguyên với sản phẩm đếm nguyên, ô STORAGE cùng kho, hoạt động, không khóa kiểm kê, đã cấu hình kệ; một đơn vị lọt kích thước ô; thể tích đang dùng + lệnh khác đã giữ + lượng giữ ≤ sức chứa, nếu không thì 400 `DESTINATION_SPACE_INSUFFICIENT` (`details`: capacityVolumeMm3, occupiedVolumeMm3, reservedVolumeMm3, requestedVolumeMm3, projectedVolumeMm3); tải trọng như khi ghi tồn (`BIN_LOAD_EXCEEDED` / `WEIGHT_NOT_CONFIGURED`).
- Đồng thời: `guardLocations` tăng `operationVersion` của mọi ô liên quan trong cùng giao dịch, nên hai lệnh giữ cùng một ô chạy tuần tự (xung đột ghi thì giao dịch tự chạy lại và thấy giữ chỗ của lệnh kia). Idempotency: cùng `idempotencyKey` và thân lệnh trả kết quả gốc; `expectedVersion` cũ trả 409.

**Bỏ một giữ chỗ (09/12/2026):** `POST /api/warehouse-transfers/tasks/:id/destination-reservations/:reservationId/release` (cùng quyền như giữ chỗ) `{ idempotencyKey, expectedVersion, reasonCode, note? }`, `reasonCode` ∈ `PLAN_CHANGED`, `LOCATION_UNAVAILABLE`, `GOODS_NOT_READY`, `OTHER` (`OTHER` bắt buộc `note`, tối đa 500 ký tự). Lệnh `RELEASE_PUTAWAY_RESERVATION`:

- Chỉ giữ chỗ `ACTIVE` còn hạn; giữ chỗ đã `CONSUMED`, `RELEASED`, `EXPIRED` hoặc ACTIVE đã quá hạn trả 409 `RESERVATION_NOT_ACTIVE` (`details { reservationId, status }`). Không có giữ chỗ đó trong TO trả 404.
- Đóng giữ chỗ thành `RELEASED` / `RELEASED_BY_USER`, ghi `releaseReasonCode`, `releaseNote`, `releasedBy`, `closedAt`; tăng `operationVersion` các ô liên quan (`guardLocations`). Lượng đã cất (`consumedQty`) và tồn đã xác nhận không đổi.
- OperationRecord và AuditLog (`reason = "<reasonCode>: <note>"`, thay đổi trạng thái). Cùng `idempotencyKey` và thân lệnh trả kết quả gốc; `expectedVersion` cũ trả 409.
- Lệnh cũ gửi `destinations: []` vẫn giải phóng toàn bộ (`CANCELLED`), không đổi ngữ nghĩa.

**Vòng đời** (`transfer_orders.destinationReservations[]`): `ACTIVE` → `CONSUMED` (`CONFIRMED`) | `RELEASED` (`REPLANNED`, `CANCELLED`, `TASK_FINISHED`, `RELEASED_BY_USER`) | `EXPIRED` (`TTL`).

- `POST /tasks/:id/confirm` tiêu thụ giữ chỗ cùng dòng phiếu nhận và cùng ô theo lượng đã cất; cất một phần giữ phần còn lại ACTIVE; TO hoàn tất thì phần chưa dùng chuyển `RELEASED` (`TASK_FINISHED`). Xác nhận không bắt buộc có giữ chỗ và luôn kiểm lại sức chứa, tải trọng.
- Tác vụ nền (`runBackgroundJobs`, cả vòng Node và cron Cloudflare) đổi ACTIVE quá `expiresAt` + 2 phút thành `EXPIRED`, bằng một lệnh cập nhật có điều kiện, không đổi `version` của TO (màn đang mở vẫn xác nhận được). Nếu cùng lúc một lần xác nhận ghi TO, một trong hai ghi bị xung đột và giao dịch xác nhận chạy lại; khi đó giữ chỗ có thể đã `EXPIRED`, lần xác nhận vẫn hoàn tất. Trong lúc chờ tác vụ nền, mọi phép đọc/kiểm đã bỏ qua giữ chỗ quá `expiresAt`.
- `GET /tasks/:id` trả `destinationReservations[]` (`id, locationId, receiptLineId, productId, batchId, reservedQtyBase, consumedQtyBase, status, expiresAt, closeReason, releaseReasonCode, releaseNote`; ACTIVE đã quá hạn hiện `EXPIRED`).
- Giao diện cất hàng: nút "Giữ chỗ vị trí đã chọn", thông báo "Đang giữ chỗ — đến HH:mm" liệt kê từng ô, mỗi dòng có "Bỏ giữ chỗ này" (hộp thoại chọn lý do, ghi chú bắt buộc khi "Lý do khác") và nút "Bỏ tất cả" (danh sách rỗng).
- Ô chọn vị trí cất là dropdown chia nhóm (10/12/2026, theo yêu cầu người dùng): **Gợi ý** gồm hai nhóm con **Cùng lô** rồi **Cùng sản phẩm**; **Khác** gồm **Ô trống** rồi **Ô ghép** (ô đang có mã hàng khác). Ô lọt kích thước mà máy chủ không xếp hạng vào Ô ghép nếu đang có hàng, ngược lại vào Ô trống. Trong mỗi nhóm giữ thứ tự máy chủ; mỗi dòng ghi mã ô · còn chứa, "theo tải trọng" khi tải là giới hạn, "(không đủ cho cả lượng)". Sau đó là **Đã chọn ở dòng khác** và **Không phù hợp** (bị khóa, ghi lý do: sai kích thước, hết chỗ, chưa rõ kích thước, đang kiểm kê, chưa khai báo tải trọng, vượt tải). Dưới ô chọn có một dòng tóm tắt "Còn chứa … · Tải +X kg, còn Y/Z kg"; khi không có ô "Cùng lô" hay "Cùng sản phẩm", tiêu đề "Gợi ý" nằm ở cuối danh sách với dòng "Hiện không còn ở các mục" (không chọn được). Từ 10/12/2026 (yêu cầu người dùng), khi vượt thể tích hoặc vượt tải thì chỉ hiện một dòng đỏ có biểu tượng cảnh báo "Vượt sức chứa tối đa"; rê chuột hoặc focus để xem chi tiết "Vượt thể tích …" và "Vượt tải: … — hệ thống sẽ từ chối" (kho ENFORCED) / "— chỉ cảnh báo" (kho MONITOR). Bỏ khối cảnh báo vàng "Ô …: Vượt dung lượng vị trí" dưới bảng; hộp xác nhận cất hàng vẫn liệt kê phần vượt trước nút "Bỏ qua cảnh báo và xác nhận cất hàng".
- Bảng cất hàng (10/12/2026): mỗi ô cất là một dòng; cột "Hàng cần cất" (tên, lô, vị trí nhận, đã cất) và "Còn cất" gộp theo dòng phiếu nhận; nút bản đồ 3D, "Chia thêm vị trí" và "Bỏ vị trí" là nút biểu tượng có chú thích. Chỉ đổi giao diện, không đổi API.
- Đơn vị nhập (10/12/2026, yêu cầu người dùng "chỉ làm theo hộp", "1 cột đơn vị tính, 1 cột số lượng"): bảng cất hàng có các cột Sản phẩm · Số lượng (còn chờ cất) · Vị trí cất · Đơn vị tính · SL cất. "Đơn vị tính" của từng dòng mặc định **Hộp** (chỉ nhận số nguyên), có thể đổi sang đơn vị gốc (ví dụ Viên) để cất lẻ; đổi sang Hộp thì làm tròn xuống hộp nguyên, đổi sang đơn vị gốc giữ nguyên lượng. Hàng không có quy cách hộp chỉ có đơn vị gốc. Số nhập sai hiện viền đỏ. Chỗ trống của ô hiện bằng hộp nguyên. Bỏ nút "Gợi ý vị trí": gợi ý nằm sẵn trong nhóm "Gợi ý" của danh sách vị trí; `GET /putaway-tasks/:id/suggestions` vẫn dùng để dựng danh sách. Không đổi API.

Không dùng `stock_reservations`: bảng đó giữ số dư nguồn; giữ chỗ ô đích không đụng số dư. Index mới `{ destinationReservations.locationId: 1, destinationReservations.status: 1 }` (partial ACTIVE). Chưa có: lệnh hủy riêng cho cả TO PUTAWAY.

## Cất hàng một phần, gợi ý vị trí, Mixed SKU — 09/12/2026

Nguồn quyết định: chỉ thị duyệt và triển khai của người dùng ngày 09/12/2026. **Quyết định 17/11/2026 "xác nhận TO cất hàng một lần cho mọi dòng hàng tốt" bị thay thế** bởi cất hàng nhiều lần. Ô lưu trữ được chứa nhiều mã hàng và nhiều lô ([sức chứa và Mixed SKU](../RACK_STORAGE.md)). Tải trọng (kg) hoãn lại; không có trường unitWeightKg/maxLoadKg, không có migration hay seed.

**Trạng thái TO PUTAWAY:** `OPEN → PARTIAL → CONFIRMED`. TO PICK giữ `OPEN → CONFIRMED`. Không đổi schema: `PARTIAL` đã có trong danh sách trạng thái của transfer_orders (BF03 dùng sẵn).

**`POST /tasks/:id/confirm` (PUTAWAY)** nhận lệnh khi TO đang OPEN hoặc PARTIAL. `destinations` chỉ cần liệt kê các dòng phiếu nhận được cất trong lần này:

- Một dòng có một ô và không gửi `qtyBase`: cất toàn bộ lượng còn lại của dòng. Client cũ gửi đủ mọi dòng trong một lần vẫn hoàn tất ngay như trước.
- Có `qtyBase`: tổng của dòng được nhỏ hơn lượng còn lại (cất một phần) nhưng không được vượt. Chia nhiều ô thì mọi dòng ô phải có `qtyBase`. Dòng đã cất đủ bị từ chối. Phải có ít nhất một đích.
- Lượng còn lại tính từ các giao dịch kho (stock_transactions) mà chính TO này đã ghi, không lấy từ client.
- Mỗi lần xác nhận là một giao dịch nguyên tử: kiểm phiên bản, nguồn, tồn khả dụng, giữ chỗ, ô đích, khóa kiểm kê, sức chứa và truy vết lô; chỉ di chuyển lượng của lần này. Lỗi (kể cả `RACK_FIT_WARNING` ở một ô) hoàn tác cả lần đó; các lần trước giữ nguyên. `expectedVersion` cũ trả 409. Mỗi lần tăng version của TO nên mỗi lần có giao dịch kho riêng (eventKey = version).
- Idempotency theo `idempotencyKey`: gửi lại đúng khóa và thân lệnh trả kết quả gốc (`replayed: true`) với số liệu của chính lần đó, không ghi thêm.
- Còn lượng chờ cất: TO `PARTIAL`, ITR giữ `OPEN`. Hết lượng: TO `CONFIRMED` (ghi confirmedBy/confirmedAt), ITR `COMPLETED`, rồi mới xét hoàn thành đơn chuyển. Đơn BF04 không hoàn thành khi còn hàng tốt chưa cất; putawayBlocker báo "Còn hàng tốt chưa cất" khi có TO PARTIAL. `stockTransactionId` của TO là giao dịch gần nhất; mỗi operation record giữ giao dịch của lần đó.
- Dòng TO đã lập trước nhưng chưa ghi tồn chỉ là kế hoạch: lần xác nhận có `destinations` thay chúng bằng đích mới; dòng đã ghi tồn không bị sửa. Gửi không có `destinations` thì xác nhận các dòng đã lập sẵn nếu không vượt lượng còn lại.

Phản hồi giữ các trường cũ (`id, version, workflowStatus, operationId, resultRefs, replayed`) và thêm khối `putaway`:

```json
{ "putaway": { "taskStatus": "PARTIAL", "requirementStatus": "OPEN",
  "requestedQtyBase": "100", "previouslyConfirmedQtyBase": "0", "confirmedQtyBase": "40", "remainingQtyBase": "60",
  "lines": [{ "receiptLineId": "...", "requestedQtyBase": "100", "previouslyConfirmedQtyBase": "0", "confirmedQtyBase": "40", "remainingQtyBase": "60" }],
  "transferRequestId": "TR-...", "transferRequestStatus": "APPROVED", "transferCompleted": false } }
```

Với phiếu nhập mua, `transferRequestId`, `transferRequestStatus` và `transferCompleted` là null.

**`GET /tasks/:id`** thêm cho mỗi dòng `requestedQtyBase`, `confirmedQtyBase` (đã cất), `remainingQtyBase`; `placements` chỉ liệt kê các ô đã thật sự ghi tồn. `GET /tasks?status=PARTIAL` lọc các lệnh cất dở.

**`GET /tasks/:id/putaway-suggestions`** (`stock_transfer:read` + `stock_transfer:receive`, quyền kho đích; query tùy chọn `receiptLineId`). Chỉ đọc: không ghi, không giữ chỗ; TO phải OPEN hoặc PARTIAL. Trả `{taskId, documentNo, version, status, warehouseId, generatedAt, advisory: true, excluded: {unknownSize, lockedByStocktake}, lines: [{receiptLineId, productId, lotId, productName, lotLabel, baseUnit, requestedQtyBase, confirmedQtyBase, remainingQtyBase, plan: [{locationId, locationCode, qtyBase, priority, priorityCode}], unplacedQtyBase, candidates: [{locationId, locationCode, priority, priorityCode, remainingQuantityBase, fitsWholeRemaining}], dimensionMismatchCount, reason?}]}`. `priorityCode` là `SAME_PRODUCT_SAME_LOT` (1), `SAME_PRODUCT_OTHER_LOT` (2), `EMPTY` (3) hoặc `OTHER_PRODUCTS` (4) (Existing SKU First, Best Fit trong nhóm, chia nhiều ô khi cần). Từ 10/12/2026 ô trống đứng trước ô đang có mã hàng khác, theo yêu cầu người dùng; trước đó `OTHER_PRODUCTS` là 3 và `EMPTY` là 4. `reason: PRODUCT_DIMENSIONS_MISSING` khi sản phẩm thiếu kích thước. Từ 09/12/2026 (Phase 5D) thêm: cấp trên `weightEnforcement` và `locationLoads[{locationId, load}]`; mỗi dòng `unitWeightKg` và `unavailable[{locationId, locationCode, reason, load?}]` (`reason` ∈ `DIMENSION_MISMATCH`, `NO_ROOM`, `SIZE_UNKNOWN`, `STOCKTAKE_LOCKED`, `LOCATION_MAX_LOAD_MISSING`, `PRODUCT_WEIGHT_MISSING`, `LOAD_EXCEEDED`); mỗi ứng viên `load` và `maxByLoadBase`. Thứ tự và cách tính: [RACK_STORAGE](../RACK_STORAGE.md). Từ 11/12/2026 phần xếp hạng nằm ở `transfers/bin-candidates.js`, dùng chung với gợi ý vị trí đích của chuyển vị trí (BF03); kết quả không đổi.

**Danh sách ô gợi ý (09/12/2026, phản hồi người dùng):** `putaway-suggestions` trả mọi ô còn chỗ trong `candidates` (bỏ giới hạn 20 ô), nên màn chọn ô hiện chỗ còn lại của từng ô thay vì chỉ mã ô. Chỗ còn lại vẫn tính theo đơn vị gốc; màn cất hàng làm theo hộp nên ô còn chỗ ít hơn một hộp nguyên được đưa vào nhóm "Không phù hợp" với dòng "Không đủ chỗ cho 1 hộp nguyên (còn N viên)" và không chọn được, kể cả trên bản đồ 3D.

**`GET /tasks/:id/activity`** (09/12/2026, yêu cầu người dùng "Lịch sử hoạt động cho cất hàng"; `stock_transfer:read` + `stock_transfer:receive`, quyền kho đích; chỉ đọc). Trả `{ taskId, events[] }`, mới nhất trước. Mỗi sự kiện `{ id, action, at, actor: { id, name, username, roleCode, roleName } | null, result?, reason?, versionBefore?, versionAfter?, statusAfter?, lines: [{ receiptLineId, locationCode, qtyBase }] }`. `action`: `CREATED` (từ `createdBy`/`createdAt` của TO; lệnh do lần ghi phiếu nhập mở nên audit nằm trên phiếu nhập), mọi lệnh thành công có audit trên TO (`audit_logs.subjectType = transfer_orders`): `RESERVE_PUTAWAY_DESTINATIONS` (dòng là các giữ chỗ cùng người tạo sau lần giữ chỗ trước; không có dòng nghĩa là bỏ toàn bộ giữ chỗ), `RELEASE_PUTAWAY_RESERVATION` (dòng là giữ chỗ bị bỏ, `reason` = `MÃ: ghi chú`), `CONFIRM_TRANSFER_TASK` (dòng là các movement của giao dịch tồn, `statusAfter` PARTIAL/CONFIRMED từ OperationRecord), và `RESERVATION_EXPIRED` (hệ thống: giữ chỗ `closeReason = TTL` hoặc còn ACTIVE đã quá hạn). Từ 09/12/2026 lần thử bị từ chối của ba lệnh giữ chỗ, bỏ giữ chỗ và xác nhận cất cũng có trong lịch sử: `result` `REJECTED` hoặc `FAILED`, `reason` là thông báo lỗi người dùng thấy (lỗi ngoài dự kiến ghi "Lỗi hệ thống khi xử lý lệnh"), `lines` là các ô và lượng đã định giữ chỗ hoặc cất, hoặc giữ chỗ đã định bỏ. File: `src/modules/transfers/putaway-activity.js`.

**FE:** hộp thoại Cất hàng có nút "Gợi ý vị trí" điền sẵn các ô, luôn hiện ô nhập số lượng, cho cất một phần (dòng chưa chọn ô chờ lần sau) và hiện đã cất/còn lại. Danh sách cất hàng có lọc "Đã cất một phần"; trang chuyển kho mở được lệnh PARTIAL.

Kiểm tra ngày 09/12/2026 trên replica set local: test/putaway-capacity.test.js (21 unit) và test/putaway-mixed-partial.integration.test.js (9 integration, gồm BF04 liên kho: cất một phần giữ đơn APPROVED, cất hết thì đơn COMPLETED).

Các endpoint đi qua Route → Controller → Service → Model. Module dùng chung `transfer.routes.js`, `transfer.controller.js`, `transfer.service.js` và `transfer.validation.js` cho thao tác đọc và ghi. Controller kiểm tra dữ liệu HTTP, gọi service và trả response theo hợp đồng bên dưới.

Base path: `/api/warehouse-transfers`.  All endpoints use authenticated users,
the existing `{ success, message, data }` envelope, decimal-string quantities,
optimistic `expectedVersion`, and a client-retained `idempotencyKey` (48 chars
maximum).  Re-submit exactly the same key and body after a timeout.

The caller's live permission grants and warehouse assignments are authoritative;
the UI must not infer access from a fixed role name.  The `GET /options` endpoint
is selection data only: each write command repeats its data, stock, capacity and
scope checks inside its transaction.

## Outbound packaging — 17/11/2026

The user permits opening cartons and fractional-carton issue quantities. Source PICK and dispatch to transit opt into exact packaging splits, preserving OPEN remainders and conservative volumeUpperBoundMm3 rather than inventing measurements. Existing source caps, whole-base quantities, reservations, freeze and capacity checks remain mandatory. Receipt and ordinary BF03 moves keep their prior rules. The common Goods Issue form embeds native dispatch creation; see [Goods Issue](../GOODS_ISSUES.md).

## Read DTO names — 11/11/2026

Scoped list/detail responses add sourceWarehouse and destinationWarehouse objects containing id,code,name (null if a reference no longer exists). FE renders explicit warehouse source/destination code and name for BF04, retaining the header IDs separately for actions. Lookups happen only after the request scope check; Sales redaction of operational documents remains unchanged. These fields are response-only current catalogue labels; no migration or shared-DB write is required.

## Read and selection APIs

Read payload optimization (17/11/2026): request and dispatch lists accept optional `view=summary|full`, default `full`. FE tables and receipt-source dropdown request summary; Excel retains full line quantities/units/snapshots. Summary omits lines/version/creator, so actions fetch the detail endpoint. Detail, options and related workflow records use explicit projections preserving operational references, versions, quantities, carton factors and scope. See [field contract and rollout limits](../TRANSFER_PERFORMANCE.md#field-projections--17-november-2026). This changes read DTOs only, with no database migration.

| Endpoint | Permission | Result |
| --- | --- | --- |
| `GET /` | `stock_transfer:read` | Scoped TR list; filters include source/destination warehouse, status and date. |
| `GET /dispatches` | `stock_transfer:read` | Tra phiếu xuất theo kho nguồn, kho đích, số phiếu và trạng thái. Với `receivable=true`, cần `stock_transfer:receive`. Kết quả chỉ gồm phiếu xuất đã ghi, yêu cầu đã duyệt, còn hàng đang chuyển và người nhận khác người xuất. |
| `GET /dispatches/:id` | `stock_transfer:read` | Chi tiết phiếu xuất với `receivableLines` nếu người dùng đủ điều kiện nhận. |
| `GET /tasks/:id` | `stock_transfer:read` + `stock_transfer:receive` | Scoped PUTAWAY TO detail, source receipt GOOD lines and selected destination labels; requires destination warehouse access. GET never writes. |
| `GET /:id` | `stock_transfer:read` | TR, dispatches, receipts, ITRs, generated TOs and approvals within scope. |
| `GET /options?warehouseId=` | `stock_transfer:read` | Accessible warehouses; with `warehouseId`, its locations, holding points, positive balances, verified batches, active products, active units and current product/batch conversions. |

The active warehouse catalogue supports choosing a destination outside the source
user's assignments. `sourceWarehouseIds` lists warehouses the caller may operate.
Only those warehouses expose locations and balances. Sales read scope remains
restricted to its linked demand documents. Sales options return warehouse catalogue only, with empty operational source IDs, locations, balances, products, units and conversions. `conversions` is a selection aid keyed by `productId`, optional `productBatchId`, and `uom`; the write command resolves the conversion again inside its transaction.

`GET /api/goods-receipts/transfer/:id` and the unified receipt detail use destination warehouse scope. Sales also needs the linked-demand scope above and receives status metadata and the linked request reference only. Both receipt lists apply that scope before pagination. See [GoodsReceipt API](../GOODS_RECEIPTS.md#receiving-corrections--20-november-2026).

Bộ lọc `status` của danh sách yêu cầu và phiếu xuất nhận một hoặc nhiều trạng thái phân tách bằng dấu phẩy. Trong **Đơn phiếu**, nút **Xem** của phiếu nhận mở đúng `/receipts/:receiptId?kind=TRANSFER`; phiếu nháp đủ quyền hiển thị form kiểm nhận với phiếu xuất điền sẵn. Form gọi `POST /dispatches/:id/receipts` và mở phiếu nhập theo `data.id`. Các dòng hư hỏng cần vị trí cách ly và lý do.

## Handover shown on the transfer detail — 01/12/2026

User request 01/12/2026: the transfer detail page shows "Thông tin người giao" under the goods table. No API change: `GET /warehouse-transfers/:id` already returns each dispatch's `handovers[]` with `documentNo` and `header.recipientName`, `vehiclePlate`, `driverName`, `driverPhone`, `note` and `handedOverAt` (projection `movementDetailFields`). The FE (`presentation.ts` → `TransferDoc.handovers`, `TransferHandoverInfo.tsx`) shows Người giao hàng (the recipient entered at "Bàn giao"), Biển số xe, Số điện thoại, Tài xế and Ghi chú when present, Bàn giao lúc (Vietnam time) and Phiếu bàn giao; with several dispatches each block names its dispatch. The section is hidden until a handover exists.

## Dispatch lines merged at the handover — 30/11/2026

User decision 30/11/2026 (chosen over a display-only merge): goods of one lot picked from several bins are one line once they reach the staging area. In `POST /warehouse-transfers/tasks/:id/confirm` for a PICK task, after any reallocation or short pick and before stock moves, `mergeDispatchLines` merges dispatch lines with the same `details.requestLineId` and `lotId`: the line with the lowest `lineNo` keeps its ID and gets the summed `qtyBase`/`enteredQty` and one source link to the request line; the other lines are removed. PICK TO and ITR lines that pointed to a removed line are re-linked to the kept line, so the per-bin picks (`details.sourceBalanceId`, `fromLocationId`) stay on the TO. Stock moves, the in-transit holding point (`dispatchLineId`), the handover record and the draft receipt are then built from the merged line, so the stock history never refers to a removed line. The kept line's `details.sourceBalanceId` stays that of its first bin (schema unchanged); `GET /warehouse-transfers/dispatches/:id` returns `sourceLocationCode` as the comma-separated bins of the linked PICK TO lines (e.g. "MERGE-1, MERGE-2"). Draft dispatches still keep one line per bin. Dispatches posted before this change are not migrated and keep their split lines.

## Putaway by lot row and across several bins — 30/11/2026

User decision 30/11/2026: the putaway dialog must not show two rows when the receipt merged them, and goods may be spread over several storage bins. `POST /warehouse-transfers/tasks/:id/confirm` (PUTAWAY) now accepts `destinations[] = { receiptLineId, locationId, qtyBase? }` with up to 200 rows; a receipt line may appear several times with different bins (each line/bin pair once). One row without `qtyBase` puts the whole line in that bin (old behaviour). When a line has several rows, every row needs `qtyBase` and they must add up to the received line, otherwise 400 "tổng số lượng cất phải bằng …". Each part becomes its own task item and stock move; the sealed-carton rule still applies, so a split that would open a carton is refused ("Không tự mở thùng…"). A split replaces an earlier one-bin plan of the task. `GET /warehouse-transfers/tasks/:id` adds per line `productId`, `lotId`, `receivingLocationId` and `placements[] = { locationId, locationLabel, qtyBase }`. The FE dialog merges lines with the same product, lot and receiving bin into one row, defaults to one bin, offers "Chia thêm vị trí" with a carton quantity per bin, and splits each row's bins over its receipt lines in order before sending.

## "Đã nhập kho" status and putaway dialog — 30/11/2026

User decision 30/11/2026: once goods are received at the destination, the transfer shows as "Đã nhập kho" instead of only creating a putaway task. The stored `workflowStatus` stays `APPROVED`; "received" is derived like "in transit". `GET /warehouse-transfers` adds `received: boolean` to each list item (an APPROVED request with a POSTED dispatch that has a POSTED transfer receipt). The FE shows the display status `RECEIVED` ("Đã nhập kho") when `received` is true and nothing is still in transit (`inTransit` wins); the detail page uses a POSTED receipt and `lineProgress[].transitQtyBase`. Open PUTAWAY tasks are confirmed from a bottom-right "Cất hàng" button on the detail page, shown to receivers assigned to the destination warehouse. Its dialog shows the putaway task (product, lot, receiving bin, quantity in cartons) and a storage bin per line, then calls `POST /warehouse-transfers/tasks/:id/confirm` with `destinations`. `GET /warehouse-transfers/tasks/:id` (putaway task) adds `lines[].piecesPerCarton` (string or null) from the lot.

## Transfer receipt form — 30/11/2026

`GET /dispatches/:id` returns `items[].wholeBaseUnits` as a boolean when the product is available in the catalogue. When it is `true`, each good or damaged quantity allocated to a dispatch line must be a whole number in the base unit. The receipt request accepts at most 100 allocated lines.

User decision 30/11/2026. The receipt form ("Nhận hàng điều chuyển") is opened from the bottom-right "Nhận hàng" button of the transfer detail page. It shows one row per product and lot: dispatch lines of the same product and lot (picked from several bins) are merged. The "Lô" column shows the lot code (`items[].lotLabel` from `GET /warehouse-transfers/dispatches/:id`), and quantities are shown and entered in cartons (`items[].piecesPerCarton`). The good-goods location column is "Vị trí nhận hàng". Damaged goods are entered in a separate expandable "Hàng hư hỏng" section: product (searchable), lot (filled automatically when the product has one lot), quantity in cartons or pieces, quarantine location and "Ghi chú". There is no separate damage-reason column; the note is sent as `damageReason`, defaulting to "Hư hỏng khi nhận hàng điều chuyển" when empty because the API still requires a reason for DAMAGED lines. On submit the FE splits each product/lot total across its dispatch lines in order (good first, then damaged), so `POST /warehouse-transfers/dispatches/:id/receipts` is unchanged and may receive several lines for one `dispatchLineId`.

## In-transit display — 30/11/2026

User decision 30/11/2026: once the handover posts the dispatch, the transfer shows as "Đang vận chuyển". The stored `workflowStatus` stays `APPROVED`; "in transit" is derived. `GET /warehouse-transfers` adds `inTransit: boolean` to each list item, true for an APPROVED request with a POSTED dispatch line whose IN_TRANSIT holding point still holds stock. The detail page derives the same state from `lineProgress[].transitQtyBase > 0`. The FE shows the display status `IN_TRANSIT` ("Đang vận chuyển") in the list and the header, and the progress bar gains a "Đang vận chuyển" step between "Xuất kho nguồn" (ticked) and "Nhận & cất hàng". The list status filter still uses stored statuses only.

## Handover from the transfer detail page — 30/11/2026

User decision 30/11/2026: when the transfer is APPROVED and has an open PICK task, the transfer detail page shows a bottom-right "Bàn giao" button. Its dialog asks for the recipient's name, the vehicle plate and a phone number (all required; the phone must be a Vietnamese number, `0` or `+84` followed by 9–10 digits). "Xác nhận" calls the existing `POST /warehouse-transfers/tasks/:id/confirm` with `recipientName`, `vehiclePlate` and `driverPhone` (the phone is stored as the handover's driver phone) and no allocations, so the planned bins of the draft dispatch are picked. No API change; the full pick form in the "Nhiệm vụ" panel stays for short picks and bin changes.

## Edit a draft dispatch — 30/11/2026

User decision 30/11/2026: while a transfer dispatch is a draft its quantities can be changed on its detail page (opened from "Phiếu xuất kho"), in cartons. `PUT /warehouse-transfers/dispatches/:id` with `{idempotencyKey, expectedVersion, lines:[{lineId, qtyBase}]}` (strict) lists every current dispatch line once; `qtyBase` is a non-negative base quantity and 0 removes the line, but at least one line must stay above 0 (otherwise cancel the dispatch). Same actor rule as cancel: `stock_transfer:dispatch`, source warehouse access and the dispatch creator; the dispatch must be DRAFT, the request APPROVED and any pick task still OPEN. The server rejects a line total above the approved quantity across all non-cancelled dispatches, a fractional quantity for whole-unit products and a bin without enough free stock. In one transaction it releases the reservations held by the dispatch or its open pick task, reserves the new amounts (held by the pick task when it exists), updates the dispatch, the open pick task and its requirement lines (0 lines leave all three) and bumps the request version. Command code `UPDATE_TRANSFER_DISPATCH`; idempotency, OperationRecord and audit come from `command()`.

## Sales availability during allocation

Creating a dispatch, creating its picking requirement, reallocating the pick and editing a draft dispatch check the net new stock commitment per product. A positive decrease that would make [sales availability](../sales-orders/README.md#availability-and-commitments) negative returns HTTP 409 with the product, requested decrease and availability before and after the change. Moving existing dispatch locks onto a picking task has zero net effect if the locks already cover the quantities. Stock in transit stays outside the sales calculation until a good receipt brings it into destination staging.

## Main flow

### Source locations on transfer requests — 22 November 2026

The create and edit pages reuse `GET /options?warehouseId=` to show the active source storage bins holding the selected product and verified lot. After choosing a lot, the user can select several bins and enter one quantity per bin in the product's base unit. Each entry is immediately compared with `availableQtyBase`, and the sum is compared with the requested quantity converted to the base unit. Options include `products[].wholeBaseUnits` and `units[].areaMm2` for this comparison. The original request unit and conversion snapshot stay on the parent line.

On `POST /` and `PUT /:id`, a planned line includes `lotId` and `sourceLocations: [{ sourceBalanceId, qtyBase }]`. Quantities are positive decimal strings, with at most six fractional digits, and must be whole when the product uses whole base units. The service checks that each balance belongs to a different active source bin for the same product and lot, contains good store-owned stock, is outside active stocktake locks, and has enough available stock. The allocation total may be lower than the requested base quantity. The UI shows the unallocated remainder as information and permits saving. The request stores each verified location ID and code with the balance ID and quantity. Submitting a request records a plan without reserving or posting stock.

`GET /:id` exposes the saved allocations on `items[].sourceLocations` in authorized operational detail and keeps them out of Sales and list projections. The request detail and linked Goods Issue form show the bin codes and quantities. Since the user decision of 30/11/2026 the planned bin quantities are a guide only. In the Goods Issue form the warehouse staff enter a carton quantity for each planned bin (one input per bin, stacked in the "Vị trí lấy hàng" column) and the line total is their sum; a line without a plan still takes one total that the form fills from live eligible stock for the same lot. A bin may give more than planned, for example when the picker decides on the floor to take more from another bin. The server only requires that the line total across every non-cancelled dispatch stays within the approved quantity ("Tổng các đợt vượt lượng duyệt") and that each bin has enough free stock ("Không đủ tồn khả dụng để giữ cho phiếu xuất"); it no longer holds room for quantities still planned at other bins. Cancelling a draft restores its allowance. Dispatch checks live availability and reserves stock as before. Dispatch lines based on a planned request line use base units so a bin quantity can split the original request unit exactly.

The API accepts requests without a source-location plan. Omission when updating an existing planned line for the same product and lot retains and revalidates its plan. Send an empty array to clear the plan. The UI still allows an unspecified lot. Historical documents require no backfill, migration, or index build.

### Request creation stock preview — 17 November 2026

Source: user requested source-warehouse stock in pieces/cartons/pallets at step 2. The paired FE reuses the existing authorized stock options payload; no extra endpoint or query is added. Selecting a product shows on-hand and available quantities for STORE/GOOD stock in STORAGE locations, with the same eligibility as source dispatch allocation. Selecting a lot narrows both totals. Loading a different warehouse hides the previous warehouse's data; loading/error states never display stale stock as a current result.

The preview converts each batch separately, preferring its current batch conversion over a product conversion, then sums the results. Cartons may fall back to the batch's piecesPerCarton only when the product's base unit is pieces. Carton UOM uses isCarton, not a hardcoded BOX code; pallet uses the configured PALLET code/name. Missing factors show “Chưa cấu hình”; one unconvertible stocked batch prevents a misleading partial total. Zero stock and missing configuration are distinct. Values use exact rational arithmetic, Vietnamese number formatting and at most three fractional digits; truncated results have ≈. Negative free quantities display zero. Carton/pallet totals are equivalent quantities, not a count of sealed cartons or physical pallets. No stock, approval, request validation or conversion persistence changes.

### Automatic putaway and completion — 17 November 2026

The FE request form captures the source and destination warehouses, requested
quantities, and source-bin allocations when the user selects a lot. Per user decision on 17 November,
outbound documents are created exclusively in **Tạo phiếu xuất kho** at
`/goods-issues/create`, reason TRANSFER, against an approved request. The request
detail contains its linked dispatches and receipts, with a navigation button to
`/goods-issues/create?reason=TRANSFER&transferId=<encoded-request-id>` when another
outbound batch is needed. It has no inline quantity entry or creation command and
does not load source stock options. The separate page preselects the request,
allows choosing another approved source, and returns to the request after creation.

The existing stock_transfer:dispatch grant opens this shared create route for
TRANSFER only; goods_issue:create continues to authorize ordinary issue reasons.
No permission grant is added. URL parameters never bypass request approval,
warehouse scope or existing API permissions. Source selection/reason/quantities
are frozen while a transfer creation result is pending or uncertain; retry keeps
the original body and idempotency key. Transfer creation skips the unrelated
Goods Issue options query and loads its authorized source stock only here.

Create the PICK TO and confirm it to move stock to staging/transit. Receiving at
the destination automatically creates an OPEN ITR and PUTAWAY TO for GOOD lines
in the same transaction. The task initially has no item destinations; the source
receipt retains the exact product/lot/quantity/stock links. Destination staff open
`/transfer-tasks/:id`, select a STORAGE location for every GOOD receipt line, and
confirm the TO once (superseded 09/12/2026: the TO may be confirmed several times, OPEN → PARTIAL → CONFIRMED; see the 09/12/2026 section at the top). Planning and stock posting happen atomically on confirmation.
An all-DAMAGED receipt needs no PUTAWAY; its quarantine/defect records remain. Since 20 November 2026, each generated damage report also creates an ACTIVE hold for its own report item, destination balance and received quantity in the same receipt transaction. The quantity is blocked until its evidenced disposition resolves that hold; progress and proposal commands use the existing hold workflow. This corrects newly created reports and does not backfill historical reports.

Dispatch capacity checks also account for purchased stock at STAGING that still has an open put-away task at the destination. Space reserved for the same put-away counts once. [Purchase receipt contract](../GOODS_RECEIPTS.md#phiếu-nhập-kho-theo-po)

Per user decision on 17 November, the request page groups dispatches/receipts under
**Đơn phiếu**, picking/putaway under **Nhiệm vụ**, and discrepancy handling under
**Báo cáo**. It has no inline putaway destination form or full-completion button.
Receipt inspection remains in `/receipts`. Report creation requires
`stock_transfer:update` and an actual account assignment to the destination
warehouse, including idempotent replay; global Owner visibility alone does not
grant report creation. Existing independent Owner review permissions remain.

The request automatically becomes COMPLETED after a receipt, PUTAWAY confirmation
or final discrepancy resolution when exact dispatched and effective received
quantities equal every approved line, transit is zero, all linked ITRs/TOs are
complete, and no unresolved difference or unfinished dispatch remains. Parent
request writes serialize those checks with concurrent receipt/task/report commands.
If quantity is short, the request stays APPROVED for another dispatch or explicit
**Dừng chuyển tiếp** with a mandatory reason after the delivered part is settled.
Native TransferDispatch records and parent/line references are unchanged; no
second Goods Issue is created.

| Step | API | Permission | Result |
| --- | --- | --- | --- |
| 1 | `POST /` | `stock_transfer:create` | Create `PENDING_APPROVAL` Transfer Request (TR). |
| 2 | `POST /:id/review` | `stock_transfer:approve` | A different user approves, rejects or returns the TR (REVISE). |
| 3 | `POST /:id/outbound-deliveries` | `stock_transfer:dispatch` | Create one DRAFT Transfer Dispatch from approved lines. More than one dispatch may fulfil a TR, never beyond approved quantity. |
| 4 | `POST /documents/:dispatchId/internal-requirements` | `stock_transfer:dispatch` | Create one ITR and one PICK Transfer Order (TO) for that dispatch. |
| 5 | `POST /tasks/:pickToId/confirm` | `stock_transfer:dispatch` | Creator confirms PICK; source → staging → transit posts atomically, and dispatch becomes `POSTED`. |
| 6 | `POST /dispatches/:dispatchId/receipts` | `stock_transfer:receive` | A different destination user receives into RECEIVING/QUARANTINE; GOOD lines automatically produce one waiting ITR/PUTAWAY TO. |
| 7 | `GET /tasks/:putawayToId` | `stock_transfer:read` + `stock_transfer:receive` | Open the separate destination-selection page. |
| 8 | `POST /tasks/:putawayToId/confirm` | `stock_transfer:receive` | Select destinations for some or all GOOD receipt lines (partial putaway since 09/12/2026), move receiving → storage, and automatically complete the parent once nothing is left to put away. |
| 9 | `POST /:id/close-partial` | `stock_transfer:receive` | Explicitly stop remaining short quantities with a reason after actual deliveries are settled. The legacy full-close API remains guarded for compatibility; the paired FE no longer calls it. |

An ITR is one-to-one with its source dispatch or receipt, and a TO is one-to-one
with the ITR.  The indexes and command locking enforce those relationships even
when two clients submit concurrently.

## Request bodies

### Review and edit presentation — 17 November 2026

Source: user requested units beside waiting-approval quantities, editable product quantities/units, and the creation date below destination aligned with the reason. FE request quantity displays enteredQty with enteredUnit; approved/dispatched/received/transit/difference quantities display base quantities with the historical baseUnitSnapshot (presented as baseUnit). The paired read projection already includes that snapshot, so this requires no additional query. Older records without a resolvable base unit are labeled “đơn vị gốc”; they are never mislabeled with a carton unit merely because a carton was entered.

The creator with stock_transfer:update can edit quantities and configured units while PENDING_APPROVAL/REVISION_REQUIRED. Rows with source allocations use the row editor to revise both the request quantity and the quantities at each bin. The frontend preserves input on validation or request failure, marks invalid quantities, and keeps unavailable historical units visible. Unit choices use selected-batch overrides ahead of product defaults. PUT /:id carries the warehouse IDs, original expectedVersion, edited enteredQty/enteredUnit, and any source allocations. Retries keep the original idempotency key and body. Editing records the request revision without posting stock.

General information uses two columns on desktop: source/destination above reason/creation date; mobile stacks the fields. Editing controls remain inside the table's horizontal scroll region. No shared component API, model, permission grant or database change.

Create TR:

```json
{
  "idempotencyKey": "tr-001",
  "sourceWarehouseId": "<sourceWarehouseId>",
  "destinationWarehouseId": "<destinationWarehouseId>",
  "reason": "Replenish destination stock",
  "lines": [{
    "productId": "<productId>", "lotId": "<lotId>", "enteredUnit": "PIECE", "enteredQty": "160",
    "sourceLocations": [{ "sourceBalanceId": "<balanceId>", "qtyBase": "40" }]
  }]
}
```

Review: `{"idempotencyKey":"review-001","expectedVersion":1,"decision":"APPROVE","reason":"Approved"}`.
The approver must not be the TR creator.

Create dispatch:

```json
{
  "idempotencyKey": "dispatch-001",
  "expectedVersion": 2,
  "lines": [{
    "requestLineId": "<TR line id>",
    "sourceBalanceId": "<good STORE balance id>",
    "stagingLocationId": "<source STAGING location id>",
    "qtyBase": "20"
  }]
}
```

Create PICK requirement: `{"idempotencyKey":"pick-itr-001","expectedVersion":1}`.
Confirm PICK additionally requires `recipientName` (and may include `vehiclePlate`).

Receive dispatch:

```json
{
  "idempotencyKey": "receipt-001",
  "expectedVersion": 2,
  "lines": [
    { "dispatchLineId": "<dispatch line id>", "locationId": "<RECEIVING id>", "qtyBase": "18", "qualityCode": "GOOD" },
    { "dispatchLineId": "<dispatch line id>", "locationId": "<QUARANTINE id>", "qtyBase": "2", "qualityCode": "DAMAGED", "damageReason": "Broken in transit" }
  ]
}
```

Confirm an automatically created PUTAWAY TO with
`{idempotencyKey,expectedVersion,destinations:[{receiptLineId,locationId}]}`.
Exactly one destination STORAGE location in the same warehouse is required for
every GOOD receipt line (superseded 09/12/2026: only the lines put away in this confirmation; see the top section); duplicate, missing/foreign lines and destinations on PICK
are rejected. Every PUTAWAY confirmation requires the operator's explicit destinations,
including confirmations for previously planned tasks. Versions, quantities,
packaging, freeze and capacity checks are revalidated on confirmation.

For historical posted GOOD receipts without a task, **Mở cất hàng** opens
`/transfer-putaway/:receiptId?version=...&requestId=...`. It explicitly calls
`POST /documents/:receiptId/internal-requirements` with `{idempotencyKey,expectedVersion}`
to create/reuse the waiting ITR/TO, then opens the separate TO page. It never
backfills from a GET or on opening the task list. The old explicit-destinations
requirement command remains supported for sources without an existing ITR.
No duplicate ITR/TO is created. All-DAMAGED receipts reject empty putaway work.

Task detail returns `{id,documentNo,status,version,warehouseId,warehouseLabel,requestId,
requestStatus,receiptId,receiptNo,lines:[{receiptLineId,productName,lotLabel,
fromLocationLabel,qtyBase,baseUnit,toLocationId,toLocationLabel}]}`. Unplanned
destinations and unavailable labels are null; source-only users cannot read this
destination task. Explicit projections load only consumed source fields and current
warehouse/location labels. The page shows the receiving location and lot beside
each quantity; location selectors have unique row labels for keyboard operation.
Historical missing lot snapshots use the referenced batch's current manufacturer
lot label without changing the stored snapshot; unavailable references stay null.

## Guarantees and checks

Commands reject inactive warehouses/products, unverified lots, non-STORE/GOOD
outbound balances, wrong location kinds, self-approval, same dispatcher/receiver,
stale versions, over-dispatch, shortage, remaining transit, duplicate source
requirements, and changed idempotency bodies.  A successful command writes stock
ledger changes, document statuses, audit and outbox records atomically.  Failed
commands roll back completely.

The isolated native test (`RUN_NATIVE_API_TESTS=1 node --test
test/native-api.integration.test.js`) covers automatic task creation, destination
scope, invalid destinations with rollback, idempotent confirmation, automatic full
completion, all-damaged receipt/variance resolution and explicit partial closure.

## Danh sách chuyển kho — 12/11/2026

Theo yêu cầu UX của người dùng: GET `/api/warehouse-transfers` hỗ trợ thêm `q` (mã đơn literal, không phân biệt hoa thường), `sortBy=createdAt|documentNo|workflowStatus|warehouse|destinationWarehouse`, `sortOrder=asc|desc`. Giữ bộ lọc sourceWarehouseId, destinationWarehouseId, status, from/to ISO có múi giờ (bao gồm hai đầu), page/limit (tối đa 100). Sắp xếp warehouse/destinationWarehouse theo tên kho nguồn/đích, đồng hạng theo _id. Chỉ nhận khóa sort trong allowlist, khoảng ngày đảo bị từ chối.

Response data giữ items/total/page/limit; thêm summary={total,incomplete,completed,cancelled}, warehouses=[{id,code,name}], capturedAt. Summary và các kho lấy từ toàn bộ đơn được phép xem trước bộ lọc; total là số đơn phù hợp bộ lọc. completed=COMPLETED; cancelled=CANCELLED hoặc REJECTED; incomplete là các trạng thái còn lại (bao gồm PENDING_APPROVAL, APPROVED). Scope role/warehouse/record hiện hành được áp trước mọi nhánh thống kê/lọc. Không thay lệnh ghi, quyền hoặc tồn. FE mở danh sách trước, ẩn form tạo sau nút Tạo đơn, đánh STT xuyên trang và dùng createdAt thật từ DTO. Ngày lọc FE lấy trọn ngày giờ Việt Nam.

### UX trang riêng — 12/11/2026

Theo yêu cầu người dùng, FE chuyển tạo đơn sang `/transfers/create`; lưu thành công mở `/transfers/:id`. Danh sách không nhúng form. Trang tạo chia thông tin kho, hàng hóa và lý do, giữ payload/key khi retry chưa rõ kết quả; trang chi tiết có header/trạng thái, metadata và bảng dòng yêu cầu. Hiện hành 17/11: trang chi tiết duyệt yêu cầu và mở Đơn phiếu/Nhiệm vụ/Báo cáo; xuất tại form phiếu xuất, nhận tại /receipts, cất trên trang TO riêng và hoàn tất đủ lượng tự động như Main flow ở trên. Cập nhật 12/11: sửa/gửi lại TR ở /transfers/:id/edit qua PUT với expectedVersion; xem hợp đồng phạm vi mới bên dưới.

## Phạm vi hoàn thiện 12/11/2026

[Hợp đồng 20 UC hiện hành](../HIEUDT_WAREHOUSE_SCOPE.md) mô tả update/resubmit, reservation từ draft dispatch, hủy draft, bảng tiến độ, UC56 và nhận hỗn hợp/từng phần. Bổ sung PUT /:id (stock_transfer:update), POST /dispatches/:id/cancel (dispatch, key/version/reason), PUT /dispatches/:id (dispatch, key/version/lines[{lineId,qtyBase}], từ 30/11/2026 — xem bên dưới), POST /dispatches/:id/differences (update, key/version/reason/lines[{dispatchLineId,qtyBase}]), POST /differences/:id/review (approve_variance, key/version/decision/reason/receiptId khi APPROVE), POST /:id/close-partial (receive, key/version/reason) để dừng các đợt còn thiếu sau khi hàng đã nhận/cất đủ phần đã chuyển. Không có lệnh sửa số lượng đã POSTED.

## Read performance — 17 November 2026

See [BF03/BF04 performance contract](../TRANSFER_PERFORMANCE.md) for compact catalogues, batched availability, parallel authorized reads, destination mode=locations and verification limits. Write transaction checks remain unchanged.

## Transit loss and discrepancy resolution — 22 November 2026 (batch 1)

**Problem.** A discrepancy blocked completion of the request until it was "resolved", but no resolution path existed for goods lost in transit, so the request could stay open forever.

**Endpoint.** `POST /warehouse-transfers/:id/discrepancies/:discrepancyId/review` (permission `stock_transfer:review_difference`). Body:

| Field | Meaning |
|---|---|
| `idempotencyKey`, `expectedVersion` | As for every command |
| `decision` | `APPROVE`, `REJECT` or `REVISE` |
| `resolution` | `WRITE_OFF` (goods lost: reduce the in-transit stock) or `RECEIVED` (goods found: settle against a receipt); required with `APPROVE` |
| `liableParty` | `SOURCE_WAREHOUSE`, `CARRIER`, `DESTINATION_WAREHOUSE` or `UNKNOWN`; required with `WRITE_OFF` |
| `receiptId` | Required with `RECEIVED` |
| `reason` | Required with `REJECT` or `REVISE` |

**Behavior.**
- Only a discrepancy in `OPEN` can be reviewed. Statuses are now `OPEN`, `RESOLVED`, `REJECTED`, `RETURNED`; only `OPEN` blocks completion and close-partial. `REJECT`/`REVISE` no longer leave the transfer blocked.
- `WRITE_OFF` reduces the IN_TRANSIT balance, posts a `TRANSFER_LOSS` stock transaction, marks the item `WRITTEN_OFF` and stores `resolutionMode` and `liableParty` on the header.
- Written-off quantity counts as accounted for in `completionBlocker`, so a request with received + written-off = dispatched completes automatically; a request with no receipt at all can complete when a write-off exists.
- A proposal's "committed" quantity counts only `OPEN` discrepancies.

**Read DTO.** `lineProgress[].writtenOffQtyBase` is new and `lineProgress[].unresolved` counts only `OPEN` discrepancies. The detail response also carries `approvals[]` and `differences[]` (header `reportedAt`, `resolutionMode`, `liableParty`; items with product, lot, base unit and `details.resolutionStatus`; `resolutionEvents`).

**Data.** `stock_discrepancy_headers.header` gains optional `resolutionMode` and `liableParty`. No migration; old documents load unchanged.

**UI (Transfer detail).** The order and task dialogs show the status alert; the review reason is shown when the request is `REVISION_REQUIRED` or `REJECTED`, also on the edit page; the owner sees "N discrepancy records waiting for your decision"; receipt quality columns and a "written off" column are always shown; the discrepancy dialog lets the owner choose write-off (with liable party), settle with a receipt, reject, or ask for revision.

## Lot mixing protection on dispatch — 22 November 2026 (batch 2)

**Problem.** A request line without a fixed lot could be filled silently from several lots; tiles from different lots can differ in tone and size.

**Endpoint.** `POST /warehouse-transfers/:id/outbound-deliveries` accepts the new optional body field `acceptMixedLots` (boolean).

**Behavior.** After the lines are built, the server counts distinct lots per request line across this dispatch and all non-cancelled dispatches of the request. If a request line has no `lotId` and more than one lot, the call fails with a validation error naming the products unless `acceptMixedLots` is `true`. When accepted, the dispatch header stores `mixedLots: true` and `mixedLotAcceptedBy`. Lines with a fixed lot are unaffected.

**Data and read fields.** `transfer_dispatches.header` gains `mixedLots` (Boolean, default false) and `mixedLotAcceptedBy` (User ref). Both appear in the movement detail header fields. Transfer options `batches[]` also return `manufacturedOn`.

**UI (Transfer Goods Issue).** The allocator now prefers one lot that can cover the whole quantity (oldest lot first by manufacture date, else lot code); the user can choose a lot per line and a staging cell; a "Planned picking" table shows product, lot, bin and quantity; when several lots would be used an alert asks for explicit confirmation before sending `acceptMixedLots: true`.

## Per-line approval and stock check at review — 22 November 2026 (batch 3)

**Endpoint.** `POST /warehouse-transfers/:id/review` body gains optional `lines: [{ lineId, approvedQtyBase }]`.

**Behavior.**
- `lines` is allowed only with `decision: APPROVE`. A listed line is approved at `approvedQtyBase` (0 ≤ value ≤ requested quantity; 0 drops the line); unlisted lines keep the requested quantity. At least one line must stay above 0. Approval history stores each line's approved quantity (`outcome` `REJECT` for 0).
- `reason` is now optional for `APPROVE` (history stores "Duyệt" or "Duyệt, điều chỉnh số lượng một số dòng" when omitted) and still required for `REJECT` and `REVISE`.
- On `APPROVE` the server checks, inside the command transaction, that the approved quantity of every line does not exceed the free stock at the source warehouse (GOOD, store-owned, STORAGE bins, minus reservations, pending tasks and holds; only the fixed lot when the line has one). It fails with the product, lot and available quantity otherwise. **This is a check, not a reservation:** stock is still reserved when the dispatch is created.
- If the approved quantity is lower than the planned `sourceLocations`, bin quantities are trimmed in order so dispatch keeps working; emptied bins are removed.
- Completion compares against `approvedQtyBase`, so a line approved at 0 does not block completion.

**Read DTO.** `GET /warehouse-transfers/:id` returns, while the request is `PENDING_APPROVAL`, `APPROVED` or `REVISION_REQUIRED`, `stockCheck[]` per request line: `sourceFreeQtyBase`, `sourceLots[] { lotId, lotLabel, freeQtyBase }` and `destinationQtyBase` (GOOD store-owned stock in the destination's STORAGE bins). `header.neededOn` is now part of the detail read fields.

**UI.** The "Duyệt yêu cầu" card shows the needed-by date, a table with requested quantity, free source stock (red when short, per-lot breakdown when no lot is fixed), destination stock and an editable approved quantity. "Duyệt" no longer needs a note and is disabled while a quantity is invalid or exceeds free stock.

**Not changed.** Reserving stock at approval time is deliberately left out: reservations are bound to the dispatch lifecycle (consume, release, move), so holding stock earlier needs its own release path on cancel, revise and close.

## Execution: short pick, assignee, handover details, split receipt — 22 November 2026 (batch 4)

**Pick task assignee.** `POST /warehouse-transfers/documents/:id/internal-requirements` accepts optional `assigneeId` for a PICK task. The user must be active, assigned to the source warehouse and hold `stock_transfer:dispatch`; the task stores it in `header.assignedTo` (default: the creator). `POST /warehouse-transfers/tasks/:id/confirm` for a PICK task now accepts the dispatch creator **or** the assignee (previously the creator only). The task read DTO returns `header.assignedTo` and its `items`.

**Picker name — 26/11/2026.** The same body accepts optional `pickerName` (trimmed, 1–160 chars; PICK only, rejected for PUTAWAY). It is free text for whoever physically picks and hands over (may have no account) and is stored as `transfer_orders.header.pickerName`; it does not change `header.assignedTo` or who may confirm. The frontend now shows a text box "Người lấy hàng & bàn giao" instead of the staff select and sends `pickerName` (no longer `assigneeId`); `assigneeId` stays accepted for API compatibility. The transfer detail returns `header.pickerName` on tasks. Decision source: user request 26/11/2026.

**Handover details.** The confirm body gains optional `driverName` (≤160), `driverPhone` (≤30) and `note` (≤500) next to `recipientName` and `vehiclePlate`. They are stored on the handover header (`transfer_dispatches.handovers[].header`) and returned in the dispatch detail read fields.

**Short pick.** The PICK confirm body gains `pickedLines: [{ taskLineId, pickedQtyBase }]` and `shortReason` (required with `pickedLines`; both rejected for PUTAWAY).
- A line picked below its planned quantity releases the unpicked part of its reservation (`releasedQty`) and shrinks the task, requirement and dispatch line to the picked quantity; picked 0 removes the line from all three. At least one line must remain.
- The dispatch header stores `shortPickReason`. The posted dispatch, handover and draft receipt carry only the picked quantities.
- The request stays `APPROVED` with dispatched < approved, so another dispatch can supply the rest or the owner can close it partially.

**Bin (ô) re-allocation at pick — 26/11/2026.** The PICK confirm body also accepts `allocations: [{ requestLineId, sourceBalanceId, qtyBase }]` (max 200; `qtyBase` ≥ 0 exact decimal). It cannot be combined with `pickedLines` and is rejected for PUTAWAY.
- For every request line named, the list is the full replacement of that line's bins: an unlisted bin drops to 0. Request lines not named stay as planned. The total per request line may not exceed the planned total; a lower total is a short pick and needs `shortReason`.
- A reduced bin releases its reservation (`releasedQty`); an increased or new bin must be a valid STORAGE source of the same product/lot (verified batch, GOOD, STORE-owned, in the source warehouse, not under a stocktake lock) and is checked against free stock (own reservation excluded), locked with an `InventoryBalance.version` bump, and gets a new `StockReservation` owned by the task. Dispatch, requirement and task lines are resized, removed (0) or created (new bin, same staging/destination as the request line's other lines), so the posted dispatch, handover, draft receipt and stock movements follow the real split.
- `GET /warehouse-transfers/:id` adds `pickPlan` to each OPEN PICK task: `[{ requestLineId, productName, lotLabel, baseUnit, plannedQtyBase, rows: [{ taskLineId, sourceBalanceId, qtyBase }], bins: [{ sourceBalanceId, locationCode, availableQtyBase, lockedByStocktake }] }]`. `availableQtyBase` counts the task's own reservation back in. It is a selection aid; the confirm command rechecks inside its transaction.
- Frontend (`TransferPickConfirm.tsx`): per request line the keeper edits quantity per bin in the ordered unit (Thùng) or base unit (Viên), sees available stock and the running total; `pickError`/`pickBody` build the body. Decision source: user request 26/11/2026. Limitation: new bins are limited to those in `pickPlan.bins` (same lot, storage locations of the task warehouse).

**Split receipt.** No contract change: `POST /warehouse-transfers/dispatches/:id/receipts` already accepts several lines with the same `dispatchLineId`. The receiving form now uses this to record GOOD and DAMAGED quantities of one dispatch line in one receipt.

**Data.** `handover-header` gains optional `driverName`, `driverPhone`, `note`; `transfer_dispatches.header` gains `shortPickReason`. Additive, no migration.

**UI.**
- Transfer Goods Issue: creating the draft dispatch also creates the pick task in the same step (the transfer page keeps the "Tạo nhiệm vụ lấy hàng" button if that second call fails).
- Transfer detail, pick task: lines with "Theo lệnh" and "Lấy thực tế", a mandatory reason when short, and the handover fields recipient, plate, driver, phone and note.
- Receiving form (transfer): one row per dispatch line with good quantity and location, plus optional damaged quantity, quarantine location and reason; good + damaged may not exceed the remaining quantity.
- Transfer detail header: a "Nhận hàng" button opens the receiving form for the dispatch that still has goods in transit.
- The assignee field has an API only; there is no picker in the UI yet.

## Pick assignee picker, destination-initiated requests, stop-forward — 22 November 2026 (batch 5)

**Pick assignee (completes batch 4).**
- `GET /warehouse-transfers/pick-assignees?warehouseId=` (permission `stock_transfer:dispatch`, access to that warehouse) returns `[{ id, fullName }]`: active users of the warehouse with role `WAREHOUSE` and `stock_transfer:dispatch`.
- When `assigneeId` is omitted on a PICK requirement: a warehouse-role creator keeps the task; for any other creator (for example the owner) the task goes to the warehouse keeper of the source warehouse **if there is exactly one**, else to the creator.
- UI: both the Transfer Goods Issue form and the transfer page show "Người lấy hàng & bàn giao" with the default "thủ kho của kho nguồn".

**Destination-initiated requests.**
- `POST /warehouse-transfers`, `PUT /warehouse-transfers/:id` and `POST /warehouse-transfers/:id/cancel` accept a user who can access the source **or** the destination warehouse (previously the source only). Approval, dispatch, receipt and completion are unchanged.
- `GET /warehouse-transfers/options?warehouseId=` no longer requires warehouse access for users holding `stock_transfer:create`, so a destination can see source stock when asking for goods. Other users still need access to the warehouse.
- UI (changed 01/12/2026, user decisions): the request form has no "Chiều yêu cầu" select, and "Kho nguồn" lists only the warehouses the user is in charge of (`sourceWarehouseIds` from the options); "Kho đích" lists any other warehouse. Creating a request that asks another warehouse for goods is therefore no longer offered in the UI. Editing an older request whose source is not the user's still shows that source (the field is locked while editing). The API contract is unchanged: `POST /warehouse-transfers` still accepts a destination-side creator.

**Stop forwarding.** `POST /warehouse-transfers/:id/close-partial` is allowed for the receiving warehouse (`stock_transfer:receive`), the shipping warehouse (`stock_transfer:dispatch`) or the owner; before it required the receiving warehouse. All existing preconditions are unchanged (nothing in transit, no open discrepancy, receipts or a write-off present, a real shortfall).

**UI.** The transfer page shows "Bước tiếp theo" with who performs it (approver, picker at the source, receiver at the destination, owner for discrepancies); every quantity is shown in base units with the pack unit in brackets (for example `120 Viên (10 Thùng)`); the stop button also appears for the shipping warehouse.

**Cleanup.** The unused mock transfer screens (`features/transfers/list`, `features/transfers/detail`) and `transfersStore.ts` were removed; `features/transfers/types.ts` stays because the dashboard and `mockStore` use it.

Yêu cầu chuyển kho dùng `workflowStatus` và tiến độ thực xuất/nhận theo từng dòng. Đợt 1 bỏ `header.executionStatus`. Phân bổ `items[].sourceLocations[]` vẫn cho phép tổng nhỏ hơn lượng yêu cầu.

## Lưu theo ô kệ ngày 05/12/2026

**07/12/2026 — cảnh báo thiếu khoảng nâng.** Thân lệnh xác nhận PUTAWAY nhận thêm `acceptedRackFit` (64 ký tự hex, tùy chọn). Lần gửi đầu không có token. Nếu một ô đích chỉ thiếu khoảng nâng, API trả 400 `RACK_FIT_WARNING` với token và chi tiết từng ô, không ghi tồn. Gửi lại với token đó để cất. Điều kiện thay đổi thì token không còn khớp và API trả cảnh báo mới (`changed: true`). Quy tắc đầy đủ: [cảnh báo thiếu khoảng nâng](../RACK_STORAGE.md#cảnh-báo-thiếu-khoảng-nâng-khi-cất-hàng-bf04--07122026).

Ô kệ có địa chỉ kho/kệ/tầng/ô ngang và chứa tối đa một pallet của một lô (quy tắc một lô bị thay thế ngày 09/12/2026: ô chứa nhiều mã hàng và nhiều lô trong sức chứa thể tích). Chiều cao sử dụng lấy từ tầng sau khi trừ khoảng nâng. Quy cách lô và số đo thực tế xác định kích thước cả khối gồm đế. [Quy cách và cách chuyển đổi](../RACK_STORAGE.md).

## Shared put-away queue (8 December 2026)

GET /warehouse-transfers/tasks lists scoped purchase and transfer tasks. Transfer confirmation retains the existing BF04 completion rules. See [Goods receipts](../GOODS_RECEIPTS.md) for the queue contract.

## Owner decisions before dispatch (8 December 2026)

The transfer list includes requested product names, creator and whether a non-cancelled dispatch exists. An authorized reviewer other than the creator can approve the requested quantities, adjust them within the existing stock limits, or reject with a reason. The owner with stock_transfer:approve can edit or cancel another user's pending, returned or approved request until a non-cancelled dispatch exists. Edits return the request to pending approval and preserve its approval history. Cancellation requires a reason. The creator's existing update and cancel rules still apply. Commands recheck warehouse access, version and dispatch state in the transaction.
