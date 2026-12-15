# BF03 — Relocate within one warehouse

Các endpoint đi qua Route → Controller → Service → Model. Controller gọi trực tiếp service cho cả thao tác đọc, tạo, sửa, hủy và xác nhận.

Base path: `/api/location-movements`.  All responses retain the project envelope
`{ success, message, data }`.  This is a native `transfer_orders` document with
`header.taskKind = RELOCATE`; it does not create a transfer request or require a
separate approval.

## Read DTO names — 11/11/2026

The detail response includes the warehouse, current source, current target and lot. Each entry of `transactions[].movements[]` includes its actual `toLocation` with `id`, `code` and `name`. The API resolves it from the posted destination balance and holding point within the order's warehouse. An unavailable reference returns `null`. Activity snapshots keep the codes recorded at the time of each command.

FE explicitly labels BF03 as movement between locations within one warehouse. Warehouse code/name appears in list/detail; each line and confirmation displays source/destination location code/name and manufacturer lot. Editing uses a separate fromLocationId field so showing a readable location code does not corrupt select values. Missing catalogue rows show descriptive Vietnamese text, never a raw ObjectID.

## Contract

Read payload optimization (17/11/2026): `GET /` accepts optional `view=summary|full`, default `full`. FE tables request summary (identity, number, status, date and warehouse labels/IDs; no lines/version); Excel retains full line quantities/units/snapshots. Detail/options/ledger use explicit field projections, preserving command versions, carton factors and warehouse scope. Full read DTOs exclude unused persistence metadata. See [read performance and field contract](../../99_lich_su/transfers_BF04/TRANSFER_PERFORMANCE.md).

| Endpoint | Permission | Purpose |
| --- | --- | --- |
| `GET /` | `stock_relocation:read` | List RELOCATE orders inside the caller's warehouse scope. |
| `GET /options?warehouseId=` | `stock_relocation:create` | Selection data: accessible warehouses, active locations, balances, lots and products. From 11/12/2026 each balance has `committedQtyBase`: base quantity already planned by open warehouse tasks (OPEN, DRAFT, PARTIAL, minus what they moved) plus sales holds pinned by a direct goods issue, as `relocationItems` counts it (`location-movement-committed.js`, one query per collection). The form uses it to say a location is "đang được giữ chỗ". |
| `POST /` | `stock_relocation:create` | Create an `OPEN` order. |
| `GET /:id` | `stock_relocation:read` | Read order and committed stock transactions. |
| `GET /destination-suggestions` | `stock_relocation:create` | 11/12/2026 (user request "làm gợi ý giống bên cất hàng"): read-only destination recommendation for the form. Query `warehouseId`, `balanceIds` (comma list, 1–100 source balances of that warehouse; otherwise 404). Returns `{ warehouseId, generatedAt, advisory: true, weightEnforcement, locationLoads[{ locationId, load }], lines[] }`; each line `{ balanceId, productId, lotId, sourceLocationId, baseUnit, unitWeightKg, quantityBase, reason?, candidates[], unavailable[], dimensionMismatchCount }` with the same candidate/unavailable shape and ranking as BF04 `putaway-suggestions` (shared `transfers/bin-candidates.js`). Only STORAGE bins are ranked; the source location is never listed. Nothing is reserved; create/confirm check again. Code: `location-movement-suggestions.js`. |
| `GET /:id/activity` | `stock_relocation:read` | 11/12/2026 (user request "thêm cả phần lịch sử hoạt động"): activity history, newest first. Returns `{ id, events[] }`; each event `{ id, action, at, actor: { id, name, username, roleCode, roleName } \| null, result, reason, statusAfter, lines: [{ lineId, qtyBase, toLocationCode? }] }`. `action` is the audited command on the order: `CREATE_RELOCATION`, `EDIT_RELOCATION`, `CONFIRM_RELOCATION` (one entry per allocation with the destination code captured on confirmation, falling back to transaction quantities for older events), `CANCEL_RELOCATION` (reason). Refused attempts appear with `result` REJECTED/FAILED when audited. An order without a CREATE audit gets a `created` event from `createdBy`/`createdAt`. Read only; warehouse scope applies. Code: `location-movement-activity.js`. From 11/12/2026 (user request "phải xem được snapshot trước và sau") each event also has `versionBefore`, `versionAfter`, `hasSnapshot`, `before`, `after`: the whole order `{ version, status, reason, cancelReason, warehouseCode, warehouseName, lines[{ lineId, sourceBalanceId, sku, productName, lotLabel, fromLocationCode, toLocationCode, qtyBase, enteredQty, enteredUnit, qualityCode, ownerType, baseUnit, piecesPerCarton, packagingState, movedQtyBase }] }` (warehouse, entered quantity, quality and owner added the same day; absent in the first stored data) kept by the command's audit (`audit_logs.changes[]` entry `field: 'snapshot'`, written by `location-movement-snapshot.js` in create, edit, confirm and cancel). `before` is null for a create; both are null (`hasSnapshot: false`) for events recorded earlier. |
| `PATCH /:id` | `stock_relocation:create` | Creator replaces reason/lines while the order is `OPEN`. |
| `POST /:id/confirm` | `stock_relocation:confirm` | Warehouse Staff assigned to the warehouse can split a line across distinct destinations in one trip and reroute an unfinished line in `PARTIAL`. |
| `POST /:id/cancel` | `stock_relocation:create` | Creator cancels the untransferred remainder of an OPEN/PARTIAL order. |

Permissions are loaded from the authenticated role; do not rely on a hard-coded
frontend role name.  Warehouse access is still checked on every command.

## FE table workflow — user decision 11/11/2026

Select warehouse, then source location. Search the table by product name, SKU or manufacturer lot. Select individual balances, enter a positive whole number of cartons/pieces, and choose one destination location. The whole-location action selects every eligible row at the source, including rows hidden by search; it resets the search so all selected lines are visible. Source and destination must differ. One command is limited to 100 rows; oversized selections are rejected without silently truncating. The table retains separate lot, quality and owner rows. Active UOMs and current lot-specific carton conversions come from the server; no assumed BOX conversion is invented by FE. Network/5xx retries retain the original full payload and idempotency key.

### Source packaging breakdown — 17 November 2026

User selected the display-only scope: show actual sealed-carton counts, base units inside existing open cartons and loose base units from current packaging portions. BF03 options additionally project `packagingPortions.sealedPackCount` and `packagingPortions.quantityBase` alongside the existing `packagingState`, with no additional database query. Other option endpoints keep their previous projection.

The source table's existing “Tồn tại vị trí” cell retains the total and carton factor, then displays “Hộp nguyên”, “Trong hộp mở” and “Hàng rời”. The frontend sums stored sealed pack counts and OPEN/LOOSE base quantities exactly, independently of current conversion factors. It uses each product's base-unit label. It does not infer how many physical open cartons exist or treat total quantity divided by carton size as sealed cartons. Missing, unknown or inconsistent packaging (including portion totals not matching the balance) displays “Chưa đủ dữ liệu đóng gói”; known absent categories show zero. This is a source-stock breakdown, not an allocation of the quantity entered for transfer.

This dated display-only change did not alter schema or commands. The subsequent mixed-entry decision below adds an explicit LOOSE split; automatic carton opening remains prohibited.

### Mixed sealed cartons and loose pieces — 18 November 2026

User requested optional entry such as 10 cartons plus 1 loose piece, with the loose input on line 2. In “Đơn vị chuyển”, choose “Hộp nguyên + viên rời”. The quantity cell stacks sealed cartons above loose base units and shows their exact total. Both components are whole nonnegative numbers; at least one must be positive. Limits use the stored sealed-carton count and existing LOOSE quantity separately. OPEN quantities are displayed but are not included in this option; insufficient loose stock never causes a carton to be opened.

Create/edit lines accept optional `packagingState: SEALED|LOOSE`, persisted as `items[].details.packagingState` on the existing WAREHOUSE_TASK line. A mixed UI row expands into up to two positive base-unit lines with the same source/destination. For 4 pieces/carton, 10 cartons + 1 loose piece sends SEALED `enteredQty="40"` and LOOSE `enteredQty="1"`, both with `enteredUnit="PIECE"`. Zero components are omitted. One source/destination may contain one line per category; duplicate categories or mixing an untyped line with typed lines are rejected. The limit remains 100 expanded API lines.

Create/edit simulates consumption only within the requested packaging category; confirmation enforces it again on live stock. SEALED must remain whole cartons. Explicit LOOSE lines may split an existing loose portion only with a known positive measured volume or conservative volume bound. Both resulting fragments retain a conservative bound from the original portion (including extra occupied volume), without inventing a measured volume or distributing it proportionally. Capacity can therefore conservatively reject a tight destination. Unknown-volume fragments remain blocked. OPEN portions and generic lines retain their previous whole-portion behavior.

Each category has its own stable item ID and independent planned/actual/remaining quantities. Details, confirmation and history label “Hộp nguyên” / “Hàng rời”. Editing before the first trip reconstructs one mixed form row and preserves IDs for unchanged category/source/destination. Partial confirmations may transfer either or both parts; retries retain their exact payload/key. Existing permission, warehouse, version, locks, reservation, quantity and capacity guards remain authoritative. For source 15 cartons × 4 + 2 loose pieces, completing 10 cartons + 1 loose leaves 5 sealed cartons + 1 loose piece.

Deploy FE and BE together. The field is optional with no default, collection, index, relationship change or backfill. Historical tasks without the field retain their previous behavior; no stock is moved by saving the plan. Tests cover mixed create/edit, per-category caps, loose splitting, partial posting, retry and total-stock conservation on an isolated localhost database.

## Purchase receipt shortcut

The purchase receipt detail links to `/location-moves/create` for users with `stock_relocation:create` when the receipt allows relocation. The link passes `warehouseId`, `fromLocationId`, comma-separated `balanceIds`, and `reason`. It uses the first receiving location with a linked GOOD balance. For other locations, select the source separately.

The editor prefills available balances at the source. One balance can cover several receipts of the same lot, quality and owner. Choose the intended total before saving. Staff in the same warehouse can confirm it over several trips on this order.

## Create or edit

`POST /` body (use the same line structure for `PATCH /:id`, plus
`expectedVersion` and without `warehouseId`):

```json
{
  "idempotencyKey": "relocate-001",
  "warehouseId": "<warehouseId>",
  "reason": "Move verified lot to a new bin",
  "lines": [{
    "sourceBalanceId": "<balanceId>",
    "sourceBalanceVersion": 3,
    "toLocationId": "<destinationLocationId>",
    "enteredUnit": "PIECE",
    "enteredQty": "12"
  }]
}
```

The API derives product, lot, quality, owner and exact base quantity from the
live balance.  It requires an active product and verified lot, a current source
balance version, different active locations in the same warehouse, available
quantity after other open tasks, and capacity at confirmation.  Quantities are
positive integer strings for cartons/pieces, never JavaScript numbers or fractional quantities. The service also verifies integer base quantities and simulates packaging splits while creating/editing: sealed cartons remain whole, and measured loose/open portions move whole unless an explicit LOOSE line requests the bounded split described above. Confirmation still checks the live stock and packaging again.

Stock reserved by a direct issue stays at its source balance. Create and edit reject a relocation plan that uses that quantity, and confirmation checks the same restriction against live stock. Use the [issue source change](../GOODS_ISSUES.md#issue-drafts-from-simple-orders) to move the lock to another eligible balance before planning the relocation.

## Partial confirmation and multiple destinations — 14/12/2026

A warehouse staff member enters quantities and destinations in the progress table on the order page. Use **+** on the last row to add a destination and the trash button to remove an optional allocation. Each row can use a different entry unit when the lot has a conversion factor. The client preserves the exact quantity in base units and the original packaging state. Changing the entry unit cannot open sealed packages. Blank and zero amounts are omitted.

**Xác nhận chuyển** submits all positive quantities in one request from the table. “Đã chuyển” shows posted quantities by destination. “Còn lại” previews the amount left at the source after this trip. Confirmation, capacity errors and the reason for cancelling the outstanding quantity appear inline.

A request includes 1–100 allocations. Each `lineId` can occur more than once if every allocation for that line has a different destination. Omitting `toLocationId` selects the line's current target. The server checks uniqueness after resolving this default. Quantities must be positive integer strings in base units. Their sum per line cannot exceed its plan less previous RELOCATE movements. Sealed cartons stay whole. Only explicit LOOSE lines may split loose portions as described above.

In `OPEN`, include the planned destination for each line being moved. Use `PATCH` to replace that destination before the first trip. A trip that completes the plan sets `CONFIRMED`. Otherwise the order becomes `PARTIAL` and all unfinished lines can change destinations. The first destination submitted for each participating line in a partial order becomes its next default. The plan quantity, line ID and earlier transactions stay intact.

For a plan of 20 loose pieces to A, one `POST /:id/confirm` can move eight to A and seven to B. Five pieces stay at the source, committed to the order.

```json
{
  "idempotencyKey": "trip-001",
  "expectedVersion": 1,
  "lines": [
    { "lineId": "<item id>", "actualQtyBase": "8" },
    { "lineId": "<item id>", "actualQtyBase": "7", "toLocationId": "<location B id>" }
  ]
}
```

With the new version, another staff member in the same warehouse can send the remaining five to B.

```json
{"idempotencyKey":"trip-002","expectedVersion":2,"lines":[{"lineId":"<item id>","actualQtyBase":"5","toLocationId":"<location B id>"}]}
```

The two trips leave eight pieces at A and twelve at B. Each confirmation stores actual destinations and quantities in the audit snapshot's `after.confirmedMoves`. Activity returns them in `events[].lines`. Earlier events fall back to transaction quantities and may lack the destination code.

Create, edit and confirmation validate an active destination in the same warehouse, distinct from the source. For storage bins each product must fit individually under the [dimension rules](../RACK_STORAGE.md). A trip preserves eligible reservations and total warehouse stock. The transaction checks source identity, version, locks, packaging, load and aggregate capacity. An invalid line rolls back the entire trip including any destination changes. Each successful trip writes a stock transaction and audit entry, then advances the version.

If the contents of any destination after the trip plus active reservations by other putaway tasks exceed the bin volume, the server returns HTTP 400 `DESTINATION_SPACE_INSUFFICIENT`. The entire trip rolls back. Earlier trips remain posted. Reduce the quantity, split it between bins or choose a different destination. There is no volume override.

Source balance version snapshots advance for this command's own mutations only;
an already stale snapshot is not silently refreshed. This includes multiple plan
lines sharing a balance and a balance receiving another selected line's stock.
External intervening stock changes still require an unchanged OPEN order to be
edited, or cancellation/recreation of a PARTIAL remainder. Since 15 December 2026, any active Warehouse Staff member with warehouse access and `stock_relocation:confirm` can confirm an OPEN or PARTIAL order. The Store Owner may still confirm orders they created. Only the original creator with current access can edit or cancel. Each trip records the actual actor. The original `createdBy` and `header.assignedTo` do not transfer to a colleague. Every transaction is versioned;
concurrent confirmations cannot exceed the plan. A timeout retry must reuse the
exact key/version/body, which returns the original result without another move.

Editing is allowed only before the first trip (OPEN). Cancel accepts
`{idempotencyKey,expectedVersion,reason}` in OPEN/PARTIAL and sets CANCELLED,
releasing the remaining pending-task headroom without moving/reversing stock.
Previously transferred quantities/history remain. CONFIRMED cannot be cancelled.
The UI labels the untransferred part of a cancelled order as “Đã hủy”.

GET detail retains every committed transaction with quantities, time and
performedByName (current scoped User display lookup). Actual and remaining values
are derived exactly from the ledger. Header confirmedBy/At is set only on full
completion; stockTransactionId points to the latest trip for compatibility, not
the complete history. No schema/collection/index or backfill is needed. Old
CONFIRMED documents and their original ledger remain valid.

## Errors and verification

- `400`: invalid body, stale location/balance conditions or unusable stock.
- `403`: missing permission or a command not allowed for the actor.
- `404`: unavailable/out-of-scope order.
- `409`: stale document/balance or idempotency payload conflict.

The BF03 HTTP cases in `test/sales-order-simple.integration.test.js` exercise purchase putaway followed by relocation, separate destination histories, a multi-lot rollback, the remaining commitment, creator checks, retry, cancellation and rejection of oversized items and excess aggregate volume.

## Danh sách chuyển vị trí — 12/11/2026

Theo yêu cầu thiết kế UX của người dùng: GET `/api/location-movements` bổ sung `from`/`to` (ISO có múi giờ, bao gồm hai đầu), `sortBy=createdAt|documentNo|workflowStatus|warehouse|destinationWarehouse`, `sortOrder=asc|desc`. Giữ `q` (tìm mã đơn literal, không phân biệt hoa thường), `warehouseId`, `status`, page/limit (tối đa 100). `destinationWarehouse` trên BF03 tương đương kho hiện tại. Khoảng ngày đảo và khóa sort ngoài danh sách bị từ chối.

Response data giữ items/total/page/limit và thêm summary={total,incomplete,completed,cancelled}, warehouses=[{id,code,name}], capturedAt. Summary và danh sách kho được suy từ toàn bộ đơn trong phạm vi được xem, trước các bộ lọc; total là số đơn phù hợp bộ lọc. BF03 incomplete=OPEN+PARTIAL, completed=CONFIRMED, cancelled=CANCELLED; không đổi vòng đời/hiệu ứng tồn. Sắp xếp kho theo tên, đồng hạng theo _id để phân trang ổn định. FE hiển thị STT theo trang, “Mã đơn”, thống kê tổng quan và form tạo thu gọn. Ngày FE lấy trọn ngày Asia/Ho_Chi_Minh. Không tải toàn bộ hồ sơ về client để thống kê.

### UX trang riêng — 12/11/2026

Quyết định người dùng thay việc mở form trong danh sách: FE dùng `/location-moves/create`, `/location-moves/:id`, `/location-moves/:id/edit` cho tạo/xem/cập nhật. Header có đường dẫn quay lại, mã đơn, trạng thái; thông tin chung và hàng hóa được nhóm riêng. Trang edit kiểm create permission, người tạo và OPEN; backend vẫn kiểm lại khi ghi. Lưu thành công chuyển về chi tiết và tải lại dữ liệu. Không đổi API hoặc vòng đời.

## Open follow-up — inactive products (30 November 2026)

Goods of an issued PO are now received after the product is switched off, but BF03 (`relocationItems`) still refuses inactive products, so that stock cannot be put away. For the location-movements owner to decide.

## Read performance — 17 November 2026

See [BF03/BF04 performance contract (history)](../../99_lich_su/transfers_BF04/TRANSFER_PERFORMANCE.md) for compact catalogues, batched availability, parallel authorized reads, destination mode=locations and verification limits. Write transaction checks remain unchanged.

## Storage bins — 14/12/2026

One bin can hold different products and lots. Check each product's edges against the bin dimensions and add the volumes of all balances. See [storage capacity](../RACK_STORAGE.md).
