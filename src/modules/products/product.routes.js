import { Router } from "express";
import multer from "multer";
import { getCatalog, saveCatalog } from "./product-catalog.js";
import { catchAsync } from "../../shared/utils/catchAsync.js";
import { formatApiResponse } from "../../shared/utils/ApiResponse.js";
import { authenticate, authorize } from "../../middlewares/auth.js";
import checkPermission from "../../middlewares/permission.js";
import { validate } from "../../middlewares/validate.js";
import { validationError } from "../../shared/utils/ApiError.js";
import * as controller from "./product.controller.js";
import * as validation from "./product.validation.js";
import { importCatalogueSchema } from "./product-import.validation.js";

const router = Router();
router.use(authenticate);

router.get("/catalog", authorize(["OWNER"]), checkPermission("product:read"), catchAsync(async (_req, res) => {
  formatApiResponse(res, { data: await getCatalog() });
}));
router.put("/catalog", authorize(["OWNER"]), checkPermission("product:update"), catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await saveCatalog(req.user, req.body) });
}));

const multerUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 5 },
}).array("images", 5);

const uploadProductImages = (req, res, next) => {
  multerUpload(req, res, (err) => {
    if (err) {
      if (err.name === "MulterError") {
        if (err.code === "LIMIT_FILE_SIZE") {
          return next(validationError("Dung lượng mỗi ảnh tối đa 5MB"));
        }
        if (err.code === "LIMIT_FILE_COUNT") {
          return next(validationError("Chỉ được gửi tối đa 5 ảnh"));
        }
        return next(validationError(`Lỗi tải ảnh: ${err.message}`));
      }
      return next(err);
    }
    next();
  });
};

const parseMultipartPayload = (req, _res, next) => {
  try {
    if (typeof req.body?.payload === "string") {
      const parsed = JSON.parse(req.body.payload);
      req.body = { ...parsed, ...req.body };
      delete req.body.payload;
    }
    next();
  } catch {
    next(validationError("Dữ liệu biểu mẫu không hợp lệ"));
  }
};

router.get(
  "/options",
  checkPermission("product:read"),
  validate(validation.productOptionsSchema),
  controller.options,
);
// Before the /:id routes. Lot rows additionally need product_lot:create (checked in the service).
router.post(
  "/import/preview",
  checkPermission("product:create"),
  validate(importCatalogueSchema),
  controller.importPreview,
);
router.post(
  "/import",
  checkPermission("product:create"),
  validate(importCatalogueSchema),
  controller.importCatalogue,
);
router.get(
  "/",
  checkPermission("product:read"),
  validate(validation.listProductsSchema),
  controller.list,
);
router.post(
  "/",
  checkPermission("product:create"),
  uploadProductImages,
  parseMultipartPayload,
  validate(validation.createProductSchema),
  controller.create,
);
router.get(
  "/:id/warehouse-policies",
  checkPermission("product:update"),
  validate(validation.listPoliciesSchema),
  controller.policies,
);
router.put(
  "/:id/warehouse-policies/:warehouseId",
  checkPermission("product:update"),
  validate(validation.configurePolicySchema),
  controller.configurePolicy,
);
router.get(
  "/:id/conversions",
  checkPermission("product:read"),
  validate(validation.listConversionsSchema),
  controller.conversions,
);
router.post(
  "/:id/conversions",
  checkPermission("product:update"),
  validate(validation.createConversionSchema),
  controller.createConversion,
);
router.get(
  "/:id",
  checkPermission("product:read"),
  validate(validation.productIdSchema),
  controller.detail,
);
router.put(
  "/:id",
  checkPermission("product:update"),
  validate(validation.updateProductSchema),
  controller.update,
);
router.get(
  "/:id/open-orders",
  checkPermission("product:update"),
  validate(validation.productIdSchema),
  controller.openOrders,
);
router.patch(
  "/:id/status",
  checkPermission("product:update"),
  validate(validation.changeProductStatusSchema),
  controller.changeStatus,
);

export default router;
