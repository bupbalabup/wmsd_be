import { Router } from "express";
import { z } from "zod";
import { Uom } from "../../models/runtime.js";
import { authenticate } from "../../middlewares/auth.js";
import { validate } from "../../middlewares/validate.js";
import { catchAsync } from "../../shared/utils/catchAsync.js";
import { requirePermission } from "../../shared/utils/access.js";
import {
  dto,
  page,
  transaction,
  updateCatalogue,
} from "../../shared/utils/persistence.js";
import { appendAudit } from "../../shared/utils/audit.js";
import { formatApiResponse } from "../../shared/utils/ApiResponse.js";
import { notFoundError, duplicateError } from "../../shared/utils/ApiError.js";
import {
  objectIdString as oid,
  normalizeCode,
} from "../../shared/utils/domain.js";
const router = Router();
router.use(authenticate);
const empty = z.object({}).strict(),
  params = z.object({ id: oid }).strict(),
  text = (n) => z.string().trim().min(1).max(n),
  stamp = z.string().datetime({ offset: true });
const schema = (body, query = empty, p = params) =>
  z.object({ body, query, params: p });
const handle = (action, fn) =>
  catchAsync(async (req, res) => {
    requirePermission(req.user, "uom:" + action);
    try {
      formatApiResponse(res, { data: await fn(req.user, req.validated) });
    } catch (e) {
      if (e.code === 11000) throw duplicateError("Mã đơn vị đã tồn tại");
      throw e;
    }
  });
router.get(
  "/",
  validate(
    schema(
      empty,
      z
        .object({
          page: z.coerce.number().int().positive().default(1),
          limit: z.coerce.number().int().positive().max(100).default(20),
          isActive: z.enum(["true", "false"]).optional(),
        })
        .strict(),
      empty,
    ),
  ),
  handle("read", (u, v) =>
    page(
      Uom,
      v.query.isActive === undefined
        ? {}
        : { isActive: v.query.isActive === "true" },
      v.query,
    ),
  ),
);
// Operational forms need the packaging label without catalogue administration permissions.
router.get("/packaging-unit", catchAsync(async (_req, res) => {
  const units = await Uom.find({isActive:true, isCarton:true}).select("code name -_id").limit(2).lean();
  formatApiResponse(res, {data: units.length === 1 ? units[0] : null});
}));
router.get(
  "/lookup",
  catchAsync(async (_req, res) => {
    const items = await Uom.find({})
      .select("code name isCarton isActive -_id")
      .sort({ code: 1 })
      .lean();
    formatApiResponse(res, { data: { items } });
  }),
);
router.get(
  "/:id",
  validate(schema(empty)),
  handle("read", async (u, v) => {
    const row = await Uom.findById(v.params.id);
    if (!row) throw notFoundError();
    return dto(row);
  }),
);
router.post(
  "/",
  validate(
    schema(
      z
        .object({
          code: text(60).transform(normalizeCode),
          name: text(160),
          areaMm2: z
            .string()
            .regex(/^\d{1,14}(\.\d{1,6})?$/)
            .refine((v) => Number(v) > 0)
            .optional(),
        })
        .strict(),
      empty,
      empty,
    ),
  ),
  handle("create", (u, v) =>
    transaction(async (session) => {
      const row = await new Uom(v.body).save({ session });
      await appendAudit({
        actorId: u._id,
        action: "CREATE_UOM",
        entityType: "uoms",
        entityId: row._id,
        session,
      });
      return dto(row);
    }),
  ),
);
for (const [method, path, action, body] of [
  [
    "put",
    "/:id",
    "update",
    z.object({ name: text(160), expectedUpdatedAt: stamp }).strict(),
  ],
  [
    "patch",
    "/:id/status",
    "activate",
    z
      .object({
        isActive: z.boolean(),
        expectedUpdatedAt: stamp,
        reason: text(2000),
      })
      .strict(),
  ],
])
  router[method](
    path,
    validate(schema(body)),
    handle(action, (u, v) =>
      transaction(async (session) => {
        const { expectedUpdatedAt, reason, ...changes } = v.body;
        const row = await updateCatalogue(
          Uom,
          v.params.id,
          expectedUpdatedAt,
          changes,
          session,
        );
        await appendAudit({
          actorId: u._id,
          action: "UPDATE_UOM",
          entityType: "uoms",
          entityId: row._id,
          details: { reason },
          session,
        });
        return dto(row);
      }),
    ),
  );
export default router;
