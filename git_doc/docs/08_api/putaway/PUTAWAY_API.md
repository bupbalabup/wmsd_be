# Put-away API (module `src/modules/putaway`)

12/12/2026 — The inter-warehouse transfer (BF04) was removed from the project at the user's request (single warehouse only). Purchase put-away stays as its own module, mounted at `/api/putaway`, so it can be reused. The BF04 code lives on the backup branch `backup/warehouse-transfer-bf04` (backend and frontend repositories); the old contract is kept as history in [99_lich_su/transfers_BF04](../../99_lich_su/transfers_BF04/BF04_API.md).

From 14 December 2026 all Warehouse Staff assigned to the receiving warehouse can open, find, plan and confirm its put-away tasks. A colleague may finish a partial placement. The task endpoints check both `stock_transfer:read` and `stock_transfer:receive` and enforce warehouse scope. Commands still check the document state, expected version and idempotency key.

New `PUTAWAY` tasks omit `header.assignedTo`. A stored assignee on an earlier task does not restrict execution. `createdBy` identifies the creator, each placement records its actor and `header.confirmedBy` identifies whoever completed the last placement. An open put-away does not block changes to the creator's warehouse access. Other transfer order kinds keep their assignment rules.

## Routes

| Route | Permission | Purpose |
| --- | --- | --- |
| `POST /api/putaway/documents/:id/internal-requirements` | `stock_transfer:read` + `stock_transfer:receive` | Open (or return) the internal requirement and PUTAWAY transfer order of a posted purchase receipt. Body `{ idempotencyKey, expectedVersion }`. |
| `GET /api/putaway/tasks` | `stock_transfer:read` + `stock_transfer:receive` | List put-away tasks (`status`, `page`, `q` for receipt number or product SKU). |
| `GET /api/putaway/tasks/:id` | `stock_transfer:read` + `stock_transfer:receive` | Task detail with lines, placements and `destinationReservations[]`. |
| `GET /api/putaway/tasks/:id/putaway-suggestions` | `stock_transfer:read` + `stock_transfer:receive` | Read-only location suggestions. |
| `GET /api/putaway/tasks/:id/activity` | `stock_transfer:read` + `stock_transfer:receive` | Activity history, newest first. |
| `GET /api/putaway/locations?warehouseId=` | `stock_transfer:read` | Storage locations of a warehouse for the picker (rack occupancy, stocktake locks). |
| `POST /api/putaway/tasks/:id/destination-reservations` | `stock_transfer:read` + `stock_transfer:receive` | Hold destination space after the plan is confirmed. |
| `POST /api/putaway/tasks/:id/destination-reservations/:reservationId/release` | `stock_transfer:read` + `stock_transfer:receive` | Release one reservation with a reason. |
| `POST /api/putaway/tasks/:id/confirm` | `stock_transfer:read` + `stock_transfer:receive` | Confirm placement and post stock (one or several partial confirmations). |

Posted PURCHASE and current CUSTOMER_RETURN receipts feed put-away. Customer returns open their task automatically on receipt posting. Manual requirement creation remains purchase-only. Customer put-away uses GOOD receipt lines, records CUSTOMER_RETURN_PUTAWAY movements and tracks remaining quantities by source line. Receipt details expose putawayTaskId and putawayStatus for navigation. The former inter-warehouse requestId is null.

## Giữ chỗ ô đích cho lệnh cất hàng — 09/12/2026 (Phase 5E)

Nguồn: chỉ thị Phase 5 của người dùng ngày 09/12/2026. Giữ chỗ chỉ tạo khi nhân viên kho xác nhận kế hoạch; gợi ý vị trí vẫn chỉ đọc.

**`POST /api/putaway/tasks/:id/destination-reservations`** (quyền `stock_transfer:read` + `stock_transfer:receive`, đúng kho): `{ idempotencyKey, expectedVersion, destinations: [{ receiptLineId, locationId, qtyBase }] }`. Chỉ TO PUTAWAY đang OPEN hoặc PARTIAL.

- Thay toàn bộ giữ chỗ ACTIVE của TO: giữ chỗ cũ chuyển `RELEASED` (`REPLANNED`), giữ chỗ mới `ACTIVE` hết hạn sau `DESTINATION_RESERVATION_TTL_MINUTES` (mặc định 30 phút). Danh sách rỗng chỉ giải phóng (`CANCELLED`).
- Máy chủ kiểm lại: tổng mỗi dòng không vượt lượng còn chờ cất (tính từ sổ kho), số nguyên với sản phẩm đếm nguyên, ô STORAGE cùng kho, hoạt động, không khóa kiểm kê, đã cấu hình kệ; một đơn vị lọt kích thước ô; thể tích đang dùng + lệnh khác đã giữ + lượng giữ ≤ sức chứa, nếu không thì 400 `DESTINATION_SPACE_INSUFFICIENT` (`details`: capacityVolumeMm3, occupiedVolumeMm3, reservedVolumeMm3, requestedVolumeMm3, projectedVolumeMm3); tải trọng như khi ghi tồn (`BIN_LOAD_EXCEEDED` / `WEIGHT_NOT_CONFIGURED`).
- Đồng thời: `guardLocations` tăng `operationVersion` của mọi ô liên quan trong cùng giao dịch, nên hai lệnh giữ cùng một ô chạy tuần tự (xung đột ghi thì giao dịch tự chạy lại và thấy giữ chỗ của lệnh kia). Idempotency: cùng `idempotencyKey` và thân lệnh trả kết quả gốc; `expectedVersion` cũ trả 409.

**Bỏ một giữ chỗ (09/12/2026):** `POST /api/putaway/tasks/:id/destination-reservations/:reservationId/release` (cùng quyền như giữ chỗ) `{ idempotencyKey, expectedVersion, reasonCode, note? }`, `reasonCode` ∈ `PLAN_CHANGED`, `LOCATION_UNAVAILABLE`, `GOODS_NOT_READY`, `OTHER` (`OTHER` bắt buộc `note`, tối đa 500 ký tự). Lệnh `RELEASE_PUTAWAY_RESERVATION`:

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
- Từ 14/12/2026, cả giữ chỗ và xác nhận cất hàng đều kiểm [kích thước một đơn vị](../RACK_STORAGE.md) cho từng dòng tại ô đích. Ô quá nhỏ trả HTTP 400 `DIMENSION_MISMATCH`. Thiếu số đo trả `DIMENSIONS_MISSING`. Không thể dùng `acceptedRackFit` để bỏ qua. FE cũng khóa ô không phù hợp khi chưa tải được gợi ý.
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

