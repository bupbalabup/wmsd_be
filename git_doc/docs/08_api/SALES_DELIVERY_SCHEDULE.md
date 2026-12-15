# Sales order delivery schedule

> **RETIRED CONTRACT (14/12/2026)**: Hợp đồng lịch giao cũ (`/delivery-schedules`, `/delivery-orders`, `/outbound-deliveries` và trường `header.flow`) đã bị gỡ bỏ. Toàn bộ đơn bán chạy theo một luồng thống nhất tại [hợp đồng đơn bán](sales-orders/README.md). Nội dung bên dưới chỉ giữ để đối chiếu lịch sử.

This historical contract applied to scheduled orders prior to the 14/12/2026 unification. See the active [sales order contract](sales-orders/README.md).

A scheduled order has one schedule. Its FIFO reservations point to the `LG` schedule ID paired with the order number. Legacy orders with no schedule still use their direct goods issues or issue requests. Requests to issue directly, edit the remainder, or cancel the remainder of a scheduled order are rejected.

`PUT /api/sales-orders/:id` updates a scheduled order and its editable deliveries. `POST /api/sales-orders/:id/update` is the same command for clients that send document commands as POST (same body and `sales_order:update` permission). From 26/11/2026 the update is rejected with "Yêu cầu đã có chứng từ tham chiếu (…), không sửa được" once any non-cancelled, non-rejected goods issue (line `salesOrderItemId` or `header.salesOrderId`), delivery order or warehouse issue request references the request. Short stock no longer rejects an update: the free stock is reserved and the shortage is written to `note`.

Historical behavior (retired): when a schedule update left stock short, every active OWNER and ACCOUNTANT user received an in-app notification of type `SALES_SHORTAGE` (source `sales_orders`, link `/orders/:id`). Active orders now use `POST /api/sales-orders/:id/cancel` in `sales-orders/README.md`, while `/delivery-schedules`, `/delivery-orders`, and `/outbound-deliveries` have been removed.

The draft order rollout requires no backfill for existing orders, schedules, reservations or customer references. See the [permission sync instructions](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md).
