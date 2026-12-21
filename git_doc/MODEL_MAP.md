# Dữ liệu WMSD

[Tra nghiệp vụ](README.md) · [Đăng ký model](../src/models/registry-entries.js) · [Nguồn tên collection](../src/models/collections.js)

Bảng liệt kê từng collection trong ứng dụng. Nhấn tên model để xem trường, kiểu dữ liệu và chỉ mục. Một collection có thể lưu nhiều loại chứng từ. Sự tồn tại của một model không có nghĩa là có màn hình hoặc UC độc lập.

## Lần theo một giao dịch

1. Từ mã chứng từ, xác định đúng loại và kho. Lấy dòng nguồn theo định danh dòng, không ghép bằng tên sản phẩm.
2. Khi nhận hàng, lần theo `goods_receipts` → `internal_transfer_requirements` → `transfer_orders`. Từng lượt cất có thể tạo một giao dịch riêng. Với khách trả có quy cách, `POST /putaway/tasks/:id/confirm` nhận `destinations[].qtyBase` là tổng theo đơn vị gốc và `cartonQtyBase` là phần còn nguyên hộp tính theo cùng đơn vị. Lệnh lưu `items[].details.cartonQtyBase` để xác định lượng đã cất theo ô. Giá trị `0` là toàn bộ hàng lẻ. Dữ liệu cũ thiếu trường này không xác định được số hộp của từng lượt.
3. Từ `stock_transactions` đối chiếu lượng đi và đến. Kiểm tra số dư theo lô tại từng điểm giữ. Không cộng số dư hiện tại vào các lần biến động.
4. Khi cần giải thích ai làm gì, xem lịch sử duyệt và nhật ký. Kiểm tra mã thao tác khi người dùng gửi lại yêu cầu.

| Collection | Model | Dữ liệu cần tra |
|---|---|---|
| `conversions` | [Conversion](../src/models/conversion.model.js) | Phiên bản quy đổi đơn vị của sản phẩm và lô. |
| `categories` | [Category](../src/models/category.model.js) | Nhóm phân loại sản phẩm. |
| `users` | [User](../src/models/user.model.js) | Tài khoản, vai trò, trạng thái, phạm vi kho và phiên bản. |
| `roles` | [Role](../src/models/role.model.js) | Mã vai trò cố định. Quyền hiệu lực tính theo cấu hình quyền. |
| `warehouses` | [Warehouse](../src/models/warehouse.model.js) | Kho hoạt động, chiều cao, chính sách tải trọng và trạng thái khởi tạo. |
| `warehouse_locations` | [WarehouseLocation](../src/models/warehouse-location.model.js) | Ô, loại vị trí, tầng kệ, kích thước và giới hạn tải. |
| `products` | [Product](../src/models/product.model.js) | Mã hàng, thuộc tính, đơn vị gốc, kích thước và ngưỡng theo kho. |
| `suppliers` | [Supplier](../src/models/supplier.model.js) | Nhà cung cấp và trạng thái hợp tác. |
| `stock_holding_points` | [StockHoldingPoint](../src/models/stock-holding-point.model.js) | Điểm giữ hàng dùng làm khóa liên kết số dư với vị trí. |
| `inventory_balances` | [InventoryBalance](../src/models/inventory-balance.model.js) | Số dư theo điểm giữ, lô, quyền sở hữu và chất lượng. |
| `stock_transactions` | [StockTransaction](../src/models/stock-transaction.model.js) | Giao dịch đã ghi sổ cùng các dòng dịch chuyển. |
| `stock_reservations` | [StockReservation](../src/models/stock-reservation.model.js) | Phần hàng dành cho một nhu cầu và lượng đã dùng hoặc nhả. Với lệnh chuyển vị trí, `demandRef` và `executionRef` cùng trỏ đến dòng lệnh, `balanceId` chỉ số dư nguồn. |
| `supply_allocations` | [SupplyAllocation](../src/models/supply-allocation.model.js) | Liên kết lượng cung với nhu cầu. |
| `approval_history` | [ApprovalHistory](../src/models/approval-history.model.js) | Người duyệt, nội dung quyết định và phiên bản được duyệt. |
| `attachments` | [Attachment](../src/models/attachment.model.js) | Thông tin tệp và liên kết chứng từ. |
| `return_quantity_claims` | [ReturnQuantityClaim](../src/models/return-quantity-claim.model.js) | Lượng đang được yêu cầu trả theo dòng nguồn. |
| `stocktake_snapshots` | [StocktakeSnapshot](../src/models/stocktake-snapshot.model.js) | Số sổ của dòng tại thời điểm kiểm kê. |
| `stocktake_counts` | [StocktakeCount](../src/models/stocktake-count.model.js) | Từng lần kiểm đếm gắn với dòng, người đếm và thời gian. |
| `stocktake_location_locks` | [StocktakeLocationLock](../src/models/stocktake-location-lock.model.js) | Các ô đang bị khóa bởi phiên kiểm kê. |
| `notifications` | [Notification](../src/models/notification.model.js) | Thông báo theo người nhận và trạng thái đọc. `emailDelivery` hỗ trợ `PROCESSING`, `leaseToken`, `leaseUntil` và `nextAttemptAt` để gửi email an toàn chống gửi trùng và thử lại giãn cách; kèm chỉ mục hàng đợi email (`emailDelivery.status`, `archivedAt`, `emailDelivery.nextAttemptAt`, `occurredAt`) và chỉ mục cảnh báo tồn thấp (`conditionKey`, `conditionState`, `recipientId`). |
| `audit_logs` | [AuditLog](../src/models/audit-log.model.js) | Nhật ký thao tác và nội dung phiên bản phiếu OTHER đã lưu. |
| `system_events` | [SystemEvent](../src/models/system-event.model.js) | Sự kiện nghiệp vụ dùng cho xử lý sau giao dịch. |
| `operation_records` | [OperationRecord](../src/models/operation-record.model.js) | Dấu vết thực thi để nhận diện yêu cầu gửi lại. |
| `return_source_locks` | [ReturnSourceLock](../src/models/return-source-lock.model.js) | Kiểm soát thay đổi đồng thời trên nguồn hàng trả. |
| `external_references` | [ExternalReference](../src/models/external-reference.model.js) | Tham chiếu chứng từ ngoài hệ thống và thông tin xác minh. |
| `product_batches` | [ProductBatch](../src/models/product-batch.model.js) | Lô sản xuất của sản phẩm cùng trạng thái xác minh. |
| `replenishment_requests` | [ReplenishmentRequest](../src/models/replenishment-request.model.js) | Nhu cầu bổ sung và lượng được duyệt. |
| `purchase_orders` | [PurchaseOrder](../src/models/purchase-order.model.js) | Đơn mua và số lượng theo từng dòng nguồn. |
| `goods_arrivals` | [GoodsArrival](../src/models/goods-arrival.model.js) | Thông tin đợt giao hàng tại kho. |
| `goods_inspections` | [GoodsInspection](../src/models/goods-inspection.model.js) | Kết quả kiểm nhận theo đợt giao. |
| `goods_receipts` | [GoodsReceipt](../src/models/goods-receipt.model.js) | Phiếu nhập dùng chung, phân biệt nguồn bằng documentKind. |
| `transfer_orders` | [TransferOrder](../src/models/transfer-order.model.js) | Lệnh kho phân loại theo taskKind. `destinationReservations` lưu chỗ giữ tại ô đích. `receiptLineId` trỏ đến dòng lệnh với RELOCATE và dòng phiếu nhận với PUTAWAY. |
| `internal_transfer_requirements` | [InternalTransferRequirement](../src/models/internal-transfer-requirement.model.js) | Yêu cầu nội bộ nối phiếu nhập với lệnh cất. |
| `customer_requests` | [CustomerRequest](../src/models/customer-request.model.js) | Yêu cầu khách hàng và phần nhu cầu theo sản phẩm. |
| `warehouse_issue_requests` | [WarehouseIssueRequest](../src/models/warehouse-issue-request.model.js) | Yêu cầu xuất kho liên kết ở các luồng có dùng chứng từ này. |
| `delivery_orders` | [DeliveryOrder](../src/models/delivery-order.model.js) | Chứng từ giao hàng liên quan khi có. |
| `delivery_schedules` | [DeliverySchedule](../src/models/delivery-schedule.model.js) | Lịch giao hàng liên kết khi có. |
| `sales_goods_issues` | [SalesGoodsIssue](../src/models/sales-goods-issue.model.js) | Phiếu xuất bán và nguồn xuất theo lô, vị trí. |
| `stock_scrap_records` | [StockScrapRecord](../src/models/stock-scrap-record.model.js) | Chứng từ loại bỏ hàng đã ghi trước khi bỏ nghiệp vụ hàng lỗi. Chỉ còn đọc trong truy vết lô với quyền `stock_movement:read`; không còn lệnh tạo mới. |
| `stocktakes` | [Stocktake](../src/models/stocktake.model.js) | Phiếu kiểm kê, phạm vi, lần đối chiếu và kết quả chốt. |
| `stock_adjustments` | [StockAdjustment](../src/models/stock-adjustment.model.js) | Điều chỉnh được ghi nhận khi chốt chênh lệch. |
| `failed_deliveries` | [FailedDelivery](../src/models/failed-delivery.model.js) | Bản ghi giao không thành công trong dữ liệu có luồng giao hàng. |
| `stock_quality_changes` | [StockQualityChange](../src/models/stock-quality-change.model.js) | Chứng từ đổi phân loại chất lượng đã ghi trước khi bỏ nghiệp vụ hàng lỗi. Chỉ còn đọc trong truy vết lô với quyền `stock_movement:read`; không còn lệnh tạo mới. |
| `customer_returns` | [CustomerReturn](../src/models/customer-return.model.js) | Đề nghị khách trả và các lần tiếp nhận. `header.wasSubmitted` đánh dấu đề nghị đã từng gửi duyệt. |
| `supplier_returns` | [SupplierReturn](../src/models/supplier-return.model.js) | Đề nghị trả nhà cung cấp và tiến độ thực hiện. `header.wasSubmitted` phân biệt nháp đã gửi và nháp riêng của người lập. |
| `supplier_return_issues` | [SupplierReturnIssue](../src/models/supplier-return-issue.model.js) | Phiếu xuất trả theo đơn trả nhà cung cấp. |
| `custody_receipts` | [CustodyReceipt](../src/models/custody-receipt.model.js) | Phiếu nhận hàng giữ hộ. |
| `custody_releases` | [CustodyRelease](../src/models/custody-release.model.js) | Chứng từ giải phóng hoặc trả hàng giữ hộ. |
| `stock_reversals` | [StockReversal](../src/models/stock-reversal.model.js) | Giao dịch đảo và liên kết giao dịch gốc. |
| `opening_stocks` | [OpeningStock](../src/models/opening-stock.model.js) | Phiếu khai báo và ghi nhận số dư khởi tạo. |
| `stocktake_plans` | [StocktakePlan](../src/models/stocktake-plan.model.js) | Lịch kiểm kê định kỳ và mốc sinh phiếu. |
| `app_settings` | [AppSetting](../src/models/app-setting.model.js) | Thông số vận hành của hệ thống. |
| `error_logs` | [ErrorLog](../src/models/error-log.model.js) | Bản ghi lỗi kỹ thuật và trạng thái xử lý. |

**Chuyển dữ liệu đề nghị trả hàng cũ.** Trước khi chạy phiên bản mới, dừng ghi và sao lưu. Với MongoDB cục bộ, đặt `MONGODB_URI` đúng cơ sở dữ liệu, chạy `node scripts/return-review-drafts.mjs` để xem số lượng rồi thêm `--apply` để chuyển `REVISION_REQUIRED` sang `DRAFT` trong cả hai bảng trả hàng. Mỗi bản ghi được đặt `header.wasSubmitted = true`, tăng `version` một lần và giữ nguyên người lập cùng lịch sử. Kiểm tra lại số lượng còn lại bằng 0. Với môi trường từ xa, áp dụng cùng phép cập nhật có điều kiện trong quy trình triển khai của môi trường đó.
