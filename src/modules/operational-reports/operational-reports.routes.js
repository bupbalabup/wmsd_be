import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middlewares/auth.js';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import { validationError } from '../../shared/utils/ApiError.js';
import { objectId } from '../../shared/utils/document-query.validation.js';
import { ALL_GROUPS, operationalReport, reportOptions } from './operational-reports.service.js';

export const warehouseIdsParam = z.string()
    .transform(value => [...new Set(value.split(',').map(id => id.trim().toLowerCase()))])
    .pipe(z.array(objectId).max(20))
    .optional();

export const reportQuery = z.object({
  group: z.enum(ALL_GROUPS).default('stockBalance'),
  warehouseIds: warehouseIdsParam,
  productId: objectId.optional(),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
}).strict().refine(({ from, to }) => new Date(from) <= new Date(to));

const router = Router();
router.use(authenticate);
router.get('/options', catchAsync(async (req, res) => formatApiResponse(res, { data: await reportOptions(req.user) })));
router.get('/', catchAsync(async (req, res) => {
  const parsed = reportQuery.safeParse(req.query);
  if (!parsed.success) throw validationError('Bộ lọc báo cáo không hợp lệ');
  formatApiResponse(res, { data: await operationalReport(req.user, parsed.data) });
}));
export default router;
