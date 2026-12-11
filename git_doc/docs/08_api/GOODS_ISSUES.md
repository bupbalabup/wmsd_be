# Goods issues

Store stock supplier returns open a goods issue directly from an Owner-approved return order. See the [stock return commands](RETURN_WORKFLOWS_NATIVE.md#store-stock-supplier-returns) for Pick, Pack and Xuất kho operations.

Sales creates a draft issue from their own confirmed or partially issued `SIMPLE` order through [the sales order command](sales-orders/README.md#warehouse-issue-orders-and-short-closure). Warehouse opens the draft in its assigned warehouse, can revise quantities and sources, and posts issue stock. The Goods Issue create endpoint and direct options support eligible legacy orders. Warehouse can still create a standalone `OTHER` issue.

## Issue drafts from SIMPLE orders

Each issue line locks its exact base quantity on one balance. `StockReservation.demandRef` identifies the SO and SO line, and `executionRef` identifies the issue and issue line. Issue lines display the SO sale unit and conversion snapshot. Stock quantities in the API are decimal strings in base units.

- `PUT /api/goods-issues/:id` requires `goods_issue:update` and warehouse access. Warehouse sends `{ idempotencyKey, expectedVersion, note?, lines: [{ lineId, qtyBase, sourceBalanceId? }] }` with 1 to 100 distinct changed lines. An omitted `sourceBalanceId` keeps the source. Other issue flows reject this field with 400. SIMPLE carton lines use the stored SO conversion and require a whole number of cartons.
- A replacement balance must hold the same product in the issue warehouse, at an active pickable storage location with a verified lot and good store-owned stock. The original and replacement locations must be clear of stocktake locks. The lot may change. The command releases the old lock before checking and locking the replacement. If two rows of one SO line use the same balance after the edit, the existing row at that balance keeps its ID. If both rows move there, the lowest line number keeps its ID. The retained row owns all live locks for the combined quantity. Insufficient free stock returns 400 and rolls back the edit.
- `GET /api/goods-issues/:id` includes `salesOrder.flow`, `salesOrder.customerName`, `salesOrder.customerPhone`, and `salesOrder.deliveryAddress` (falling back to `Customer` when legacy orders only store `customerId`). `DRAFT` issues created for `DIRECT`/`SIMPLE` orders also snapshot `header.customerName` and `header.customerPhone` from the order (and fall back from the resolved order customer on read for historical drafts). When the viewer may edit a SIMPLE draft, each item includes `sourceOptions` with `{ id, locationId, locationCode, lotId, lotCode, availableQtyBase, label }`. The balance ID is the value for `sourceBalanceId`. Options in the current lot sort first. The current balance adds back the line's own lock. Carton availability rounds down per balance. The field is omitted for other viewers and states.
- `POST /api/goods-issues/:id/cancel` takes the issue version and releases its locks. Sales with `goods_issue:update` can cancel a draft from their own SO in their assigned warehouse. Cancellation leaves the SO's remaining commitment in place.
- `POST /api/goods-issues/:id/post` requires `goods_issue:post`. `recipientName` can be omitted for SIMPLE and remains required for other issue flows. Posting consumes the exact line lock and deducts stock, sets `occurredAt = postedAt` (and `listIssues` `from`/`to` falls back to `postedAt` when historical `SalesGoodsIssue` records lack `occurredAt`), sets `header.completedAt/completedBy`, and records one `customerReceipts` entry per line with the SO customer name and posted quantity. The entries establish customer-return allowances at issue time and also appear in receipt reports at that time. The SO becomes `PARTIAL` or `COMPLETED` based on the net posted quantities.
- SIMPLE sets `canSetDelivered`, `canComplete`, `canConfirmCustomer` and `canReceiveUndelivered` to `false`. Authorized requests to `delivered-quantities`, `complete`, `customer-receipt` and `receive-undelivered` return 400.

Stock dispatch checks count the live reservation of a picking task once. Pending quantities without reservation coverage still reduce the stock available for dispatch. Source validation also checks stocktake locks, defects and other active reservations. [Stock dispatch service](../../../src/modules/return-workflows/native.shared.js)

Existing SIMPLE drafts need exact per-line locks to post. Databases with earlier SIMPLE reservations can use the [local draft-lock verification instructions](../09_phat_trien/SIMPLIFIED_SALES_SETUP.md#simple-order-warehouse-assignment).

## Customer details on documents — 17 November 2026

User decision: customers are not managed as catalogue records. New sales orders require `customerName` (1–160 characters) and allow `customerPhone` (up to 30 characters); the delivery address remains on the order. Creating an order does not query or create a Customer. Sales options return an empty compatibility `customers` array.

Customer-return creation sends warehouse and source lines only, without `customerId` or a customer selector. The server resolves name/phone from the source sales order or verified historical delivery and saves a snapshot on the return. Each new request is limited to one source document, while allowing multiple lines and split parts from that document. Warehouse access, source ownership/permissions, confirmed received quantity, claims, evidence, versions and idempotency remain enforced. Direct goods issues retain the sales-order link and no longer require a customer catalogue ID.

Historical verification requires customer name text and optional phone from the external document; verification/evidence remains mandatory. New historical sources with customer snapshots use the current inspection/acceptance/receipt flow without custody. Previously stored sources and custody ledgers retain their legacy behavior. Optional legacy customerId fields and the Customer collection remain readable; no records or collections are deleted or backfilled. Deploy FE and BE together; old clients sending customerId to new creation endpoints must update.

Validation: focused sales/return contract tests and the local direct-sales transaction test passed using an isolated database on the local rs0 replica set (port 27017). The transaction fixture creates a new sale and return with no Customer record, and separately verifies legacy custody compatibility. No Atlas write or migration was performed.

Current contract: [customer document snapshots](CUSTOMER_DOCUMENT_SNAPSHOTS.md).

# Sales goods issue from a Customer Purchase Request — 26 November 2026

User decision (26/11/2026): on the goods issue screen, "Xuất bán hàng" starts from a customer purchase request. Warehouse picks the request, sees what is still to deliver and issues at most that much now; the rest stays open, so one request is delivered in one or more goods issues (rounds). This reuses the SO-linked DIRECT path below with these changes:

- Requests with a delivery schedule are no longer rejected by `POST /goods-issues` with `salesOrderId` or skipped by `GET /goods-issues/direct-options` (the delivery-order screens are detached). Requests with an active legacy issue request are still excluded.
- For scheduled orders, the usable quantity is the source balance's free stock plus the request's own open delivery-plan reservations. Posting calls `takeStock` with the request as `reservationDocumentId`, so those holds are consumed first and stock is not counted twice.
- `direct-options` order rows add `customerName`; line rows add `lotCode`, `enteredUnit`, `baseUnitsPerUnit`, `orderedQtyBase` and `heldByBalance` (`{balanceId: qtyBase}` held for that line). Stock sources also list balances that only hold stock for a listed request (`availableQtyBase` stays the free quantity and may be 0).
- The cap per line is unchanged: ordered minus non-cancelled issued, plus quantity received back as undelivered, minus cancellations.
- Delivery-schedule statuses are not advanced by these issues. Editing the request is locked once an issue references it (see [delivery schedule](SALES_DELIVERY_SCHEDULE.md)).
- FE: the create form fills one row per open line with the full remainder in cartons and the first usable location; Warehouse lowers the quantity or adds rows from other locations. The detail page opens the DIRECT workspace (post, customer receipt, undelivered receipt), and DIRECT sales issues are visible again in the list.

Sales cannot create goods issues (user decision 26/11/2026): `POST /goods-issues` rejects the SALES role for every kind with 403 "Sales không lập phiếu xuất; Kho lập phiếu xuất từ yêu cầu mua hàng của khách", the seed no longer grants `goods_issue:create` to SALES (existing databases keep the grant until an administrator removes it, but the service check applies), and the FE hides the create action and shows that message to Sales. Standalone external-reference SALE issues created earlier stay readable and keep their approval and posting commands.

On the issue detail the quantity editor works in the request's unit (carton): detail rows of a direct issue add `saleUnit`, `saleUnitName` and `baseUnitsPerSaleUnit` from the request line, the input converts cartons to base units and the commands still receive `qtyBase`.

Lifecycle of a direct sales issue (user decision 26/11/2026): each issue is one round; a request can have several because earlier stock may have been short.

1. `DRAFT`: `PUT /goods-issues/:id` (`goods_issue:update`, not Sales) changes line `qtyBase` within the request remainder and the usable stock of the line's source; the source itself is changed by cancelling and recreating.
2. `POST /goods-issues/:id/post` is shown as **Bàn giao cho tài xế**; `recipientName` is the driver. Stock leaves the warehouse and the goods count as on the way to the customer.
3. While `header.completedAt` is empty, `POST /goods-issues/:id/delivered-quantities` (`goods_issue:update`, not Sales) `{expectedVersion, idempotencyKey, lines:[{lineId, qtyBase}]}` records `items[].deliveredQtyBase`, the quantity the customer really takes (0 to the open handed-over quantity). It can be changed any number of times.
4. `POST /goods-issues/:id/complete` (`goods_issue:post`, not Sales) `{expectedVersion, idempotencyKey, recipientName?}` appears after the handover. For each line the delivered quantity (default: all open quantity) is recorded as a customer receipt (no evidence; recipient defaults to the request's customer name), and the rest is received back as GOOD stock into the line's source location through a posted FAILED_DELIVERY receipt, so the request reopens that quantity for a later issue. Then `header.completedAt/completedBy` are set and the issue is locked: delivered quantities, customer receipt and undelivered receipt are rejected. Detail capabilities add `canSetDelivered` and `canComplete`; `canEdit` is true for a draft the viewer may change.

Completion restores undelivered stock to the original balance when the dispatch left part of the pallet in place and no later movement emptied it. The slot must be empty if that pallet is gone. A different occupied balance blocks restoration. Capacity is checked against the resulting load in the same transaction. If it fails, the issue remains open and neither receipt is recorded. [Rack storage rules](RACK_STORAGE.md)

Open point: returned goods go back to the original pick location as good stock without inspection or evidence; use "Nhận lại hàng chưa giao" before completing when the goods need another location or quality.

# Historical SO-linked direct Goods Issue — 17 November 2026

Decision snapshot from 17 November: Sales Order-linked direct issues replaced the earlier mandatory SO → WIR → OD chain. At that point, new manual-reference SALE creation was rejected. The 25 November release later restored standalone external-reference SALE as a separate path; it is documented below. Keep this dated section for pre-schedule SO-linked records and do not apply it as the sole current sales flow.

## New sales and responsibilities

1. Sales creates the Sales Order, identifying the customer and requested products/quantities through the existing verified source flow.
2. Warehouse creates a DRAFT sale issue against that order. Select the assigned warehouse and actual GOOD, STORE-owned stock in pickable STORAGE locations. Several issues may serve one order; one issue may split one order line over multiple balances/lots.
3. Warehouse posts the issue directly. PGI deducts actual source balances once, preserves packaging and records `header.issuedToName/issuedAt/issuedBy`. No picking task, staging move, reservation or delivery order is generated. Posting means goods left the warehouse; it does not prove customer receipt.
4. Sales records customer receipt on the posted issue after checking external evidence. The named recipient, actual received time, quantity and uploaded evidence are retained per issue item. This command does not post stock. Only the Sales creator of the source order may confirm receipt; permission alone does not grant another Sales user's order.
5. Warehouse uses **Nhận lại hàng chưa giao** on that same issue when goods actually return without customer receipt. Enter quantity, reason, actual quality, receiving/storage or quarantine location and evidence. The command immediately posts a linked FAILED_DELIVERY goods receipt, restores STORE stock and makes that quantity available for a replacement issue under the original order. It creates no FailedDelivery request, separate inspection document, custody record or WIR/OD reopening.

Order status is PARTIAL after issue; it becomes DELIVERED once all order quantities, less recorded cancellations, are confirmed customer-received. Confirmed customer returns do not reopen sales demand or issue refunds.

## API and quantities

All routes are below `/api`. Authentication, current permissions, record and warehouse scopes, optimistic version, idempotency and audit/outbox records are enforced transactionally.

| Endpoint | Input / permission |
|---|---|
| GET `/goods-issues/direct-options` | `goods_issue:create`; active orders with remaining quantities and eligible stock in assigned warehouses; up to 100 recent orders |
| POST `/goods-issues` | `goods_issue:create`; `{salesOrderId, warehouseId, expectedVersion: order.version, idempotencyKey, note?, lines:[{salesOrderLineId, sourceBalanceId, qtyBase}]}`; Sales cannot execute |
| POST `/goods-issues/:id/post` | `goods_issue:post`; `{expectedVersion, idempotencyKey, recipientName, vehiclePlate?}`; DIRECT DRAFT posts without picking; vehiclePlate is a legacy input and is not used by DIRECT |
| POST `/goods-issues/:id/customer-receipt` | `delivery_confirmation:confirm` AND SALES; `{expectedVersion, idempotencyKey, recipientName, receivedAt: ISO timestamp, evidenceIds, lines:[{lineId,qtyBase}]}` |
| POST `/goods-issues/:id/receive-undelivered` | `failed_delivery:post`; `{expectedVersion, idempotencyKey, reason, evidenceIds, lines:[{lineId,qtyBase,locationId,qualityCode: GOOD|DAMAGED|BLOCKED,portions?}]}` |
| POST `/goods-issues/:id/cancel` | existing `goods_issue:update`; DRAFT only, reason/version/key; no stock effect |

New quantities are exact positive base-unit decimal strings, with whole-base-unit checks. Physical issue rows use base-unit factor 1, actual lot/packaging and a source link back to the order item; commercial unit/price snapshots remain available separately. Draft quantities count against order allowance. A `SIMPLE` draft can increase a line only by its extra free quantity. A decrease releases the newest locks first, and cancellation releases the issue's remaining locks. Moving stock between locations leaves enough stock on the source balance to cover each direct issue lock. Scheduled-order drafts retain their delivery-plan handling. Stocktake locks, holds, other reservations and capacity checks remain active. When a draft's stock is no longer free, cancel it and create a replacement with the current source.

At each issue item, customer-confirmed quantity + posted undelivered quantity + outstanding legacy failed-delivery claims cannot exceed effective posted issue quantity. A shared ReturnSourceLock serializes competing receipt/return actions. New direct issues cannot enter the old FailedDelivery create flow. Customer-return allowance is confirmed customer-received quantity less CR claims, never gross issue quantity. SO version writes serialize order edits/cancellations against fulfillment; active old WIR commitments and direct issues cannot be mixed.

GET detail exposes per-item `issuedQtyBase`, `customerReceivedQtyBase`, `undeliveredReturnedQtyBase`, `unconfirmedQtyBase`, `customerReceipts`, linked `undeliveredReceipts` and server capabilities. List/filter/detail retain Sales order-creator scope and Warehouse assigned scope, and redact prices. The Sales Order detail links all its direct issues and their receipt history. Sale issue list also supports Excel export with current filters.

## Customer returns without custody

New requests carry `header.intakeMode=DIRECT` and can use any posted SALE Goods Issue, including a standalone issue without a Sales Order, or a verified historical delivery. If the issue has no customer name, the requester enters one on the return. For an SO-linked issue, the cap is confirmed customer-received quantity less CR claims; for a standalone issue, it is posted issue quantity less posted undelivered receipts and outstanding failed-delivery/CR claims. Sales requests → Warehouse records physical condition, actual quantity and evidence → Sales accepts/rejects → Warehouse posts only the accepted amount as CUSTOMER_RETURN receipt. Inspection changes no balances and asks for no custody location. Rejected handbacks are embedded evidence/recipient/quantity events with no ledger or inventory effect. Reassessment is blocked after any posted receipt or handback. See [return workflow contract](RETURN_WORKFLOWS_NATIVE.md).

## Transfer dispatch creation — 17 November 2026

Latest user decision: create transfer dispatches exclusively in **Tạo phiếu xuất kho**, reason **Xuất điều chuyển**. The transfer request detail lists its dispatches/receipts and navigates to the shared create page with reason=TRANSFER and an encoded transferId; it no longer embeds stock selection or dispatch creation. The shared page selects an approved request, enters quantities for one dispatch, calls the existing native POST /warehouse-transfers/:id/outbound-deliveries, then returns to the parent request. Parent/line references, version, availability/approval caps and transactional checks are preserved. It creates a TransferDispatch, not a duplicate SalesGoodsIssue; later picking/confirmation/receiving/putaway retain their existing workflow.

The create route accepts goods_issue:create or stock_transfer:dispatch. An account with only the latter sees TRANSFER only; it cannot create Sale/Other/Supplier Return/Scrap issues through this change. Approval, read scope and assigned source warehouse still apply server-side, and query parameters are only initial UI selection. No role grants or database models change. Transfer creation freezes reason, source and quantities during pending/uncertain commands, retries the same payload/key and avoids loading unrelated issue catalogues. See [BF04 current flow](transfers/BF04_API.md#main-flow).

## Transfer dispatches in the Goods Issue list and cancelling a draft — 30 November 2026

User decision 30/11/2026: a draft transfer dispatch can be cancelled in exactly two places. (1) On the transfer request detail, the **Đơn phiếu** panel shows a **Hủy đơn** button on each draft dispatch; the dispatch number links to its detail. The **Nhiệm vụ** panel holds only tasks, not documents. (2) Under **Phiếu xuất kho**, the dispatch number opens the dispatch detail, which has a **Hủy phiếu** button. The old collapsible "Hủy phiếu xuất nháp" section at the bottom of the transfer request page was removed. Both places call the existing `POST /warehouse-transfers/dispatches/:id/cancel` (stock_transfer:dispatch, key/version/reason) through a confirmation dialog with a required reason.

`GET /goods-issues` now also returns transfer dispatches (TransferDispatch, PXĐC) when the caller has `stock_transfer:read` and is not Sales, scoped to the transfer requests the caller can read. Each row is `{id, documentNo, workflowStatus, version, occurredAt, createdAt, warehouse (source), transferRequest {id, documentNo}, header {issueKind:'TRANSFER', referenceNo}}`. `issueKind=TRANSFER` lists only them; `warehouseId` matches the source warehouse, `sourceRequest` matches the transfer request number, and `q`, `status`, `from`, `to` apply as for other issues. Delivery/sales/issue-request filters exclude them. The detail is still read from `GET /warehouse-transfers/dispatches/:id`, which now also returns `transferRequest {id, documentNo}` and, on each item, `lotLabel` (lot code), `piecesPerCarton` (from the batch) and `sourceLocationCode` (bin of the source balance), so the page shows quantities in cartons with pieces underneath. The frontend opens it at `/goods-issues/:id?kind=TRANSFER` (or any id starting with PXĐC-). No model, permission or stock behavior changes. Implementation: [transfer-issue.read.js](../../../src/modules/goods-issues/transfer-issue.read.js).

Verified 30/11/2026 on isolated local MongoDB: test/WarehouseTransfer.workflow.integration.test.js (3/3, asserts the draft is listed for the source warehouse user and hidden from Sales, and that the dispatch detail returns lot LOT, carton size 4 and bin SRC) and test/goods-issues.integration.test.js (4/4).

## Persistence and compatibility

No collection, stored ID rewrite or backfill. Additive optional fields:

- `sales_goods_issues.header`: `fulfillmentMode=DIRECT`, SalesOrder `salesOrderId`, Customer `customerId`, `issuedToName` (max160).
- Issue items: `sourceBalanceId` (InventoryBalance); existing `salesOrderItemId` links the source embedded order line. `customerReceipts[]` has stable ID, `issueLineId`, positive `quantityBase`, `recipientName`, `receivedAt`, `recordedBy/recordedAt`, `evidenceIds`. It is an embedded schema, not a collection.
- `customer_returns.header.intakeMode=DIRECT`; `handbacks[]` has stable ID, `returnLineId`, positive `quantityBase`, `recipientName`, `recordedBy/recordedAt`, evidence IDs.
- FAILED_DELIVERY variant in `goods_receipts.header.goodsIssueId` points directly to SalesGoodsIssue. Its item details retain required `salesIssueLineId`; legacy `failedDeliveryLineId/inspectionLineId` are optional for this direct mode. Legacy commands still require their inspected source chain.

Older documents without the mode markers retain their original custody/picking semantics and immutable ledgers. Do not mark existing custody-backed CR as DIRECT; their physical balances must be consumed through the original path. The navigation hides retired workflows, while historical detail links remain readable. OTHER, supplier returns and transfers keep their established execution rules.

The [focused current relationship view](../03_thiet_ke/DB_Current_2026-11-12_58/Simplified_Sales_Returns.svg) is also included as a page in the current draw.io ERD.

Run the existing permission synchronization against the intended database to add `delivery_confirmation:confirm` to SALES before exposing this UI. No remote database was changed. See [local verification/setup](../09_phat_trien/SIMPLIFIED_SALES_SETUP.md).

## Standalone external-reference issue — current contract restored 25 November 2026

Standalone SALE was introduced on 16 November, paused for the 17 November SO-linked decision, restored on 25 November as a separate supported path, and closed to new Sales submissions on 26 November (history below). Sales submits the external-reference SALE for approval; a different Store Owner approves the same issue; Warehouse then picks the actual lot and posts it. The SALE details below describe this current standalone path. Older OD-backed records keep their compatibility behavior, and scheduled Sales Orders use the separate flow linked above.

### Previous Goods Issue — UC-69–72

- **UC-69:** View goods issue list (`GET /api/goods-issues`)
- **UC-70:** View goods issue details (`GET /api/goods-issues/:id`)
- **UC-71:** Create goods issue (`POST /api/goods-issues`)
- **UC-72:** Update goods issue (`PUT /api/goods-issues/:id`, `POST /api/goods-issues/:id/approve|picking-tasks|cancel|post`)

Decision history: UC-71 is Create goods issue and UC-72 is Update goods issue. The 17 November SO-linked flow replaced the mandatory SO → WIR → OD prerequisite for its records. The 25 November standalone flow is an independent external-reference path and does not create an SO, WIR or OD.

## One create form, five reasons

`/goods-issues/create` first selects the issue reason and its reference. Sales
(the existing `SALES` role, called Sale Order by the user) sees only **Xuất bán**.
Warehouse Staff sees other reasons only with the matching execution permission.

| Reason | Reference and input | Existing execution contract |
|---|---|---|
| SALE / Xuất bán | Manually entered MISA eShop order code; warehouse; products, base quantities, per-line/general notes | New independent Goods Issue |
| TRANSFER / Xuất điều chuyển | Select an approved TR; enter the quantities for this dispatch | Native TransferDispatch, then PICK TO and dispatch confirmation |
| SUPPLIER_RETURN / Trả NCC | Select a READY/PARTIAL supplier-return agreement; quantity, handover/evidence | Native supplier-return dispatch/custody release |
| SCRAP / Hủy hàng | Select a defect report and its approved SCRAP plan portions; actual execution/evidence | Native StockScrapRecord; no REGRADE/RELEASE lines in this form |
| OTHER / Xuất khác | Manually entered reference and reason text; warehouse/products/quantities/notes | Independent GI_OTHER |

The last three established business flows retain their native documents, source
caps, permissions and stock effects; the common form embeds their existing
execution commands rather than creating an extra stock posting. Results open the
corresponding source detail. `/goods-issues` lists GI_SALE/GI_OTHER; native transfer,
supplier-return and defect records remain in their existing lists.

For SALE, `header.referenceNo` is a recorded external order code, not a foreign
key to SalesOrder or a unique import key. The user checks the external order and
its quantities manually. Repeated shipments may record the same code. Creating
this issue does not create an SO/WIR/OD, validate a MISA order, require source
verification/evidence, or call MISA. Product/quantity validity is still checked.
Sales may include optional `header.customerName` and `header.customerPhone`
snapshots; customer-return lookup copies these values from the selected posted
source. The source lookup searches both the PXB number and `header.referenceNo`
and still requires the posted issue, warehouse scope and source-claim checks.
Lines accept base quantities or an entered quantity with a current verified
product conversion (carton/pallet/area). The item retains entered unit, quantity,
factor and optional carton snapshot. Lots/bins are selected
by Warehouse Staff when planning physical picking, not by Sales on this form.

## Approval and stock milestones

```mermaid
stateDiagram-v2
  [*] --> PENDING_APPROVAL: Sales creates SALE
  PENDING_APPROVAL --> DRAFT: different Store Owner approves same ID
  PENDING_APPROVAL --> CANCELLED: creator cancels
  [*] --> DRAFT: Warehouse creates SALE or OTHER
  DRAFT --> DRAFT: edit / create picking task
  DRAFT --> CANCELLED: cancel before physical picking
  DRAFT --> PICKED: assigned picker finishes TO
  PICKED --> POSTED: actual issue and handover
```

Approval is a versioned status update on the same issue, with `approvedBy` and
`approvedAt`. It creates no replacement issue, reservation, stock transaction or
commercial order. Warehouse cannot pick/post pending requests. Sales can edit or
cancel only their own PENDING_APPROVAL issue; after approval, Warehouse handles it.
Sales cannot create OTHER or use the legacy OD-backed endpoint to bypass approval.
Store Owner must differ from the creator and must have `goods_issue:approve`.

Creating/editing an independent draft or approving it does not reserve or change
stock. Warehouse allocates exact quantities across active STORAGE balances and
STAGING locations within the issue warehouse; allocations may split a product
across lots/bins. Creation of the PICK TO reserves the selected stock. For independent `OTHER` and `SALE`, the command rejects a product-level net decrease that would make sales availability negative. HTTP 409 includes `details.lines` with `productId`, `decreaseBase`, `availableBase` and `afterBase`. TO confirm
moves storage → staging, supports partial actuals, preserves lot/owner/packaging
and reservations, and keeps total stock unchanged. PGI consumes staged
reservations, deducts stock once, appends one handover and sets POSTED atomically.
OTHER uses `OTHER_ISSUE` ledger operation. Neither posting completes an order.

Cancellation releases an independent draft's unstarted reservations and cancels
its OPEN task. Physical/partial picking blocks this cancellation. Old OD-backed
issues continue restoring their root OD allowance on edit/cancel. Posted history
is immutable. Freeze, availability and whole-base-unit rules still apply;
manual external-order quantity checks never bypass physical stock validation.

The user also permits outbound carton opening and fractional cartons. For example,
1.5 cartons × 4 pieces = 6 pieces is valid; 0.1 × 4 is invalid for a whole-piece
product. Picking and posting may split cartons, reuse OPEN/LOOSE stock first, and
retain an OPEN remainder without a sealed-pack count. If a partial portion has no
known dimensions, measured volume or existing volume bound, splitting is rejected.
Opened portions store a conservative `volumeUpperBoundMm3`, never an invented
measurement. Each fragment retains a safe bound (possibly overestimating occupied
space); capacity checks use it until a real measurement is recorded. This outbound
opt-in also covers BF04 picking/dispatch, supplier dispatch and SCRAP execution.
Ordinary BF03 relocation and receiving retain their existing packaging rules.

## API, permissions and DTO

| Action | API | Permission |
|---|---|---|
| List/detail | GET /api/goods-issues, GET /api/goods-issues/:id | goods_issue:read |
| Create catalogue | GET /api/goods-issues/options | goods_issue:create |
| Create | POST /api/goods-issues | goods_issue:create |
| Edit/cancel | PUT /api/goods-issues/:id, POST /api/goods-issues/:id/cancel | goods_issue:update |
| Approve | POST /api/goods-issues/:id/approve | goods_issue:approve + OWNER |
| Create picking | POST /api/goods-issues/:id/picking-tasks | picking_task:create + warehouse scope |
| Confirm picking | POST /api/picking-tasks/:id/confirm | picking_task:confirm + assignee/scope |
| Post | POST /api/goods-issues/:id/post | goods_issue:post + warehouse scope |

For **Xuất khác**, `GET /api/goods-issues/options?warehouseId=<id>` returns `{ lines: [], availableByProduct }`. The map keys are product IDs; values are positive available quantities as base-unit decimal strings. The active warehouse must be in the caller's scope, and the `SALES` role is rejected with HTTP 403 (`Sales không có quyền tra cứu tồn khả dụng xuất kho`). Counts include verified lots of good store-owned stock in active pickable storage, excluding stocktake-locked locations and unavailable quantities. This read helps build a draft; it does not allocate, reserve, or deduct stock. Existing unscoped and delivery-backed option responses remain available.

Manual create body: `{idempotencyKey,expectedVersion:1,issueKind:'SALE'|'OTHER',
warehouseId,referenceNo,reasonText?,note?,lines:[{productId,quantity,conversionId?,note?}]}`.
OTHER requires reasonText. Every product appears once; quantities are positive
six-place decimal strings. Without conversionId, quantity is in the base unit;
with it, the server loads the effective verified conversion and snapshots it.
The alternative legacy manual input `qtyBase` cannot be combined with quantity or
conversionId. Whole-base products require integer converted quantities; area
conversions follow the shared ceiling-to-piece contract. Options returns active
units and effective conversions, not a client-supplied factor. New manual
picking body uses `{idempotencyKey,expectedVersion,allocations:[{lineId,
sourceBalanceId,locationId,qtyBase}]}`; totals must equal every planned line.
Approval accepts only `{idempotencyKey,expectedVersion}`; arbitrary status writes
are rejected. Updates supply each existing line once. Post requires
`recipientName` with optional `vehiclePlate`; cancel requires a reason.

Default permissions (`be/permissions.json` and `be/src/seeds/data/permissions.data.js`): Warehouse retains `goods_issue:create`, `goods_issue:update`, `goods_issue:post`, and picking permissions; Sales keeps `goods_issue:read` and `goods_issue:update` (cannot create via `goods_issue:create`, cannot read `options?warehouseId`, and cannot update/cancel/edit legacy `DeliveryOrder` issues even when assigned `warehouseIds`); Owner retains `goods_issue:approve`. `GET /api/goods-issues/:id` `capabilities.canCancel` allows `OPEN` or `CANCELLED` picking tasks matching `POST /api/goods-issues/:id/cancel`. Transfer issue reads (`transfer-issue.read.js`) execute `Warehouse` and `WarehouseTransferRequest` lookups sequentially on the transaction session and pass `session` to `transferIssueQueries`. Read remains permission-based: Sales sees only their own manual SALE requests (and previously scoped SO issues), Warehouse/custom operators see assigned warehouses, Owner/Accountant read across the store. ADMIN receives no business grants. Live actor, permissions and scope are rechecked in transactions.

DTO adds `manualReference`, nullable `deliveryOrder`/`issueRequest`/`salesOrder`,
header reference/reason, optional approval metadata, and `canApprove`. Detail
supplies product/notes, lot/bin labels, plan/prepared/issued quantities, tasks and
handover history. `stockSources` appears only for scoped physical pick operators
on manual drafts, never for Sales. Actual lot identity is derived from task and
ledger source references; same-product picking lines remain distinct.

Filters: literal q (issue number), sourceRequest (external reference or old WIR),
status including PENDING_APPROVAL, warehouse and legacy source IDs, inclusive ISO
from/to actual issue dates, page/limit (20 default, max100). Scope precedes counts
and paging. DTO omits prices. Dates in FE use Vietnam time.

## Persistence, compatibility and rollout

Collection remains `sales_goods_issues`, model SalesGoodsIssue. It now supports
GI_SALE and GI_OTHER; header.issueKind is SALE/OTHER (default SALE). Optional
header.referenceNo (max160), reasonText (max500), approvedBy(User), approvedAt(Date)
have no backfill/default for historical documents. Item details remain embedded;
outboundDeliveryLineId is optional for manual issues, mandatory at the legacy
command boundary. Manual planned rows have no invented lot or SO price snapshot.
Inventory packaging portions add optional Decimal128 `volumeUpperBoundMm3` (mm³)
for OPEN/LOOSE portions produced by outbound splitting. Existing documents remain
valid without it; capacity reads measured volume first, then this bound. No backfill
is needed and no quantity is reconstructed from a volume.
New codes: PXB-[warehouse]-[YYMMDD]-[sequence] for SALE and PXK-... for OTHER.
No collection/index is added; no stored ID is changed.

```mermaid
flowchart LR
  Product -->|1:n planned lines| GI[SalesGoodsIssue / GI_OTHER]
  Warehouse -->|1:n| GI
  Creator[User / creator] -->|1:n| GI
  Approver[User / Owner] -->|1:n optional approval| GI
  OD[DeliveryOrder] -. optional legacy source .-> GI
  Ref[External reference text] -. no foreign key .-> GI
  GI -->|1:n allocations / actual lots| TO[TransferOrder PICK]
  GI -->|1:n ledger / embedded handover| Stock[StockTransaction]
```

Old issues missing header.deliveryOrderId resolve a unique OD from item links.
Legacy POST /outbound-deliveries/:id/picking-tasks and OD-backed GI create remain
compatible for their authorized warehouse callers. New UI defaults to manual
references. Confirmed historical tasks without SALES_PICK ledger use confirmed
quantities; POSTED issues without picking history return null prepared quantity.
Issued quantity uses effective ledger after reversals. Manual-reference issues do
not fabricate SO/POD/financial completion or the old SO-based return source chain.

Existing DBs need `npm run seed:goods-issue-permissions` with MONGODB_URI deliberately
selected. The additive command inserts missing create/update/approve codes and adds
only their new default grants; it preserves all other/custom grants. This change
requires no schema migration or data rewrite. Remote rollout needs explicit approval.
All commands retain exact replay payloads/keys, optimistic versions, audit/outbox
and transaction rollback. The UI preserves uncertain writes, including query
refresh failures, and confirms approval/picking/posting/cancellation explicitly.

## Standalone sale acceptance evidence — 25 November 2026

`POST /goods-issues` accepts a manual `SALE` with `warehouseId`, external
`referenceNo`, optional `customerName`/`customerPhone`, and product lines. Sales
creates `PENDING_APPROVAL`; a different Owner moves the same document to `DRAFT`.
Neither action changes stock. Warehouse picking selects the source lot and bin,
then posting is the only outbound stock reduction. The local acceptance scenario,
including the 8 → 4 → 4 return and supplier-return sequence, is recorded in
[TRUNG_DEMO_LOCAL](../09_phat_trien/TRUNG_DEMO_LOCAL.md#nghiệm-thu-kế-hoạch-xuất-bán-và-trả-hàng--25112026).

The implementation was verified with an isolated 8-piece fixture: the issue was
created and approved without reservation or stock movement, picked and posted,
and then used as a customer-return source. A direct source lookup by external
reference returned the lot and remaining quantity. The full acceptance scenario
is recorded in [TRUNG_DEMO_LOCAL](../09_phat_trien/TRUNG_DEMO_LOCAL.md).

## Validation

Run `RUN_GOODS_ISSUE_TESTS=1 node --test test/goods-issues.integration.test.js
 test/goods-issue-validation.test.js` using only loopback27018/hieudt-test and random
`goods_issue_test_<ObjectId>` databases with guarded teardown. Tests cover legacy
source caps, standalone external codes, same-ID approval without reservations or
SO creation, unauthorized roles/other Sales, pending physical guards, picking,
freeze/rollback, once-only posting, OTHER codes/cancel and concurrent drafts.
Component tests cover manual form/retry, Sales-only reasons, owner approval,
field validation and existing detail behavior. See the dated local-test evidence
for actual final results and known repository-wide failures.
