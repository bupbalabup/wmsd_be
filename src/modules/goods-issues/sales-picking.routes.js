import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middlewares/auth.js';
import checkPermission from '../../middlewares/permission.js';
import { ApiError } from '../../shared/utils/ApiError.js';
import { decimalStringSchema } from '../../shared/utils/domain.js';
import { detailParams, objectId, operation } from '../../shared/utils/document-query.validation.js';
import { confirmIssuePicking } from './goods-issue.controller.js';

const confirmPickingBody = operation.extend({
  lines: z.array(z.object({ lineId: objectId, qtyBase: decimalStringSchema({ positive: true }) }).strict()).min(1).max(200),
}).strict();

const parse = (schema, value) => {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiError(400, 'ID hoặc bộ lọc không hợp lệ');
  return result.data;
};

const salesPickingRouter = Router();
salesPickingRouter.use(authenticate);
salesPickingRouter.post(
  '/:id/confirm',
  checkPermission('picking_task:confirm'),
  (req, _res, next) => {
    req.validated = {
      params: parse(detailParams, req.params),
      body: parse(confirmPickingBody, req.body),
    };
    next();
  },
  confirmIssuePicking,
);

export default salesPickingRouter;
