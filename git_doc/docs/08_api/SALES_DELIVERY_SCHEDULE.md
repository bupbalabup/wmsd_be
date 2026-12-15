# Sales order delivery schedule

This document records the historical schedule workflow. As of 14 December 2026, scheduled orders cannot be created, opened, edited or cancelled through the sales order API. Existing schedules and references remain stored. See the [current sales order contract](sales-orders/README.md).

A scheduled order has one schedule. Its FIFO reservations point to the `LG` schedule ID paired with the order number. Legacy orders with no schedule still use their direct goods issues or issue requests. Requests to issue directly, edit the remainder, or cancel the remainder of a scheduled order are rejected.

`PUT /api/sales-orders/:id` updates a scheduled order and its editable deliveries. `POST /api/sales-orders/:id/update` is the same command for clients that send document commands as POST (same body and `sales_order:update` permission). From 26/11/2026 the update is rejected with "Yêu cầu đã có chứng từ tham chiếu (…), không sửa được" once any non-cancelled, non-rejected goods issue (line `salesOrderItemId` or `header.salesOrderId`), delivery order or warehouse issue request references the request. Short stock no longer rejects an update: the free stock is reserved and the shortage is written to `note`.

When a schedule update leaves stock short, every active OWNER and ACCOUNTANT user receives an in-app notification of type `SALES_SHORTAGE` (source `sales_orders`, link `/orders/:id`) naming the delivery, warehouse, product, lot and missing base quantity. `POST /api/sales-orders/:id/cancel` cancels an eligible scheduled order and releases its holds. The delivery schedule list is at `GET /api/delivery-schedules`, and delivery order commands are under `/api/delivery-orders`. Store workers see deliveries and item quantities in their assigned warehouses with the related delivery permissions.

The draft order rollout requires no backfill for existing orders, schedules, reservations or customer references. See the [permission sync instructions](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md).
