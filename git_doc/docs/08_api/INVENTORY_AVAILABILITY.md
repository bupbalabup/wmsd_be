# Inventory availability and Phase 6 gap analysis

The Phase 6 gap analysis below records the 09/12/2026 sales, procurement, availability and inbound capacity request. The stock lookup contract follows the 10/12/2026 decisions Q13–Q14 and Phase 5 of `PLAN_bao_cao_va_tra_cuu_ton_2026-12-10.md`.

## Stock lookup

`GET /api/inventory/lookup?productIds=<id>,<id>` requires `inventory:read`, granted to Owner, Warehouse, Accountant and Sales. It accepts one comma-separated parameter with 1–20 distinct ObjectIds. The API trims spaces, normalizes case and removes duplicates. A missing or invalid ID list, repeated query key or additional filter returns HTTP 400. Find products through `GET /api/products?search=`.

The `data` array contains existing products in request order. Valid IDs that no longer exist are skipped. It returns `[]` when the system has no active warehouses. Every role uses the same scope as Sales Order availability, covering all active warehouses, including warehouses outside the user's assignment. Sales Order commitments are counted at system level.

| Field | Meaning |
| --- | --- |
| `productId`, `sku`, `name`, `unit` | Product identity, SKU, name and base unit code. |
| `displayUnit`, `displayFactor` | Carton unit code and the latest effective product-level factor. When only lot conversions exist or there is no applicable carton factor, the API returns the base unit and `"1"`. |
| `onHandBase` | `stagingBase + storageBase` for active products, verified lots, good store-owned stock in active warehouses and locations. Stocktake locks do not remove physical quantities. |
| `stagingBase` | Stock in STAGING, recorded on receipt. Excluded from sales commitments and picking. |
| `storageBase` | Physical stock in STORAGE including blocked shelves. |
| `heldBase` | Outstanding sales order commitments (`CONFIRMED` / `PARTIAL`) plus unavailable shelf quantities, other holds and picking reservations. Direct issue locks on eligible shelves do not duplicate commitments. |
| `incomingBase` | [Outstanding purchase quantities](#incoming-purchase-quantities-for-sales-orders) across active warehouses. |
| `availableBase` | `storageBase − heldBase`. A negative balance signals an uncovered historical commitment. |
| `projectedBase` | `availableBase` plus free staged supply and open purchase quantities. Used to estimate replenishment needs only. |
| `places` | Rows of `{ warehouseCode, batch, locationCode, locationType, quantityBase }`. Their quantity sum equals `onHandBase`. |

Quantities and `displayFactor` are decimal strings. The API returns all quantities in the base unit. The client divides by `displayFactor` for display. The service reads stock, holds, purchases, product metadata and carton factors in one read-only transaction with snapshot read concern.

The two `/api/inventory/availability` endpoints and the "Tồn khả dụng" screens (`/inventory/availability`, `/inventory/availability/:productId`) were removed on 10/12/2026 in Phase 6 (Q15: Sales Order commitments are counted system-wide across active warehouses rather than per-location `StockReservation` rows, and the lookup screen replaces them). [HTTP integration tests](../../../test/stock-lookup-reports.integration.test.js)

## Gap analysis

The table records the 09/12/2026 review and later decisions on 10/12/2026. Use [Stock lookup](#stock-lookup) for the current lookup scope and calculation.

| Requirement | Status | Current implementation or blocker |
| --- | --- | --- |
| ATP per sales order line | EXISTS | From 13 December 2026 only eligible shelf quantities can back a confirmation. Outstanding purchases and staging contribute to replenishment planning. |
| Reserve stock for an order and do not take another customer's reservation | EXISTS | `sales-order.service.js` reserves demand (`StockReservation` + order commitments via `shared/utils/sales-commitments.js`). `stockQuantities()` subtracts every active reservation from free stock. |
| Release reservations when an order is cancelled or reduced | EXISTS | `sales-order.service.js` calls `releaseReservationTree()` (`shared/utils/stock-reservation-tree.js`). |
| Procurement demand from a sales shortage | EXISTS | `replenishment_requests` linked via optional `header.salesOrderId` on a `DRAFT` sales order. A unique partial index allows one current RR per sales order. |
| One PR consolidating several sales orders | NOT IMPLEMENTED, by decision | The user kept the one-current-RR-per-SO rule on 10/12/2026 (index `rr_current_sales_order_unique`). |
| PR to several POs, partial conversion | EXISTS | `purchase_orders.replenishmentRequestId` and `items[].requestItemId`. One RR may link to several live POs within the approved line quantity. |
| Several delivery schedules per PO, supplier confirmation status | NOT IMPLEMENTED, by decision | The user confirmed the 11/11/2026 decision again on 10/12/2026: the Accountant settles with the supplier before the PO, the PO keeps one `header.expectedOn`, and `RESCHEDULE_PO_EXPECTED_ON` changes it. |
| Time-phased inbound capacity planning and the split engine | NOT IMPLEMENTED | The split engine needs per-PO delivery schedules, which stay out of scope. Current capacity checks are physical only: `destination-capacity.js` (BF04 destination, includes staged purchase stock), `putaway-suggestions.js` and `location-space.js`. |
| Partial goods receipt and over-receipt refusal | EXISTS | PO status `PARTIAL`. `goods-inspection.service.js` refuses receipt above the remaining PO quantity. |
| Good stock received only into STAGING, then putaway | EXISTS | User decision of 09/12/2026, `INBOUND_LOCATION_TYPES = ["STAGING"]`. |
| Putaway recommendation, destination reservation, partial putaway | EXISTS | Earlier phases: `putaway-suggestions.js`, `destinationReservations`, partial confirmation. |
| Inventory availability dashboard and sales reservation detail | REMOVED 10/12/2026 (Phase 6, Q15) | Replaced by `/inventory/lookup` (`GET /api/inventory/lookup`) and the Sales Orders list. |
| Link received replenishment to the sales order that caused it | PARTIALLY EXISTS | The chain SO line → RR line → PO line exists through document references. No automatic reservation of newly received stock for that order. Sales schedules reserve stock when the delivery is planned. |

## Legacy availability calculation

This calculation describes the removed **Tồn khả dụng** view and its legacy API.

- **On hand:** `quantityBase` of every positive balance at a location in the user's warehouses. Stock in transit between warehouses is excluded.
- **Sellable balance:** the `sellableBalances()` rules. Owner `STORE`, quality `GOOD`, lot `VERIFIED`, active warehouse, location and product, a pickable `STORAGE` location, and no stocktake lock.
- **Quantities per balance:** `stockQuantities()` returns `reserved`, `pending` (picking tasks not covered by a reservation), `held` (defect holds) and `free`.
- **Sales reserved:** the remaining quantity of reservations whose `demandRef.documentType` is `sales_orders`. Remaining = reserved − consumed − released − moved.
- **Sellable balances split into:**
  - sales reserved
  - other committed = other reservations + pending
  - blocked = held
  - available to sell = max(0, free)
- **Unsellable balances:** reservations still count as reserved or committed. The rest is blocked, with a reason code.
- **Totals:** the parts never overlap and add up to on hand. If commitments exceed the stock, `overCommittedQtyBase` reports the excess and available stays 0.
- **Not added to available:** unreceived POs, goods in transit, and goods awaiting putaway in `STAGING`.
- **Destination capacity holds** for putaway (`transfer_orders.destinationReservations`) are space holds. They never reduce stock or availability.
- **Totals by unit:** totals are returned per base unit, because products do not share a unit.

Block reason codes:

| Code | Meaning |
| --- | --- |
| `CUSTODY` | Owner is not the store |
| `QUALITY_<status>` | Quality status is not `GOOD` |
| `UNVERIFIED_LOT` | Lot is not verified |
| `INACTIVE` | Warehouse, location or product is inactive |
| `STOCKTAKE_LOCK` | Location is locked by a stocktake |
| `AWAITING_PUTAWAY` | Stock is in a `STAGING` location |
| `LOCATION_<type>` | Stock is in another non-storage location type |
| `NOT_PICKABLE` | Storage location does not allow picking |
| `DEFECT_HOLD` | Defect hold on sellable stock |

## Legacy API contract (removed 10/12/2026)

> Removed in Phase 6 (10/12/2026, decision Q15). `src/modules/warehouse-stock/availability.js`, the two `/api/inventory/availability*` routes, and the `/inventory/availability*` frontend pages were deleted. Use `GET /api/inventory/lookup` (`/inventory/lookup`) instead.

Both endpoints were read-only, required `inventory:read`, and were limited to the user's warehouses. A `warehouseId` outside the user's scope returned 403.

Sales Staff see only store-owned, `GOOD`, verified stock of active products, as on `/inventory`. Customer ID and name are returned only with `sales_order:read`. Quantities are exact decimal strings in the product base unit.

Shared filters: `q` (SKU or product name), `warehouseId`, `locationId`, `batchId`, `quality` (`GOOD|DAMAGED|PENDING|BLOCKED`), `ownerType` (`STORE|CUSTOMER|SUPPLIER`), `type` (location type), `page`, `limit` (at most 100).

`GET /api/inventory/availability` returns:

- `summary.byUnit[]`: totals per base unit.
- `summary.skuCount`
- `items[]`: one row per product, sorted by SKU and paged.
  - Totals: `onHandQtyBase`, `salesReservedQtyBase`, `otherCommittedQtyBase`, `blockedQtyBase`, `availableQtyBase`, `overCommittedQtyBase`.
  - Breakdowns: `onHandByLocationType` and `blockedByReason`.
  - Counts: `lotCount`, `warehouseCount`.
- `total`, `page`, `limit`, `capturedAt`

`GET /api/inventory/availability/products/:productId` accepts the same filters and `includeClosed=true`. It returns:

- `product`, `summary`
- `locations[]`: one row per balance. Each row has its warehouse, location, location type, lot, quality, owner, block reason and the totals above.
- `reservations`:
  - `orders[]`: grouped by sales order. Each order has `salesOrderId`, `documentNo`, `status`, `neededOn`, `customerId`, `customerName`, `reservedQtyBase`, `remainingQtyBase` and `lines[]`.
  - Each line has `lot`, `warehouse`, `location`, `reservedQtyBase`, `consumedQtyBase`, `releasedQtyBase`, `movedQtyBase`, `remainingQtyBase`, `status` and `createdAt`. `expiresAt` is always null, because sales reservations have no expiry.
  - `status` is one of `ACTIVE`, `PARTIAL`, `CONSUMED`, `RELEASED`, `MOVED`, `CLOSED`.
  - Active reservations only, unless `includeClosed=true`.
- `capturedAt`

Former implementation (deleted 10/12/2026): `src/modules/warehouse-stock/availability.js`, routes in `src/modules/warehouse-stock/routes.js`, query schema `availabilityQuery` in `validation.js`. Frontend: `/inventory/availability` and `/inventory/availability/:productId`.

## Legacy limitations and retained decisions

- The legacy summary loaded every balance in scope and paged after grouping by SKU.
- No database, index or migration change. No write path changed.
- On 10/12/2026 the user kept the earlier decisions: no PO delivery schedules or supplier confirmation, and one current RR per sales order. Phase 6B delivery schedules, the split engine and PR consolidation are therefore out of scope. The Phase 6 request does not supersede the 11/11/2026 decision.

## Incoming purchase quantities for sales orders

`POST /api/sales-orders/availability` includes the positive outstanding quantities of `OPEN` and `PARTIAL` purchase orders at active warehouses. It returns `incomingBase` for the product and `incomingDocs[].quantityBase` for each contributing PO as decimal strings in the product base unit.

- For a PO line ordered in cartons, count each posted receipt using the carton size saved on that receipt line. Use the PO factor when a receipt line has no carton size. Subtract the cartons received and the cartons closed short from the cartons ordered, then multiply the remainder by the factor saved on the PO line.
- For a PO line ordered in pieces or another non-carton unit, subtract the posted receipt quantity and the quantity closed short directly in the product base unit.

For example, a PO for 10 cartons at 5 pieces per carton receives 4 cartons from a lot of 6 pieces per carton. The 6 outstanding cartons contribute 30 pieces to `incomingBase`. [Availability integration test](../../../test/stock-lookup-reports.integration.test.js)
