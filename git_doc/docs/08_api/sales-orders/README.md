# Sales orders

The [HieuDT contract](../HIEUDT_ITERATIONS_NATIVE.md) covers orders using legacy execution, including remainder edits, WIR/OD, picking and permissions.

The web app uses `/orders` for sales orders. It hides and blocks the retired `/sales-delivery`, `/delivery-schedules` and `/delivery-orders` screens and their child URLs. The legacy API contracts continue to apply to their existing callers.

The SIMPLE order form takes the customer name, phone and delivery address on the order; there is no customer directory ([decision 12/12/2026](../CUSTOMER_DOCUMENT_SNAPSHOTS.md#no-customer-directory-12122026)). Customer returns can include several goods issues from one purchase request and warehouse. See the [return source contract](../RETURN_WORKFLOWS_NATIVE.md#purchase-request-and-goods-issue-links).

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
| | POST /api/sales-orders/:id/goods-issues | sales_order:update |
| | POST /api/sales-orders/:id/close-short | sales_order:update |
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

## Availability and commitments

`POST /api/sales-orders/availability` accepts `{ lines, excludeOrderId? }`. Submit 1–100 draft lines with `productId`, `enteredUnit` and `enteredQty`. Only the creator can exclude their own `SIMPLE` order. Repeated products are grouped in base units. The first row supplies the unit for displaying shortage.

| Field | Meaning |
| --- | --- |
| `onHandBase` | `stagingBase + storageBase` for stock owned by the store with GOOD quality and a verified lot in active locations of active warehouses. |
| `stagingBase`, `storageBase` | Physical quantities in STAGING and STORAGE. Each partial putaway moves only the confirmed quantity between them. |
| `otherUseBase` | Unpickable or locked shelf stock plus other reservations, pending picks and defect holds. SIMPLE issue reservations on eligible shelves are already covered by the commitment. |
| `committedBase` | Remaining `SIMPLE` lines in `CONFIRMED` or `PARTIAL`. Uses ordered quantity less net posted issues and quantities closed short. Net issues account for failed-delivery returns credited back to demand. |
| `incomingBase` | Outstanding quantity on `OPEN` and `PARTIAL` POs at active warehouses. Draft receipts leave this quantity in incoming. |
| `incomingDocs` | PO summaries with `id`, `documentNo`, `expectedOn` and outstanding `quantityBase` for the product. |
| `availableBase` | `storageBase − otherUseBase − committedBase`. Confirmation fails with 409 if shelf stock is insufficient, even when purchases or staged goods cover the gap. |
| `projectedBase`, `replenishmentShortageBase` | Projected supply adds free staged quantities and open purchases. Suggested purchase quantity is max(0, orderedBase − projectedBase). |
| `orderedBase`, `shortageBase`, `shortageInEnteredUnit` | Requested base quantity and shortage in base and entered units. Carton shortage rounds up. Other UOMs round to six decimal places. |
| `maxSingleLotBase`, `incomingNeededBase` | Largest free quantity of any one lot in a single warehouse, and the requested amount that cannot be supplied from positive uncommitted on-hand stock. These are estimates for the order form. |

| Command | Allowed state | New state | Effect |
| --- | --- | --- | --- |
| `confirm` | `DRAFT` | `CONFIRMED` | Checks saved base quantities against product availability. Commits quantities without selecting lots or locations and sets confirmation metadata. Returns no new reservation references. |
| `reopen` | `CONFIRMED` | `DRAFT` | Requires no active goods issue. Removes the commitment, releases any historical sales locks and clears confirmation metadata. |
| `cancel` | `DRAFT`, `CONFIRMED` | `CANCELLED` | A confirmed order requires no active goods issue. Removes the commitment and records cancellation metadata and reason. |

All three commands require the route permission, creator scope, `expectedVersion` and `idempotencyKey`. Cancel also requires a nonblank reason of at most 2000 characters. Identical retries recover the original operation receipt. An insufficient confirmation returns 409 `ERR-SO-409-001` with `details.lines` in the availability response shape. The draft stays editable and may link to an RR while short.

Order confirmation, independent issue picking and inter-warehouse transfer allocations use the same transactional product lock. Only a direct issue draft selects and locks an inventory balance for a `SIMPLE` order. The [goods issue contract](../GOODS_ISSUES.md) describes the physical lock and the deployment script.

PO cancellation, closing a PO remainder or returning a PO to draft may reduce supply below committed sales. The order creator receives one in-app shortage notification per affected order and product per Vietnam calendar day. Reversals, stocktake and defect holds may also reduce available supply. Detail reflects current supply when read.

## Warehouse issue orders and short closure

The Sales creator can create a draft issue from a `SIMPLE` order in `CONFIRMED` or `PARTIAL`. Each command creates one draft, reserves the selected balances and advances the SO version. The SO status and the sales quantity commitment stay the same until Warehouse posts the issue. [Issue editing and posting](../GOODS_ISSUES.md#issue-drafts-from-simple-orders)

| Body field | Create issue | Close short |
| --- | --- | --- |
| `idempotencyKey` | Required string, 1 to 70 characters | Same |
| `expectedVersion` | Required positive integer, current SO version | Same |
| `note` | Optional string, up to 2000 characters | Omitted |
| `lines` | Required array of 1 to 100 distinct SO lines | Omitted |
| `lines[].salesOrderLineId` | Required ObjectId string of an item on the SO | Omitted |
| `lines[].qtyBase` | Required positive decimal string, up to six decimal places | Omitted |
| `reason` | Omitted | Required string, 1 to 2000 characters |

Create checks the line's remaining allowance and selects balances from the one active warehouse assigned to the Sales creator. The warehouse lookup skips inactive and deleted warehouse references. For an SO carton line, the requested amount and the usable stock per balance follow its stored carton factor. The oldest lot that can supply the whole line wins. If no single lot can cover it, the command uses multiple lots from oldest to newest. The resulting draft is limited to 100 issue lines. A shortage on the shelf returns 409 `ERR-SO-409-002` with `details.lines[]` containing `lineId`, `productId`, `requestedQtyBase` and `pickableQtyBase`. Stock at staging and open PO quantities contribute to order availability but cannot supply a draft issue.

Both commands use the standard operation receipt. Create returns 201 with the **issue ID and version**. Close short returns 200 with the SO ID and version. An identical retry returns 200 with `replayed: true`. Reload order detail to read current draft lot counts and issue versions. Stale versions or a reused key with a different body return 409. A different Sales creator's order returns 404. Creation without warehouse assignment returns 403. Creation with assignments but no active warehouse, or with more than one active assigned warehouse, returns 400. Ineligible states, quantities over the allowance and fractional cartons also return 400.

Close short requires `PARTIAL` with every draft issue resolved. The command records each line's outstanding quantity in `closedShortQtyBase`, stores `shortClosedAt`, `shortClosedBy` and `shortCloseReason`, and finishes the order as `COMPLETED`. The remaining sales commitment ends when the order closes.

## Replenishment for SIMPLE orders

On `SIMPLE` order detail, each line includes `productSkuSnapshot` when its catalogue product still exists. The server resolves the SKU at read time, including for existing, confirmed and cancelled orders. The product name remains the stored `productNameSnapshot`.

`GET /api/sales-orders/:id` returns `hasReplenishment` on `SIMPLE` orders. A current RR is in `DRAFT`, `SUBMITTED`, `APPROVED` or `CLOSED`. When the caller can also read the linked RR within their warehouse and record scope, the detail includes `replenishment: { id, documentNo, workflowStatus }`. A cancelled or rejected RR remains linked on its own detail for historical lookup and no longer counts towards `hasReplenishment`.

The order's creator can [create a replenishment request from a saved draft](../REPLENISHMENT_COVERAGE.md#yêu-cầu-mua-hàng-từ-đơn-bán-simple). The RR can supply several POs under its approved line limits. SO confirmation, reopening and cancellation leave the RR and its POs in their existing workflow states. A stored link remains readable after confirmation or cancellation, subject to the same document permissions.

## Legacy execution and source evidence

The legacy commands `POST /api/sales-orders/:id/update-remainder`, `POST /api/sales-orders/:id/cancel-remainder` and `POST /api/sales-orders/:id/issue-requests` apply to legacy orders. For an authorized creator of a `SIMPLE` order they return HTTP 400 with `Đơn bán theo luồng mới, dùng nút trên màn đơn bán`. They return 404 when a caller with the route permission does not own the order.

The [Goods Issue contract](../GOODS_ISSUES.md) covers Warehouse execution and the legacy direct issue form. See the [replenishment evaluation contract](../REPLENISHMENT_COVERAGE.md) for replenishment source eligibility.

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

`SIMPLE` detail includes confirmation, cancellation and short-closure metadata when present, alongside the order header and line snapshots. Each item includes `holds`, an array of `{ warehouseCode, locationCode, lotCode, qtyBase }` for open reservations. The quantity is a decimal string. Missing warehouse, location or lot references yield a null code.

`goodsIssues[]` lists the visible issue documents with `id`, `documentNo`, `workflowStatus`, `postedAt` (null before posting), `version` and `canCancel`. Use this issue version for cancellation. For the creator of a `CONFIRMED` or `PARTIAL` order, `goodsIssueWarehouseError` is a Vietnamese string when the warehouse lookup blocks creation. In that case the response omits `pickableQtyBase` from each line. Each `lineProgress[]` row includes `lineId` and `productId`.

| Progress field | Meaning |
| --- | --- |
| `orderedQtyBase` | Quantity saved on the order line. |
| `issuedQtyBase` | Net posted issue quantity from the stock ledger. |
| `pickingQtyBase` | Quantity on draft issue lines. |
| `closedShortQtyBase` | Quantity accepted as short. Reads as zero when absent. |
| `outstandingQtyBase`, `remainingQtyBase` | Ordered minus net issued and closed short. The compatibility field `remainingQtyBase` has a floor of zero. |
| `orderableQtyBase` | Outstanding minus draft issue quantity. |
| `draftLotCount` | Number of distinct lots in current draft issues for the line. A count above one can display a warning. |
| `pickableQtyBase` | Free quantity on eligible shelves in the Sales creator's active assigned warehouse, rounded down per balance for carton lines. The response omits this field when it includes `goodsIssueWarehouseError`. For other viewers it reads as zero when the warehouse is unavailable to them. |
| `pickLots[]` | Present together with `pickableQtyBase` (13/12/2026): the pickable shelf stock per lot in picking order (oldest first), as `{lotId, lotCode, piecesPerCarton, qtyBase}`. `piecesPerCarton` is the carton size recorded on the stock (the balance packaging snapshot, else the lot), the same one the goods issue line stores; `null` when unknown. The client uses it to show Hộp + Viên per lot; the request body of the create command is unchanged (`qtyBase`). Draft goods issue `sourceOptions[]` carry the same `piecesPerCarton`. |
| `availableQtyBase`, `shortageQtyBase` | Product availability with this SO excluded, and shortage against its remaining demand. |

Progress is returned for `CONFIRMED`, `PARTIAL` and `COMPLETED` orders. The shelf, availability and shortage fields apply only to `CONFIRMED` and `PARTIAL`.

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

`test/product-availability.integration.test.js` covers the receipt-to-issue flow, physical locks, competing commitments, PO shortages, lot estimates and the migration. `test/sales-order-simple.integration.test.js` covers draft and status commands. It also checks legacy execution and replenishment evaluation with `SIMPLE` and legacy orders. Set `RUN_NATIVE_API_TESTS=1` and run `node --test test/sales-order-simple.integration.test.js` against the local MongoDB replica set. See the [isolated local test guide](../../09_phat_trien/HIEUDT_LOCAL_TESTS.md).
