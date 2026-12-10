# Inventory availability and Phase 6 gap analysis

Date: 09/12/2026. Source: the user's Phase 6 request (sales, procurement, availability and inbound capacity). This document records the Phase 6 gap analysis against the current code and the contract of the one part implemented so far, the read-only availability view (Phase 6A).

## Gap analysis

| Requirement | Status | Current implementation or blocker |
| --- | --- | --- |
| ATP per sales order line | EXISTS | `checkSalesAvailability` and `availability()` in `sales-orders/sales-availability.js` compute `availableBase` and `shortageBase` from `sellableBalances()`. The order keeps the full requested quantity. |
| Reserve stock for an order and do not take another customer's reservation | EXISTS | `sales-schedule.service.js` creates `stock_reservations` with `demandRef.documentType = sales_orders`. `stockQuantities()` subtracts every active reservation from free stock. |
| Release reservations when an order is cancelled or reduced | EXISTS | `sales-status.service.js` calls `releaseReservationTree()`. |
| Procurement demand from a sales shortage | EXISTS | `replenishment_requests` with trigger `SALES_SHORTAGE` and the SO line in `source`. A unique partial index allows one current RR per sales order. |
| One PR consolidating several sales orders | NOT IMPLEMENTED, by decision | The user kept the one-current-RR-per-SO rule on 10/12/2026 (index `rr_current_sales_order_unique`). |
| PR to several POs, partial conversion | EXISTS | `purchase_orders.replenishmentRequestId` and `items[].requestItemId`. One RR may link to several live POs within the approved line quantity. |
| Several delivery schedules per PO, supplier confirmation status | NOT IMPLEMENTED, by decision | The user confirmed the 11/11/2026 decision again on 10/12/2026: the Accountant settles with the supplier before the PO, the PO keeps one `header.expectedOn`, and `RESCHEDULE_PO_EXPECTED_ON` changes it. |
| Time-phased inbound capacity planning and the split engine | NOT IMPLEMENTED | The split engine needs per-PO delivery schedules, which stay out of scope. Current capacity checks are physical only: `destination-capacity.js` (BF04 destination, includes staged purchase stock), `putaway-suggestions.js` and `location-space.js`. |
| Partial goods receipt and over-receipt refusal | EXISTS | PO status `PARTIAL`. `goods-inspection.service.js` refuses receipt above the remaining PO quantity. |
| Good stock received only into STAGING, then putaway | EXISTS | User decision of 09/12/2026, `INBOUND_LOCATION_TYPES = ["STAGING"]`. |
| Putaway recommendation, destination reservation, partial putaway | EXISTS | Earlier phases: `putaway-suggestions.js`, `destinationReservations`, partial confirmation. |
| Inventory availability dashboard and sales reservation detail | IMPLEMENTED 09/12/2026 | See the contract below. |
| Link received replenishment to the sales order that caused it | PARTIALLY EXISTS | The chain SO line → RR line → PO line exists through document references. No automatic reservation of newly received stock for that order. Sales schedules reserve stock when the delivery is planned. |

## Calculation

The view reuses the existing calculations and adds no reservation engine.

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

## API contract

Both endpoints are read-only. They require `inventory:read` and are limited to the user's warehouses. A `warehouseId` outside the user's scope returns 403.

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

Implementation: `src/modules/warehouse-stock/availability.js`, routes in `src/modules/warehouse-stock/routes.js`, query schema `availabilityQuery` in `validation.js`. Frontend: `/inventory/availability` and `/inventory/availability/:productId`.

## Known limitations

- The summary loads every balance in scope and pages after grouping by SKU. This is acceptable for the current data size (about 170 SKUs); a larger catalogue needs aggregation in MongoDB.
- No database, index or migration change. No write path changed.
- On 10/12/2026 the user kept the earlier decisions: no PO delivery schedules or supplier confirmation, and one current RR per sales order. Phase 6B delivery schedules, the split engine and PR consolidation are therefore out of scope. The Phase 6 request does not supersede the 11/11/2026 decision.
