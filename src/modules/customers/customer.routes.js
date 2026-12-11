import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middlewares/auth.js';
import checkPermission from '../../middlewares/permission.js';
import { validate } from '../../middlewares/validate.js';
import { objectIdString } from '../../shared/utils/domain.js';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import { phoneKey } from '../../shared/utils/customer-phone.js';
import * as service from './customer.service.js';

const contact = z.object({
  name: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(30).transform(phoneKey).pipe(z.string({ error: 'Số điện thoại không hợp lệ' })),
  address: z.string().trim().max(500).nullish().transform(value => value || null),
}).strict();
const list = z.object({ query: z.object({
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict() });
const update = z.object({
  params: z.object({ id: objectIdString }),
  body: contact.extend({ expectedUpdatedAt: z.iso.datetime({ offset: true }) }),
});

const router = Router();
router.use(authenticate);
router.get('/', checkPermission('customer:read'), validate(list), catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await service.listCustomers(req.user, req.validated.query) });
}));
router.post('/', checkPermission('customer:create'), validate(z.object({ body: contact })), catchAsync(async (req, res) => {
  formatApiResponse(res, { statusCode: 201, data: await service.createCustomer(req.user, req.validated.body) });
}));
router.put('/:id', checkPermission('customer:update'), validate(update), catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await service.updateCustomer(req.user, req.validated.params.id, req.validated.body) });
}));

export default router;
