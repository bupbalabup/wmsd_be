import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import checkPermission from "../../middlewares/permission.js";
import { validate } from "../../middlewares/validate.js";
import {
  productOptionParamsSchema,
  productSearchSchema,
} from "../../shared/utils/product-options.validation.js";
import * as controller from "./sales-order.controller.js";
import {
  cancelOrderSchema,
  closeShortSchema,
  createOrderSchema,
  createSalesGoodsIssueSchema,
  orderStatusSchema,
  salesAvailabilitySchema,
  updateOrderSchema,
} from "./sales-order.validation.js";

const salesOrderRouter = Router();
salesOrderRouter.use(authenticate);

// Retired legacy options endpoint: bypass /:id so every caller receives 404 instead of 400/403.
salesOrderRouter.get("/options", (_req, _res, next) => next("router"));
salesOrderRouter.get(
  "/options/products",
  checkPermission(controller.PRODUCT_OPTION_ACCESS.permission),
  validate(productSearchSchema),
  controller.searchProducts,
);
salesOrderRouter.get(
  "/options/products/:productId",
  checkPermission(controller.PRODUCT_OPTION_ACCESS.permission),
  validate(productOptionParamsSchema),
  controller.getProduct,
);

salesOrderRouter.get("/", checkPermission("sales_order:read"), controller.list);
salesOrderRouter.post(
  "/",
  checkPermission("sales_order:create"),
  validate(createOrderSchema),
  controller.create,
);
salesOrderRouter.post(
  "/availability",
  checkPermission("sales_order:create"),
  validate(salesAvailabilitySchema),
  controller.availability,
);
salesOrderRouter.post(
  "/:id/confirm",
  checkPermission("sales_order:update"),
  validate(orderStatusSchema),
  controller.confirm,
);
salesOrderRouter.post(
  "/:id/reopen",
  checkPermission("sales_order:update"),
  validate(orderStatusSchema),
  controller.reopen,
);
salesOrderRouter.post(
  "/:id/close-short",
  checkPermission("sales_order:update"),
  validate(closeShortSchema),
  controller.closeShort,
);
salesOrderRouter.post(
  "/:id/goods-issues",
  checkPermission("sales_order:update"),
  validate(createSalesGoodsIssueSchema),
  controller.createGoodsIssue,
);
salesOrderRouter.put(
  "/:id",
  checkPermission("sales_order:update"),
  controller.requireOwnedSalesOrder,
  validate(updateOrderSchema),
  controller.update,
);
salesOrderRouter.post(
  "/:id/update",
  checkPermission("sales_order:update"),
  controller.requireOwnedSalesOrder,
  validate(updateOrderSchema),
  controller.update,
);
salesOrderRouter.post(
  "/:id/cancel",
  checkPermission("sales_order:cancel"),
  controller.requireOwnedSalesOrder,
  validate(cancelOrderSchema),
  controller.cancel,
);
salesOrderRouter.get(
  "/:id",
  checkPermission("sales_order:read"),
  controller.detail,
);

export default salesOrderRouter;
