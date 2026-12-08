import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import checkPermission from "../../middlewares/permission.js";
import { validate } from "../../middlewares/validate.js";
import { empty, schema } from "../../shared/utils/command-validation.js";
import {
  PO_CREATE_PERMISSIONS,
  PO_DIRECT_PERMISSION,
  PO_MANAGE_PERMISSIONS,
} from "../../shared/utils/purchase-permissions.js";
import {
  replenishmentProductOptionsSchema,
  replenishmentProductSearchSchema,
} from "../replenishments/replenishment.validation.js";
import * as controller from "./purchase-order.controller.js";
import * as validation from "./purchase-order.validation.js";

const router = Router();
router.use(authenticate);

router.get(
  "/",
  checkPermission("purchase_order:read"),
  validate(validation.listPurchaseOrdersSchema),
  controller.list,
);
router.get(
  "/supplier-options",
  checkPermission("purchase_order:read"),
  validate(validation.purchaseOrderSupplierOptionsSchema),
  controller.supplierOptions,
);
router.get(
  "/product-options",
  checkPermission(PO_DIRECT_PERMISSION),
  validate(replenishmentProductSearchSchema),
  controller.searchProducts,
);
router.get(
  "/product-options/:productId",
  checkPermission(PO_DIRECT_PERMISSION),
  validate(replenishmentProductOptionsSchema),
  controller.productOptions,
);
router.get(
  "/warehouse-options",
  checkPermission(PO_DIRECT_PERMISSION),
  validate(schema(empty, empty)),
  controller.warehouseOptions,
);
router.get(
  "/:id",
  checkPermission("purchase_order:read"),
  validate(validation.getPurchaseOrderSchema),
  controller.get,
);
router.post(
  "/",
  checkPermission(PO_CREATE_PERMISSIONS),
  validate(validation.createPurchaseOrderSchema),
  controller.create,
);
router.get('/:id/supplier-email', checkPermission(PO_MANAGE_PERMISSIONS),
  validate(validation.getPurchaseOrderSchema), controller.previewEmail);
router.post('/:id/supplier-email', checkPermission(PO_MANAGE_PERMISSIONS),
  validate(validation.sendSupplierEmailSchema), controller.sendEmail);
router.put(
  "/:id",
  checkPermission(PO_MANAGE_PERMISSIONS),
  validate(validation.updatePurchaseOrderSchema),
  controller.update,
);
router.post(
  "/:id/confirm",
  checkPermission(PO_MANAGE_PERMISSIONS),
  validate(validation.confirmPurchaseOrderSchema),
  controller.confirm,
);
router.post(
  "/:id/expected-on",
  checkPermission(PO_MANAGE_PERMISSIONS),
  validate(validation.rescheduleExpectedOnSchema),
  controller.rescheduleExpectedOn,
);
router.post(
  "/:id/close-remainder",
  checkPermission(PO_MANAGE_PERMISSIONS),
  validate(validation.closeRemainderSchema),
  controller.closeRemainder,
);
router.post(
  "/:id/reopen",
  checkPermission(PO_MANAGE_PERMISSIONS),
  validate(validation.reopenPurchaseOrderSchema),
  controller.reopen,
);
router.post(
  "/:id/return-to-draft",
  checkPermission(PO_MANAGE_PERMISSIONS),
  validate(validation.cancelPurchaseOrderSchema),
  controller.returnToDraft,
);
router.post(
  "/:id/cancel",
  checkPermission(PO_MANAGE_PERMISSIONS),
  validate(validation.cancelPurchaseOrderSchema),
  controller.cancel,
);

export default router;
