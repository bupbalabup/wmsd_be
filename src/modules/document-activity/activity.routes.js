import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middlewares/auth.js';
import checkPermission from '../../middlewares/permission.js';
import { validate } from '../../middlewares/validate.js';
import { GoodsReceipt } from '../../models/runtime.js';
import { respondWithData } from '../../shared/utils/catchAsync.js';
import { documentIdentifier } from '../../shared/utils/document-id.validation.js';
import { findPurchase } from '../../shared/utils/purchase-core.js';
import { readIssueSource } from '../goods-issues/goods-issue.service.js';
import { authorizeReceiptRead } from '../goods-receipts/goods-receipt.service.js';
import { readOpeningStock } from '../opening-stock/service.js';
import { readRequest } from '../replenishments/replenishment.commands.js';
import { resources, scoped as readReturn } from '../return-workflows/native.shared.js';
import { scoped as readStocktake } from '../stocktake-closure/stocktake-commands.service.js';
import { scopedPlan } from '../stocktake-plans/stocktake-plan.service.js';
import { documentActivity } from './activity.service.js';

const router = Router();
const schema = z.object({ params: z.object({ id: documentIdentifier }) });

// Resolve the actual subject through the same scoped readers as document details.
// Never accept an audit subject type or a related document ID from the client.
function register(path, permission, read) {
  router.get(`/${path}/:id/activity`, authenticate, ...(permission ? [checkPermission(permission)] : []),
    validate(schema), respondWithData(async req => {
      const doc = await read(req.user, req.validated.params.id);
      return documentActivity(doc);
    }));
}

const purchase = kind => (user, id) => findPurchase(id, user, null, { kind, readOnly: true });
register('purchase-orders', 'purchase_order:read', purchase('PO'));
register('goods-inspections', 'goods_receipt_inspection:read', purchase('INSPECTION'));
register('custody-receipts', 'goods_receipt_inspection:read', purchase('CUSTODY_RECEIPT'));
register('custody-releases', 'goods_receipt_inspection:read', purchase('CUSTODY_RELEASE'));
register('replenishments', 'replenishment_request:read', (user, id) => readRequest(id, user));
register('opening-stocks', 'opening_stock:read', (user, id) => readOpeningStock(id, user));
register('stocktake-plans', 'stocktake:read', scopedPlan);
register('stocktakes', 'stocktake:read', readStocktake);
register('goods-issues', 'goods_issue:read', async (user, id) => (await readIssueSource(user, id)).issue);
register('goods-receipts', null, async (user, id) => {
  const doc = await GoodsReceipt.findById(id);
  await authorizeReceiptRead(user, doc);
  return doc;
});
for (const [path, [Model, permission]] of Object.entries(resources)) {
  // Return requests have their own history with the data before and after (return-workflows/workflow.routes.js).
  // This router is mounted first, so registering them here would hide it.
  if (['customer-returns', 'supplier-returns'].includes(path)) continue;
  register(path, permission, (user, id) => readReturn(Model, id, user, undefined, permission));
}

export default router;
