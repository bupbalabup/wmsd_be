import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.js';
import checkPermission from '../../middlewares/permission.js';
import { ApiError } from '../../shared/utils/ApiError.js';
import { detailParams } from '../../shared/utils/document-query.validation.js';
import * as schemas from './goods-issue.validation.js';
import * as controller from './goods-issue.controller.js';

const validateIssue = (fields) => (req, _res, next) => {
  const parsed = {};
  for (const [field, schema] of Object.entries(fields)) {
    const result = schema.safeParse(req[field]);
    if (!result.success) return next(new ApiError(400, 'Thông tin phiếu xuất hoặc bộ lọc không hợp lệ'));
    parsed[field] = result.data;
  }
  req.validated = parsed;
  next();
};

const router = Router();
router.use(authenticate);
const listQuery = validateIssue({ query: schemas.listQuery });
router.get('/', checkPermission('goods_issue:read'), listQuery, controller.list);
router.get('/:id', checkPermission('goods_issue:read'), validateIssue({ params: detailParams }), controller.detail);
router.put('/:id', checkPermission('goods_issue:update'), validateIssue({ params: detailParams, body: schemas.updateBody }), controller.update);
for (const [path, permission, schema, handler] of [
  ['approve', 'goods_issue:approve', schemas.cancelBody.pick({ idempotencyKey: true, expectedVersion: true }).strict(), controller.approve],
  ['cancel', 'goods_issue:update', schemas.cancelBody, controller.cancel],
  // 19/12/2026: Sales Staff release their draft to the warehouse queue.
  ['release', 'goods_issue:update', schemas.releaseBody, controller.release],
  ['post', 'goods_issue:post', schemas.postBody, controller.post],
]) {
  router.post(`/:id/${path}`, checkPermission(permission), validateIssue({ params: detailParams, body: schema }), handler);
}

export default router;
