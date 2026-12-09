# Sales orders

The [HieuDT contract](../HIEUDT_ITERATIONS_NATIVE.md) covers orders using legacy execution, including remainder edits, WIR/OD, picking and permissions.

The web app uses `/orders` for sales orders. It hides and blocks the retired `/sales-delivery`, `/delivery-schedules` and `/delivery-orders` screens and their child URLs. The legacy API contracts continue to apply to their existing callers.

Customer returns can include several goods issues from one purchase request and warehouse. See the [return source contract](../RETURN_WORKFLOWS_NATIVE.md#purchase-request-and-goods-issue-links).

Implemented routes (authenticated):

| UC | Method / path | Permission |
| --- | --- | --- |
| UC-47 | POST /api/sales-orders | sales_order:create |
| UC-47 | GET /api/sales-orders/options/products?q=… | sales_order:create |
| UC-47 | GET /api/sales-orders/options/products/:productId | sales_order:create |
| UC-47 | POST /api/sales-orders/availability | sales_order:create |
| UC-47 evidence | POST /api/sales-orders/source-evidence | sales_order:create |
| UC-45 | GET /api/sales-orders | sales_order:read |
| UC-46 | GET /api/sales-orders/:id | sales_order:read |
| UC-46 evidence | GET /api/sales-orders/:id/evidence/:evidenceId | sales_order:read, source scope |
| UC-48 | PUT /api/sales-orders/:id or POST /api/sales-orders/:id/update | sales_order:update |
| | POST /api/sales-orders/:id/confirm | sales_order:update |
| | POST /api/sales-orders/:id/reopen | sales_order:update |
| | POST /api/sales-orders/:id/cancel | sales_order:cancel |
| UC-49 | GET /api/outbound-deliveries | outbound_delivery:read |
| UC-50 | GET /api/outbound-deliveries/:id | outbound_delivery:read |

## Draft orders

`POST /api/sales-orders` creates a `DRAFT` with `header.flow = SIMPLE`. The order and its internal `PAPER` reference with empty `items` commit together. Saving a draft creates no delivery schedule, stock reservation or stock movement.

| Body field | Type and constraints | Required |
| --- | --- | --- |
| `idempotencyKey` | String, 1–70 characters | Yes |
| `customerName` | String, 1–160 characters | Yes |
| `customerPhone` | String, up to 30 characters | No |
| `deliveryAddress` | String, up to 500 characters | No |
| `neededOn` | Calendar date string in `YYYY-MM-DD`, stored at midnight in Vietnam | Yes |
| `note` | String, up to 2000 characters | No |
| `lines` | Array of 1–100 lines, one per product | Yes |
| `lines[].productId` | ObjectId string for an active product | Yes |
| `lines[].enteredUnit` | UOM code, 1–60 characters | Yes |
| `lines[].enteredQty` | Positive decimal string, up to six decimal places | Yes |
| `expectedVersion` | Positive integer | Update only |
| `lines[].id` | ObjectId string for an existing line on this order | Optional on update |

Use the same body for either update URL. The creator can replace the header and lines while the order is in `DRAFT`. Omitting an optional text field clears it on update. A line with an existing `id` retains that ID. A line without an ID is added, and omitted lines are removed. An unchanged delivery date can be in the past. A new or changed date must be today or later in Vietnam.

The draft uses the same [unit conversion rules as purchasing](../CONVERSIONS.md). Carton quantities must be integers. Keeping the product and UOM retains the stored factor when the quantity changes. Changing the UOM resolves the current factor. The payload rejects extra fields, including lot, price and schedule data. The model stores `0` in required financial fields and `VND` as the currency placeholder.

Writes return `{ id, version, workflowStatus, operationId, resultRefs, replayed }`. Creation returns 201. Update and identical retries return 200. Send the same key and body to recover a receipt after a timeout. Reusing a key with a different body or editing a stale version returns 409. An order outside the editor's scope returns 404. Validation and invalid draft states return 400. Request shape errors include `fieldErrors` with paths such as `body.lines.0.enteredQty`.

Product search takes a trimmed `q` of 1–200 characters and returns up to 20 active products by SKU, name or dimensions. The detail route returns the selected product's available UOM options, including `basePerUnit` and `isCarton`, or 404 if the product is unavailable. Both routes use the same data as the [replenishment form](../REPLENISHMENT_COVERAGE.md) and work without a warehouse assignment.

The `/orders/create` form submits the draft payload documented above.

## Availability and reservations

`POST /api/sales-orders/availability` accepts `{ lines }` with 1–100 rows using the draft line fields `productId`, `enteredUnit` and `enteredQty`. It uses the same conversion as draft creation. Repeated products are grouped by summing their base quantities. The first row for that product supplies the unit for displaying its combined shortage.

Each row in `data` has `productId` and the decimal strings `orderedBase`, `availableBase`, `shortageBase` and `shortageInEnteredUnit`. The last value rounds up to whole cartons for a carton UOM and is rounded to at most six decimal places for other UOMs. Use `shortageBase` as the source quantity when opening the purchase request form.

Availability includes active, pickable `STORAGE` locations of all active warehouses, including for a Sales user without warehouse assignments. Only positive free `GOOD` store-owned stock of verified lots and active products qualifies. Existing reservations, unreserved pending transfers, defect holds and locked stocktake locations reduce sellable stock. Goods in `RECEIVING` become available for sale when put away in an eligible location. `/inventory` also reports zero availability for a locked stocktake position. Compare its totals with this route over qualifying `STORAGE` stock.

| Command | Allowed state | New state | Effect |
| --- | --- | --- | --- |
| `confirm` | `DRAFT` | `CONFIRMED` | Uses saved `qtyBase`. Reserves every line in one transaction and sets `confirmedAt` and `confirmedBy`. |
| `reopen` | `CONFIRMED` | `DRAFT` | Requires no active goods issue. Releases all remaining reservations, including fragments relocated to other storage locations, and clears confirmation metadata. |
| `cancel` | `DRAFT`, `CONFIRMED` | `CANCELLED` | Requires no active goods issue for a confirmed order. Releases reservations if confirmed. Records `cancelledAt`, `cancelledBy` and `cancelReason`. |

All three commands use a positive integer `expectedVersion` and a string `idempotencyKey` of 1–70 characters. Cancellation also requires a nonblank `reason` of at most 2000 characters. The caller needs the route permission and must be the order's creator. Missing permission returns 403, missing or out-of-scope orders return 404, and an invalid state returns 400. A stale version or changed payload against the same key returns 409. A retry of a committed command with the same key and body returns its original receipt after a permission and scope check.

Confirmation allocates across eligible balances by the earliest external receipt of the lot, then the earliest entry into the balance, warehouse ID and balance ID. Lots without an external entry follow dated receipts, ordered by lot creation date. Confirm returns `resultRefs` of type `stock_reservations` with each reservation ID. A stock shortage returns 409 `ERR-SO-409-001` with `details.lines` in the availability response shape. A failed confirmation leaves the order in `DRAFT` and commits no holds or operation receipt.

An active sales reservation blocks activation of a stocktake that covers its balance. The order's creator can release the stock by reopening or cancelling the order. Sales holds have no automatic expiration.

## Replenishment for SIMPLE orders

On `SIMPLE` order detail, each line includes `productSkuSnapshot` when its catalogue product still exists. The server resolves the SKU at read time, including for existing, confirmed and cancelled orders. The product name remains the stored `productNameSnapshot`.

`GET /api/sales-orders/:id` returns `hasReplenishment` on `SIMPLE` orders. A current RR is in `DRAFT`, `SUBMITTED`, `APPROVED` or `CLOSED`. When the caller can also read the linked RR within their warehouse and record scope, the detail includes `replenishment: { id, documentNo, workflowStatus }`. A cancelled or rejected RR remains linked on its own detail for historical lookup and no longer counts towards `hasReplenishment`.

The order's creator can [create a replenishment request from a saved draft](../REPLENISHMENT_COVERAGE.md#yêu-cầu-mua-hàng-từ-đơn-bán-simple). The RR can supply several POs under its approved line limits. SO confirmation, reopening and cancellation leave the RR and its POs in their existing workflow states. A stored link remains readable after confirmation or cancellation, subject to the same document permissions.

## Legacy execution and source evidence

The legacy commands `POST /api/sales-orders/:id/update-remainder`, `POST /api/sales-orders/:id/cancel-remainder` and `POST /api/sales-orders/:id/issue-requests` apply to legacy orders. For an authorized creator of a `SIMPLE` order they return HTTP 400 with `Đơn bán theo luồng mới, dùng nút trên màn đơn bán`. They return 404 when a caller with the route permission does not own the order.

Warehouse ships confirmed `SIMPLE` orders through the existing direct goods issue form. One order can have several issues as long as each line has quantity remaining. The [goods issue contract](../GOODS_ISSUES.md) defines eligible states, stock effects and delivery progress. See the [replenishment evaluation contract](../REPLENISHMENT_COVERAGE.md) for replenishment source eligibility.

Both update URLs continue to accept the [scheduled order contract](../SALES_DELIVERY_SCHEDULE.md) for pre-existing orders without `header.flow`. The historical source-evidence route still accepts a multipart `file` up to 5 MB and issues an actor-bound signed receipt valid for 24 hours. The draft create schema has no evidence receipt field.

The HieuDT contract covers legacy cancellation, WIR/OD creation and picking. [Goods Issue UC-69–72](../GOODS_ISSUES.md) covers GI list/detail, standalone draft create/edit/cancel and handover posting.

## Scope and input

OWNER and ACCOUNTANT can read all orders. SALES can create orders and can read, update or cancel its own orders. The fixed permission catalogue reserves `sales_order:create`, `sales_order:update` and `sales_order:cancel` for SALES. WAREHOUSE has no `sales_order:read` grant, and its delivery access remains scoped to assigned warehouses. The API returns 403 when a supported role lacks the required permission, and 404 when the order is outside the caller's scope or does not exist. Accounts with a historical role outside the five fixed roles receive 401.

Legacy delivery picking can show the document number of a `SIMPLE` order holding stock at a source location. Opening the order still requires `sales_order:read` and the applicable order scope.

The SO list accepts `status` as one uppercase code or up to ten comma-separated codes. It searches the order number, customer name and customer phone with a literal case-insensitive `q`, within the reader's scope. List rows include `header.neededOn` and, for drafts in the new flow, `header.flow`.

The OD list accepts optional literal case-insensitive document-number search `q`, `warehouseId`, `salesOrderId`, `issueRequestId`,
uppercase `status`, ISO date-time `from`/`to` (inclusive creation-time range),
`page` (default 1) and `limit` (default 20, maximum 100). Invalid or unknown
parameters return 400. List totals are computed after access filtering.

## Response contract

Standard `{success,message,data}` envelope. List data contains
`{items,total,page,limit}`. Decimal quantities are strings; IDs are strings.
Document metadata contains `id`, `documentNo`, `documentKind`, `workflowStatus`,
`version`, `createdAt`. The runtime field is `workflowStatus` (not `status`). Stored workflow status is not recalculated by GET.

`SIMPLE` detail includes the order header and line conversion snapshots, with `confirmedAt` and `confirmedBy` after confirmation and cancellation metadata after cancellation. Each item includes `holds`, an array of `{ warehouseCode, locationCode, lotCode, qtyBase }` for its remaining reservations. The quantity is a decimal string, and a missing warehouse, location or lot reference yields a null code. A line without remaining holds has an empty array. This detail excludes pricing fields and skips legacy delivery and progress projections.

Legacy SO detail contains source reference metadata, line conversion snapshots,
WIR/OD history, cancellations, failed-delivery reopenings and payment
confirmation metadata. Warehouse responses omit external-source and evidence
metadata. Evidence entries never expose storage keys, hashes or download URLs.
Internal notes and financial amounts are not projected.

Legacy SO detail also returns the following fields:

- `references`: goods issues, delivery orders and warehouse issue requests that reference the request and are not cancelled or rejected, each `{type,label,id,documentNo,workflowStatus,path}`.
- `canEdit`: true when the request is `OPEN`, has a delivery schedule, has no `references` and the viewer created it.
- `lineProgress`: one row per line with `orderedQtyBase`, `issuedQtyBase` (posted goods issues after reversals), `returnedUndeliveredQtyBase` (posted failed-delivery receipts), `deliveredQtyBase` (issued minus returned), `cancelledQtyBase`, `remainingQtyBase`, `reservedQtyBase` (open holds for the request), `availableQtyBase` (free stock of the lot in the plan's warehouses, or every active warehouse without a plan), `shortageQtyBase` (remaining minus reserved minus available, never below 0), the lot code, conversion snapshot, and the posted `issues` with their quantity. Scoped users see only the rows of the lines they may see.
The evidence endpoint applies the same source access rules, excludes Warehouse,
and returns a signed private download URL valid for 60 seconds with no-store headers.

OD detail contains WIR/SO links, lines, reservations, picking task references,
GI/POD/failed-delivery receipt histories and replacement commitment transfers.
For each line, `grossIssuedQtyBase` is ledger-posted GI quantity after full
batch reversals; `returnedFailedDeliveryQtyBase` is ledger-posted GR-FD quantity
after reversals; `netIssuedQtyBase` is their difference. `deliveredQtyBase`
comes from confirmed POD lines. Replacement ODs keep their original WIR/SO-line
identity; their commitments are not added to original customer demand.
Different product/base-UOM quantities are never summed into one document total.

Reads use a MongoDB snapshot transaction, requiring a replica set or Atlas.
They do not change documents, stock, reservations, ledger or status. Cross-document
source identities are validated before projecting details. Historical inconsistencies
are not repaired or silently overwritten by read APIs.

## Tests

`test/sales-order-simple.integration.test.js` covers draft and reservation commands, including concurrent confirmation and the purchase receipt to putaway path. It also checks legacy execution and replenishment evaluation with `SIMPLE` and legacy orders. Set `RUN_NATIVE_API_TESTS=1` and run `node --test test/sales-order-simple.integration.test.js` against the local MongoDB replica set. See the [isolated local test guide](../../09_phat_trien/HIEUDT_LOCAL_TESTS.md).
