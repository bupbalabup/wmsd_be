import { respondWithData } from "../../shared/utils/catchAsync.js";
import { PO_DIRECT_PERMISSION } from "../../shared/utils/purchase-permissions.js";
import {
  getReplenishmentProductOptions,
  searchReplenishmentProducts,
} from "../replenishments/replenishment.commands.js";
import * as service from "./purchase-order.service.js";
import * as commands from "./purchase-order.commands.js";

import { previewSupplierEmail, sendSupplierEmail } from './supplier-email.js';

export const previewEmail = respondWithData(req => previewSupplierEmail(req.user, req.validated.params.id));
export const sendEmail = respondWithData(req => sendSupplierEmail(req.user, req.validated.params.id, req.validated.body));
export const list = respondWithData((req) =>
  service.listPurchaseOrders(req.user, req.validated.query),
);
export const supplierOptions = respondWithData((req) =>
  service.listPurchaseOrderSupplierOptions(req.user, req.validated.query),
);
export const searchProducts = respondWithData((req) =>
  searchReplenishmentProducts(req.user, req.validated.query.q, {
    permission: PO_DIRECT_PERMISSION,
  }),
);
export const productOptions = respondWithData((req) =>
  getReplenishmentProductOptions(req.user, req.validated.params.productId, {
    permission: PO_DIRECT_PERMISSION,
    includePriceUnits: true,
  }),
);
export const warehouseOptions = respondWithData((req) =>
  service.listDirectPurchaseOrderWarehouses(req.user),
);
export const get = respondWithData((req) =>
  service.getPurchaseOrder(req.user, req.validated.params.id),
);
export const create = respondWithData((req) =>
  commands.createPurchaseOrder(req.user, req.validated.body),
);
export const update = respondWithData((req) =>
  commands.updatePurchaseOrder(
    req.user,
    req.validated.params.id,
    req.validated.body,
  ),
);
export const confirm = respondWithData((req) =>
  commands.confirmPurchaseOrder(
    req.user,
    req.validated.params.id,
    req.validated.body,
  ),
);
export const rescheduleExpectedOn = respondWithData((req) =>
  commands.rescheduleExpectedOn(
    req.user,
    req.validated.params.id,
    req.validated.body,
  ),
);
export const closeRemainder = respondWithData((req) =>
  commands.closeRemainder(
    req.user,
    req.validated.params.id,
    req.validated.body,
  ),
);
export const reopen = respondWithData((req) =>
  commands.reopenPurchaseOrder(
    req.user,
    req.validated.params.id,
    req.validated.body,
  ),
);
export const returnToDraft = respondWithData((req) =>
  commands.returnPurchaseOrderToDraft(
    req.user,
    req.validated.params.id,
    req.validated.body,
  ),
);
export const cancel = respondWithData((req) =>
  commands.cancelPurchaseOrder(
    req.user,
    req.validated.params.id,
    req.validated.body,
  ),
);
