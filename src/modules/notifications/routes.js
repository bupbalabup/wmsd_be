import { Router } from 'express';
import { z } from 'zod';
import { Notification } from '../../models/runtime.js';
import { authenticate } from '../../middlewares/auth.js';
import checkPermission from '../../middlewares/permission.js';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import { notFoundError, validationError } from '../../shared/utils/ApiError.js';
import { canReadSource, isOperationalNotification, notificationHref } from './sources.js';

const router = Router();
const own = user => ({ recipientId: user._id, archivedAt: null });
const send = (res, data) => {
  res.set('Cache-Control', 'no-store');
  return formatApiResponse(res, { data });
};
const query = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(15),
  unread: z.enum(['true', 'false']).default('false'),
  view: z.enum(['operational']).optional(),
  after: z.union([z.literal('start'), z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z~[a-f\d]{24}$/i)
    .refine(value => Number.isFinite(Date.parse(value.split('~')[0])))]).optional(),
});

const unreadCountQuery = z.object({
  view: z.enum(['operational']).optional(),
  cap: z.enum(['100']).optional(),
});
const readAllQuery = z.object({
  view: z.enum(['operational']).optional(),
});

async function* visible(user, unread, after, view) {
  const filter = { ...own(user), ...(unread && { readAt: null }) };
  if (after && after !== 'start') {
    const [timestamp, id] = after.split('~');
    const occurredAt = new Date(timestamp);
    filter.$or = [{ occurredAt: { $lt: occurredAt } }, { occurredAt, _id: { $lt: id } }];
  }
  const accessCache = new Map();
  const cursor = Notification.find(filter)
    .sort({ occurredAt: -1, _id: -1 }).lean().cursor();
  try {
    for await (const item of cursor) {
      if (view && !isOperationalNotification(item)) continue;
      const cacheKey = `${item.sourceType}:${item.sourceId}:${item.targetAction ?? ''}:${item.type ?? ''}:${(item.warehouseIds ?? []).map(String).join(',')}`;
      let allowed = accessCache.get(cacheKey);
      if (allowed === undefined) {
        allowed = await canReadSource(user, item);
        accessCache.set(cacheKey, allowed);
      }
      if (allowed) yield item;
    }
  } finally {
    await cursor.close();
  }
}

router.use(authenticate);
router.get('/', checkPermission('notification:read'), catchAsync(async (req, res) => {
  const parsed = query.safeParse(req.query);
  if (!parsed.success) throw validationError('Bộ lọc thông báo không hợp lệ');
  const { page, limit, unread, after, view } = parsed.data;
  const items = [];
  let total = 0;
  for await (const item of visible(req.user, unread === 'true', after, view)) {
    if (after && items.length === limit) {
      const last = items[items.length - 1];
      return send(res, { items, nextCursor: last.occurredAt.toISOString() + '~' + last.id });
    }
    if (!after && (total++ < (page - 1) * limit || items.length === limit)) continue;
    items.push({ id: item._id, title: item.title, message: item.message,
      occurredAt: item.occurredAt, readAt: item.readAt ?? null,
      href: notificationHref(item) });
  }
  return send(res, after ? { items, nextCursor: null } : { items, page, limit, total });
}));

router.get('/unread-count', checkPermission('notification:read'), catchAsync(async (req, res) => {
  const parsed = unreadCountQuery.safeParse(req.query);
  if (!parsed.success) throw validationError('Bộ lọc thông báo không hợp lệ');
  const { view, cap } = parsed.data;
  let count = 0;
  let latestUnreadId = null;
  for await (const item of visible(req.user, true, undefined, view)) {
    latestUnreadId ??= item._id;
    count++;
    if (cap === '100' && count === 100) break;
  }
  return send(res, { count, latestUnreadId });
}));

router.post('/read-all', checkPermission('notification:read'), checkPermission('notification:mark_read'), catchAsync(async (req, res) => {
  const parsed = readAllQuery.safeParse(req.query);
  if (!parsed.success) throw validationError('Bộ lọc thông báo không hợp lệ');
  const ids = [];
  for await (const item of visible(req.user, true, undefined, parsed.data.view)) ids.push(item._id);
  if (!ids.length) return send(res, { markedCount: 0 });
  const result = await Notification.updateMany(
    { ...own(req.user), readAt: null, _id: { $in: ids } },
    { $set: { readAt: new Date() } },
  );
  return send(res, { markedCount: result.modifiedCount });
}));

router.post('/:id/read', checkPermission('notification:read'), checkPermission('notification:mark_read'), catchAsync(async (req, res) => {
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) throw notFoundError();
  const filter = { ...own(req.user), _id: req.params.id };
  const item = await Notification.findOne(filter).lean();
  if (!item || !await canReadSource(req.user, item)) throw notFoundError();
  await Notification.updateOne({ ...filter, readAt: null }, { $set: { readAt: new Date() } });
  return send(res, { id: item._id });
}));

export default router;
