import mongoose from "mongoose";
import { registerModels } from "./registry.js";
export const models = registerModels(mongoose.connection);
// 12/12/2026: units of measure are a fixed list, not a collection (see shared/utils/units.js).
export const Conversion = models.get("conversions");
export const Category = models.get("categories");
export const User = models.get("users");
export const Role = models.get("roles");
export const Warehouse = models.get("warehouses");
export const WarehouseLocation = models.get("warehouse_locations");
export const Product = models.get("products");
export const Supplier = models.get("suppliers");
export const StockHoldingPoint = models.get("stock_holding_points");
export const InventoryBalance = models.get("inventory_balances");
export const StockTransaction = models.get("stock_transactions");
export const StockReservation = models.get("stock_reservations");
export const SupplyAllocation = models.get("supply_allocations");
export const ApprovalHistory = models.get("approval_history");
export const Attachment = models.get("attachments");
export const ReturnQuantityClaim = models.get("return_quantity_claims");
export const StocktakeSnapshot = models.get("stocktake_snapshots");
export const StocktakeCount = models.get("stocktake_counts");
export const StocktakeLocationLock = models.get("stocktake_location_locks");
export const Notification = models.get("notifications");
export const AuditLog = models.get("audit_logs");
export const SystemEvent = models.get("system_events");
export const OperationRecord = models.get("operation_records");
export const ReturnSourceLock = models.get("return_source_locks");
export const ExternalReference = models.get("external_references");
export const ProductBatch = models.get("product_batches");
export const ReplenishmentRequest = models.get("replenishment_requests");
export const PurchaseOrder = models.get("purchase_orders");
export const GoodsArrival = models.get("goods_arrivals");
export const GoodsInspection = models.get("goods_inspections");
export const GoodsReceipt = models.get("goods_receipts");
export const PurchaseReceipt = mongoose.connection.model("PurchaseReceipt");
export const TransferOrder = models.get("transfer_orders");
export const InternalTransferRequirement = models.get(
  "internal_transfer_requirements",
);
export const CustomerRequest = models.get("customer_requests");
export const WarehouseIssueRequest = models.get("warehouse_issue_requests");
export const DeliveryOrder = models.get("delivery_orders");
export const DeliverySchedule = models.get("delivery_schedules");
export const SalesGoodsIssue = models.get("sales_goods_issues");
export const DefectReport = models.get("defect_reports");
export const StockScrapRecord = models.get("stock_scrap_records");
export const Stocktake = models.get("stocktakes");
export const StocktakePlan = models.get("stocktake_plans");
export const StockAdjustment = models.get("stock_adjustments");
export const FailedDelivery = models.get("failed_deliveries");
export const FailedDeliveryReceipt = mongoose.connection.model(
  "FailedDeliveryReceipt",
);
export const StockQualityChange = models.get("stock_quality_changes");
export const CustomerReturn = models.get("customer_returns");
export const CustomerReturnReceipt = mongoose.connection.model(
  "CustomerReturnReceipt",
);
export const OtherGoodsReceipt = mongoose.connection.model("OtherGoodsReceipt");
export const SupplierReturn = models.get("supplier_returns");
export const SupplierReturnIssue = models.get("supplier_return_issues");
export const CustodyReceipt = models.get("custody_receipts");
export const CustodyRelease = models.get("custody_releases");
export const StockReversal = models.get("stock_reversals");
export const OpeningStock = models.get("opening_stocks");
export const AppSetting = models.get("app_settings");
export const ErrorLog = models.get("error_logs");
