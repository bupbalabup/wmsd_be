import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import checkPermission from "../../middlewares/permission.js";
import { validate } from "../../middlewares/validate.js";
import {
  productOptionParamsSchema,
  productOptionBatchSchema,
  productSearchSchema,
} from "../../shared/utils/product-options.validation.js";
import * as controller from "./customer-request.controller.js";
import {
  confirmOrderSchema,
  createOrderSchema,
  createSalesGoodsIssueSchema,
  orderStatusSchema,
  reasonOrderSchema,
  salesAvailabilitySchema,
  updateOrderSchema,
} from "./customer-request.validation.js";

const customerRequestRouter = Router();
customerRequestRouter.use(authenticate);

// Retired legacy options endpoint: bypass /:id so every caller receives 404 instead of 400/403.
customerRequestRouter.get("/options", (_req, _res, next) => next("router"));
customerRequestRouter.get(
  "/options/products",
  checkPermission(controller.PRODUCT_OPTION_ACCESS.permission),
  validate(productSearchSchema),
  controller.searchProducts,
);
customerRequestRouter.post(
  "/options/products",
  checkPermission(controller.PRODUCT_OPTION_ACCESS.permission),
  validate(productOptionBatchSchema),
  controller.productBatch,
);
customerRequestRouter.get(
  "/options/products/:productId",
  checkPermission(controller.PRODUCT_OPTION_ACCESS.permission),
  validate(productOptionParamsSchema),
  controller.getProduct,
);

customerRequestRouter.get(
  "/",
  checkPermission("customer_request:read"),
  controller.list,
);
customerRequestRouter.post(
  "/",
  checkPermission("customer_request:create"),
  validate(createOrderSchema),
  controller.create,
);
customerRequestRouter.post(
  "/availability",
  checkPermission("customer_request:create"),
  validate(salesAvailabilitySchema),
  controller.availability,
);
customerRequestRouter.post(
  "/:id/confirm",
  checkPermission("customer_request:update"),
  validate(confirmOrderSchema),
  controller.confirm,
);
customerRequestRouter.post(
  "/:id/approve",
  checkPermission("customer_request:approve"),
  validate(orderStatusSchema),
  controller.approve,
);
customerRequestRouter.post(
  "/:id/request-revision",
  checkPermission("customer_request:approve"),
  validate(reasonOrderSchema),
  controller.requestRevision,
);
customerRequestRouter.post(
  "/:id/reopen",
  checkPermission("customer_request:update"),
  validate(orderStatusSchema),
  controller.reopen,
);
customerRequestRouter.post(
  "/:id/close-short",
  checkPermission("customer_request:update"),
  validate(reasonOrderSchema),
  controller.closeShort,
);
customerRequestRouter.post(
  "/:id/goods-issues",
  checkPermission("customer_request:update"),
  validate(createSalesGoodsIssueSchema),
  controller.createGoodsIssue,
);
customerRequestRouter.put(
  "/:id",
  checkPermission("customer_request:update"),
  controller.requireCustomerRequestWrite,
  validate(updateOrderSchema),
  controller.update,
);
customerRequestRouter.post(
  "/:id/update",
  checkPermission("customer_request:update"),
  controller.requireCustomerRequestWrite,
  validate(updateOrderSchema),
  controller.update,
);
customerRequestRouter.post(
  "/:id/cancel",
  checkPermission("customer_request:cancel"),
  controller.requireCustomerRequestWrite,
  validate(reasonOrderSchema),
  controller.cancel,
);
customerRequestRouter.get(
  "/:id/activity",
  checkPermission("customer_request:read"),
  controller.activity,
);
customerRequestRouter.get(
  "/:id",
  checkPermission("customer_request:read"),
  controller.detail,
);

export default customerRequestRouter;
