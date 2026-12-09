# Notification inbox API

The notification bell uses the inbox routes to list notifications, count unread items, and mark them read. Responses use the standard API envelope and set `Cache-Control: no-store` on success. See the [notification router](../../../src/modules/notifications/routes.js) and its [source access checks](../../../src/modules/notifications/sources.js).

## Replenishment requests edited after approval

An `UPDATE_REPLENISHMENT` event with `statusBefore: APPROVED` notifies users in the RR warehouse scope. Users with `replenishment_request:approve` receive “Đề nghị đã duyệt được sửa, chờ duyệt lại”. Users with `purchase_order:create` receive “Đề nghị đã sửa sau duyệt, tạm chưa lập đơn được”. The message contains the RR number. The rule applies only to an edit after approval.

## Put-away requests

Posting purchase receipts, receiving goods inspections and receiving warehouse transfers notify active warehouse staff assigned to the receiving warehouse when an open put-away task exists. Creating a missing transfer put-away task also triggers the notice. The receiving staff member is included. The bell opens the task at `/transfer-tasks/:id`. Picking tasks and receipts without a put-away task generate no put-away notice.

## Return workflow notifications

Return submissions open the customer or supplier request for owner review. Customer approval sends the requester to the parent request and sends warehouse inspectors to `/returns/:id?inspection=inspect`. A verified supplier agreement opens `/supplier-returns/:id?inspection=supplier` when inspection is required. Confirming a customer inspection that creates a draft receipt sends users with posting access to `/receipts/:id?kind=CUSTOMER_RETURN`.

The inbox and email use the same destination builder. The inbox checks the recipient's current warehouse and permissions whenever it lists or counts a notification. Inspection links also require the permission for the linked action. Draft receipt notices require customer-return receipt access and `customer_return:post`.

## Mark all as read

`POST /api/notifications/read-all` accepts an authenticated request with no body and supports the optional `view=operational` query parameter. It requires both `notification:read` and `notification:mark_read`. The endpoint marks unread, unarchived notifications for the signed-in recipient across every page, using the same warehouse and source access checks as `GET /api/notifications/unread-count`.

The update sets `readAt` on the matched unread records and preserves existing read timestamps. A repeat request returns zero when no eligible unread records remain. The operation updates the notification inbox only.

| Status | Response |
| --- | --- |
| 200 | The response contains `data.markedCount`, a nonnegative integer equal to the number of notifications updated by the request. |
| 401 | The request lacks a valid authenticated session. |
| 403 | The authenticated user lacks either required permission. |

## Notification bell

The bell and the authenticated `/notifications` page start with `GET /api/notifications?after=start&limit=6`. The response contains `items` and `nextCursor`. Selecting **Xem trước đó** sends the cursor as `after` with the same unread filter. A null cursor ends the list. Records are ordered by occurrence time and ID, newest first. Each batch checks source access and stops after finding one additional accessible record. Omitting `after` preserves numbered pages and the exact total. The unread badge requests `/api/notifications/unread-count?cap=100` for its 99+ display. Omitting the cap returns the exact count.

The dropdown shows **Đánh dấu tất cả đã đọc** beside **Chỉ chưa đọc** for users with permission to mark notifications. The action is unavailable when the unread count is zero. On success the bell refreshes the badge and the loaded pages. The bell and full inbox send `view=operational` on list, count and mark-all requests so hidden shortcuts are excluded from all three operations. The frontend sends `view=operational-with-transfers` when warehouse transfers are enabled. Clients that omit `view` retain the full accessible inbox. On failure the dropdown shows **Không cập nhật được trạng thái đã đọc.**

## Email đơn mua gửi nhà cung cấp

Người có quyền quản lý đơn tại kho nhận dùng `GET /api/purchase-orders/:id/supplier-email` để xem người nhận, tiêu đề và mẫu HTML. Đơn nháp, đang mở hoặc đã nhận một phần đều có thể gửi. Bản nháp được ghi rõ trong tiêu đề và nội dung. Khi người dùng bấm gửi, `POST` cùng đường dẫn nhận `fingerprint` và `operationKey`, kiểm tra lại thông tin hiện hành và gửi bản HTML kèm văn bản thuần qua SMTP. Hệ thống lấy địa chỉ từ hồ sơ NCC. Sự kiện SUPPLIER_ORDER_EMAIL lưu kết quả theo lượt gửi. Việc tạo, mở hoặc xem trước đơn không gửi thư.
