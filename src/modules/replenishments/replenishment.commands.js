import { nextDocumentFields } from "../../shared/utils/document-number.js";
import {
  ReplenishmentRequest,
  Warehouse,
  Product,
  PurchaseOrder,
  ApprovalHistory,
  Conversion,
  Uom,
  ProductBatch,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import {
  findUom,
  isCartonLine,
  loadCartonCodes,
  normalizedEnteredQty,
  purchasePriceFactorFor,
} from "../../shared/utils/conversions.js";
import { escapeRegex, saigonDateOnly } from "../../shared/utils/domain.js";
import {
  hasPermission,
  requirePermission,
  requireWarehouseAccess,
  isOwner,
} from "../../shared/utils/access.js";
import { currentRole } from "../../shared/utils/userRole.js";
import {
  validationError,
  forbiddenError,
  notFoundError,
} from "../../shared/utils/ApiError.js";
import { dto, page, serialize } from "../../shared/utils/persistence.js";
import {
  command,
  scopedDocument,
  checkVersion,
  saveVersion,
  newId,
  same,
  hash,
} from "../../shared/utils/document-command.js";
import { keepsItemConversion, makeItem } from "../../shared/utils/document-items.js";
import {
  evaluateLines,
  reviewRequired,
  suggestLines,
} from "./replenishment.evaluation.js";
import { transaction } from "../../shared/utils/persistence.js";
import { CANCEL_PERMISSIONS, idString } from "./replenishment.access.js";

export async function readRequest(id, user, session) {
  const document = await scopedDocument(
    ReplenishmentRequest,
    id,
    user,
    session,
  );
  const role = currentRole(user)?.code;
  if (
    ["SALES", "WAREHOUSE"].includes(role) &&
    !same(document.createdBy, user._id)
  )
    throw notFoundError();
  return document;
}
const replay = (id, user, session) => readRequest(id, user, session);
async function header(input, user, session, saved) {
  requireWarehouseAccess(user, input.warehouseId);
  // The RR code embeds the warehouse code, so a saved request keeps its warehouse.
  if (saved && !same(saved.warehouseId, input.warehouseId))
    throw validationError(
      "Không đổi kho sau khi đã cấp mã yêu cầu; hủy và lập yêu cầu mới",
    );
  const unchanged =
    saved?.neededOn && saigonDateOnly(saved.neededOn) === input.neededOn;
  if (!unchanged && input.neededOn < saigonDateOnly())
    throw validationError("Ngày cần hàng không được trước hôm nay");
  const warehouse = await Warehouse.findOne({
    _id: input.warehouseId,
    isActive: true,
  }).session(session);
  if (!warehouse) throw validationError("Kho không hợp lệ");
  return {
    warehouseId: warehouse._id,
    neededOn: new Date(input.neededOn + "T00:00:00+07:00"),
    triggerReason: input.triggerReason,
  };
}
function evaluatedDetails(line, evaluation) {
  return {
    triggerType: evaluation.source.triggerType,
    source: evaluation.source,
    evaluatedAt: new Date(evaluation.evaluatedAt),
    reasonNote: line.reasonNote,
    independentNeedConfirmed: line.independentNeedConfirmed === true,
    independentNeedReason: line.independentNeedReason,
    availableQtySnapshot: evaluation.availableQtyBase,
    pendingRequestCoverageQtySnapshot: evaluation.pendingRequestQtyBase,
    incomingCoverageQtySnapshot: evaluation.incomingQtyBase,
    minimumQtySnapshot: evaluation.minimumQtyBase ?? undefined,
    targetQtySnapshot: evaluation.targetQtyBase ?? undefined,
  };
}
function checkWarnings(lines, evaluated) {
  const invalidLines = [];
  for (const [index, line] of lines.entries()) {
    if (
      evaluated[index].warningRequired &&
      (line.independentNeedConfirmed !== true ||
        !line.independentNeedReason?.trim())
    )
      invalidLines.push({
        lineNo: evaluated[index].lineNo,
        message: "Cần xác nhận nhu cầu và giải trình cảnh báo",
      });
  }
  if (invalidLines.length)
    throw reviewRequired(evaluated, undefined, invalidLines);
}
async function items(input, actor, session, previous = [], requestId) {
  const staged = [],
    seen = new Set();
  const previousById = new Map(
    previous.map((item) => [String(item._id), item]),
  );
  const cartonCodes = previous.length ? await loadCartonCodes(session) : undefined;
  for (const [index, line] of input.lines.entries()) {
    const lineId = idString(line.id);
    const old = previousById.get(lineId);
    if (lineId && (!old || seen.has(lineId)))
      throw validationError("Dòng hàng không thuộc yêu cầu hoặc bị trùng");
    if (lineId) seen.add(lineId);
    const kept = keepsItemConversion(line, old);
    const enteredUom = await findUom(
      line.enteredUnit,
      session,
      kept ? { allowInactive: true, required: false } : {},
    );
    const carton = kept ? isCartonLine(old, cartonCodes) : enteredUom.isCarton;
    if (carton && !exact(line.enteredQty).isInteger()) {
      const label = enteredUom?.name?.toLocaleLowerCase("vi-VN");
      throw validationError(
        label
          ? `Số ${label} phải là số nguyên`
          : "Số lượng đóng gói phải là số nguyên",
      );
    }
    const value = await makeItem(line, index + 1, session, {
      previous: old,
      enteredUom,
      lineKind: "REPLENISHMENT",
      purchasing: true,
    });
    // Omitted keeps the saved reason; null is an explicit clear from the form.
    staged.push({
      value,
      reasonNote:
        line.reasonNote === null
          ? undefined
          : (line.reasonNote ?? old?.details?.reasonNote),
    });
  }

  const evaluated = await evaluateLines(
    actor,
    { ...input, requestId },
    session,
    {
      permission: requestId
        ? "replenishment_request:update"
        : "replenishment_request:create",
      items: staged.map(({ value }) => value),
      strictSourceVersion: input.action === "SUBMIT",
    },
  );
  checkWarnings(input.lines, evaluated);
  return staged.map(({ value, reasonNote }, index) => ({
    ...value,
    sources: [],
    details: evaluatedDetails(
      { ...input.lines[index], reasonNote },
      evaluated[index],
    ),
  }));
}
function savedAssessmentInput(document, overrides = []) {
  return {
    warehouseId: String(document.header.warehouseId),
    requestId: String(document._id),
    lines: document.items.map((item) => {
      const details = item.details?.toObject
        ? item.details.toObject()
        : (item.details ?? {});
      const override =
        overrides.find((row) => same(row.lineId, item._id)) ?? {};
      if (
        details.triggerType &&
        details.triggerType !== "MANUAL_OTHER" &&
        !details.source
      )
        throw reviewRequired(
          [],
          "Nguồn RR cũ cần được chuẩn hóa trước khi thực hiện tiếp",
        );
      return {
        id: String(item._id),
        productId: String(item.productId),
        enteredUnit: item.enteredUnit,
        enteredQty: String(item.enteredQty),
        ...(item.lotId && { lotId: String(item.lotId) }),
        source: details.source
          ? serialize(details.source)
          : { triggerType: "MANUAL_OTHER" },
        reasonNote: details.reasonNote,
        independentNeedConfirmed:
          override.independentNeedConfirmed ?? details.independentNeedConfirmed,
        independentNeedReason:
          override.independentNeedReason ?? details.independentNeedReason,
      };
    }),
  };
}
async function assessSavedRequest(document, actor, session, evaluations) {
  const ids = (evaluations ?? []).map((row) => String(row.lineId));
  if (
    new Set(ids).size !== ids.length ||
    ids.some((lineId) => !document.items.id(lineId))
  )
    throw validationError("Đánh giá có dòng trùng hoặc không thuộc yêu cầu");
  const input = savedAssessmentInput(document, evaluations);
  const evaluated = await evaluateLines(actor, input, session, {
    permission: "replenishment_request:update",
    items: document.items,
    strictSourceVersion: true,
  });
  checkWarnings(input.lines, evaluated);
  document.items.forEach((item, index) => {
    item.details = evaluatedDetails(input.lines[index], evaluated[index]);
  });
}
export async function evaluateReplenishment(user, input) {
  requirePermission(
    user,
    input.requestId
      ? "replenishment_request:read"
      : "replenishment_request:create",
  );
  return transaction(async (session) => {
    if (input.requestId) await readRequest(input.requestId, user, session);
    return evaluateLines(user, input, session, {
      permission: input.requestId
        ? "replenishment_request:read"
        : "replenishment_request:create",
    });
  });
}
export async function suggestReplenishment(user, input) {
  requirePermission(
    user,
    input.requestId
      ? "replenishment_request:read"
      : "replenishment_request:create",
  );
  return transaction(async (session) => {
    if (input.requestId) await readRequest(input.requestId, user, session);
    return suggestLines(user, input, session, {
      permission: input.requestId
        ? "replenishment_request:read"
        : "replenishment_request:create",
    });
  });
}
async function submission(document, user, session) {
  const warehouse = await Warehouse.findById(
    document.header.warehouseId,
  ).session(session);
  const snapshots = [];
  for (const item of document.items) {
    const product = await Product.findById(item.productId).session(session);
    if (!product?.isActive) throw validationError("Sản phẩm đã ngừng sử dụng");
    snapshots.push({
      lineId: item._id,
      lineNo: item.lineNo,
      productId: item.productId,
      productSkuSnapshot: product.sku,
      productNameSnapshot: item.productNameSnapshot,
      baseUomCodeSnapshot: item.baseUnitSnapshot,
      enteredUomCodeSnapshot: item.enteredUnit,
      conversionVersion: document.version,
      enteredQty: item.enteredQty,
      conversionSnapshot: item.baseUnitsPerUnit,
      evaluation: item.details.toObject
        ? item.details.toObject()
        : item.details,
      qtyBase: item.qtyBase,
      triggerType: item.details.triggerType,
      reasonNote: item.details.reasonNote,
      baseUnitSnapshot: item.baseUnitSnapshot,
      enteredUnit: item.enteredUnit,
      baseUnitsPerUnit: item.baseUnitsPerUnit,
    });
  }
  const now = new Date();
  document.header.submittedBy = user._id;
  document.header.submittedAt = now;
  document.submissions ??= [];
  document.submissions.push({
    documentVersion: document.version,
    submittedBy: user._id,
    submittedAt: now,
    warehouseId: warehouse._id,
    warehouseCodeSnapshot: warehouse.code,
    warehouseNameSnapshot: warehouse.name,
    neededOn: document.header.neededOn,
    triggerReason: document.header.triggerReason,
    note: document.note,
    lines: snapshots,
  });
  document.workflowStatus = "SUBMITTED";
}
const editableStatuses = ["DRAFT", "SUBMITTED", "APPROVED"];
function requireRequestCreator(document, actor) {
  if (!same(document.createdBy, actor._id))
    throw forbiddenError("Chỉ người lập được sửa");
}
async function requireNoPurchaseOrder(requestId, session) {
  const po = await PurchaseOrder.findOne({ replenishmentRequestId: requestId })
    .select("documentNo")
    .session(session);
  if (po) throw validationError(`Đã có đơn mua ${po.documentNo}`);
}
export async function requireEditableRequest(user, requestId) {
  const document = await readRequest(requestId, user);
  requireRequestCreator(document, user);
  if (!editableStatuses.includes(document.workflowStatus))
    throw validationError("Yêu cầu không còn được sửa");
  await requireNoPurchaseOrder(document._id);
}

const productSummaryFields = "_id sku name baseUnit lengthMm widthMm imageUrls";
const productOptionFields = `${productSummaryFields} wholeBaseUnits`;
const activeOptionUnits = () => Uom.find({ isActive: true })
  .select("_id code name isCarton areaMm2")
  .lean();

export async function searchReplenishmentProducts(
  user,
  query,
  { permission = "replenishment_request:create" } = {},
) {
  requirePermission(user, permission);
  const pattern = escapeRegex(query);
  const textMatch = { $regex: pattern, $options: "i" };
  const products = await Product.find({
    isActive: true,
    $or: [
      { sku: textMatch },
      { name: textMatch },
      { $expr: { $regexMatch: {
        input: { $ifNull: [{ $concat: [{ $toString: "$lengthMm" }, "x", { $toString: "$widthMm" }] }, ""] },
        regex: pattern,
        options: "i",
      } } },
    ],
  })
    .select(productSummaryFields)
    .slice("imageUrls", 1)
    .sort({ _id: 1 })
    .limit(20)
    .lean();
  return { items: products.map(dto) };
}

export async function getReplenishmentProductOptions(
  user,
  productId,
  { permission = "replenishment_request:create", includePriceUnits = false } = {},
) {
  requirePermission(user, permission);
  const [option] = await getProductOptionsByIds([productId], { includePriceUnits });
  if (!option) throw notFoundError("Không tìm thấy sản phẩm đang hoạt động");
  return option;
}

export async function getProductOptionsByIds(
  productIds,
  { includePriceUnits = false, includeInactiveProducts = false } = {},
) {
  const products = await Product.find({
    _id: { $in: productIds },
    ...(!includeInactiveProducts && { isActive: true }),
  }).select(productOptionFields).lean();
  return buildProductOptions(products, await activeOptionUnits(), includePriceUnits);
}

export async function getReplenishmentOptions(
  user,
  mode,
  requestId,
  includePriceUnits = false,
  warehousesOnly = false,
) {
  requirePermission(
    user,
    requestId
      ? "replenishment_request:update"
      : mode === "CREATE"
        ? "replenishment_request:create"
        : "replenishment_request:read",
  );
  if (requestId) await requireEditableRequest(user, requestId);
  const scope = isOwner(user) ? {} : { _id: { $in: user.warehouseIds || [] } };
  const warehouseQuery = Warehouse.find({ ...scope, isActive: true })
    .select("_id code name")
    .lean();
  if (warehousesOnly) return { warehouses: (await warehouseQuery).map(dto) };

  const [warehouses, products, units] = await Promise.all([
    warehouseQuery,
    Product.find({ isActive: true }).select(productOptionFields).lean(),
    activeOptionUnits(),
  ]);
  return {
    warehouses: warehouses.map(dto),
    products: await buildProductOptions(products, units, includePriceUnits),
    sources: [],
  };
}

async function buildProductOptions(products, units, includePriceUnits = false) {
  const conversions = await Conversion.aggregate([
    {
      $match: {
        productId: { $in: products.map((product) => product._id) },
        uomId: { $in: units.map((unit) => unit._id) },
        validFrom: { $lte: new Date() },
      },
    },
    // The same pick as resolvePurchaseConversion without a lot: cartons take the newest lot conversion first, other units the product level.
    { $addFields: { fromLot: { $gt: ["$productBatchId", null] } } },
    {
      $addFields: {
        fallback: {
          $ne: [
            "$fromLot",
            {
              $in: [
                "$uomId",
                units.filter((unit) => unit.isCarton).map((unit) => unit._id),
              ],
            },
          ],
        },
      },
    },
    {
      $sort: { productId: -1, uomId: -1, fallback: 1, validFrom: -1, _id: -1 },
    },
    {
      $group: {
        _id: { productId: "$productId", uomId: "$uomId" },
        basePerUnit: { $first: "$basePerUnit" },
        ...(includePriceUnits && { fromLot: { $first: "$fromLot" } }),
      },
    },
  ]);
  const unitById = new Map(units.map((unit) => [String(unit._id), dto(unit)]));
  const unitByCode = new Map(
    [...unitById.values()].map((unit) => [unit.code, unit]),
  );
  const unitsByProduct = new Map(
    products.map((product) => {
      const base = unitByCode.get(product.baseUnit);
      return [String(product._id), base ? [{ ...base, basePerUnit: "1" }] : []];
    }),
  );
  for (const { _id, basePerUnit } of conversions) {
    const productUnits = unitsByProduct.get(String(_id.productId));
    const unit = unitById.get(String(_id.uomId));
    if (unit.code !== productUnits[0]?.code) {
      productUnits.push({ ...unit, basePerUnit: exact(basePerUnit).toFixed() });
    }
  }
  const priceFactors = new Map();
  const areaUnits = includePriceUnits
    ? units.filter((unit) => unit.areaMm2 != null && !unit.isCarton)
    : [];
  if (includePriceUnits) {
    for (const { _id, basePerUnit, fromLot } of conversions) {
      if (!fromLot)
        priceFactors.set(`${_id.productId}:${_id.uomId}`, basePerUnit);
    }
  }
  return products.map((product) => {
    const value = {
      ...dto(product),
      units: unitsByProduct.get(String(product._id)),
    };
    if (includePriceUnits) {
      const base = unitByCode.get(product.baseUnit);
      value.priceUnits = (
        base
          ? [base, ...areaUnits.filter((unit) => unit.code !== base.code)]
          : []
      ).flatMap((unit) => {
        const factor = purchasePriceFactorFor(
          product,
          unit,
          base,
          priceFactors.get(`${product._id}:${unit._id ?? unit.id}`),
        );
        return factor
          ? [
              {
                code: unit.code,
                name: unit.name,
                priceUnitsPerBase: factor.toFixed(),
              },
            ]
          : [];
      });
      // Every non-base entry above is an area unit: suppliers usually quote tiles per m², so prefer it.
      value.defaultPriceUnit =
        (
          value.priceUnits.find((unit) => unit.code !== product.baseUnit) ??
          value.priceUnits[0]
        )?.code ?? null;
    }
    return value;
  });
}

export async function getReplenishmentLotOptions(user, query) {
  const { productId, warehouseId, requestId } = query;
  requirePermission(
    user,
    requestId ? "replenishment_request:update" : "replenishment_request:create",
  );
  requireWarehouseAccess(user, warehouseId);
  if (requestId) await requireEditableRequest(user, requestId);
  if (!(await Warehouse.exists({ _id: warehouseId, isActive: true })))
    throw validationError("Kho không hợp lệ");
  if (!(await Product.exists({ _id: productId, isActive: true })))
    throw validationError("Sản phẩm không hợp lệ");

  const result = await page(
    ProductBatch,
    { productId, identificationStatus: "VERIFIED" },
    { ...query, sortBy: "manufacturerLot", sortOrder: "asc" },
    "manufacturerLot piecesPerCarton",
  );
  return {
    ...result,
    items: result.items.map(({ id, manufacturerLot, piecesPerCarton }) => ({
      id,
      manufacturerLot,
      piecesPerCarton,
    })),
  };
}
export function createReplenishment(user, input) {
  return command(
    user,
    "CREATE_REPLENISHMENT",
    "replenishment_request:create",
    null,
    input,
    replay,
    async (session, actor) => {
      const document = new ReplenishmentRequest({
        ...(await nextDocumentFields(
          ReplenishmentRequest,
          "RR",
          input.warehouseId,
          session,
        )),
        workflowStatus: "DRAFT",
        version: 1,
        createdBy: actor._id,
        note: input.note,
        header: {
          ...(await header(input, actor, session)),
          creationKey: input.creationKey,
        },
        items: await items(input, actor, session),
      });
      if (input.action === "SUBMIT") await submission(document, actor, session);
      await document.save({ session });
      return { document };
    },
  );
}
export function updateReplenishment(user, id, input) {
  return command(
    user,
    "UPDATE_REPLENISHMENT",
    "replenishment_request:update",
    id,
    input,
    async (subjectId, actor, session) => {
      const document = await readRequest(subjectId, actor, session);
      requirePermission(actor, "replenishment_request:update");
      requireRequestCreator(document, actor);
    },
    async (session, actor) => {
      const document = await readRequest(id, actor, session);
      checkVersion(document, input.expectedVersion);
      requireRequestCreator(document, actor);
      const statusBefore = document.workflowStatus;
      if (!editableStatuses.includes(statusBefore))
        throw validationError("Yêu cầu không còn được sửa");
      await requireNoPurchaseOrder(document._id, session);
      // Header first: a changed warehouse gets its own message before line evaluation refuses the scope.
      const nextHeader = await header(input, actor, session, document.header);
      document.items = await items(input, actor, session, document.items, id);
      document.header.set(nextHeader);
      document.note = input.note;
      document.updatedBy = actor._id;
      if (statusBefore === "APPROVED") {
        document.header.approvedRevision = undefined;
        document.header.latestDecisionId = undefined;
        for (const item of document.items) item.approvedQtyBase = undefined;
      }
      if (statusBefore === "SUBMITTED" || statusBefore === "APPROVED") {
        await assessSavedRequest(document, actor, session);
        document.version = input.expectedVersion + 1;
        await submission(document, actor, session);
      }
      return {
        document: await saveVersion(document, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
        statusBefore,
        ...(statusBefore === "APPROVED" && {
          auditChanges: [
            {
              field: "workflowStatus",
              before: statusBefore,
              after: document.workflowStatus,
            },
          ],
        }),
      };
    },
  );
}
export function submitReplenishment(user, id, input) {
  return command(
    user,
    "SUBMIT_REPLENISHMENT",
    "replenishment_request:update",
    id,
    input,
    replay,
    async (session, actor) => {
      const document = await readRequest(id, actor, session);
      checkVersion(document, input.expectedVersion);
      if (!same(document.createdBy, actor._id))
        throw forbiddenError("Chỉ người lập được gửi");
      if (document.workflowStatus !== "DRAFT")
        throw validationError("Yêu cầu không thể gửi ở trạng thái hiện tại");
      await assessSavedRequest(document, actor, session, input.evaluations);
      document.version = input.expectedVersion + 1;
      await submission(document, actor, session);
      return {
        document: await saveVersion(document, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
      };
    },
  );
}
export function reviewReplenishment(user, id, input) {
  return command(
    user,
    "REVIEW_REPLENISHMENT",
    "replenishment_request:approve",
    id,
    input,
    replay,
    async (session, actor) => {
      const document = await readRequest(id, actor, session);
      checkVersion(document, input.expectedVersion);
      if (same(document.createdBy, actor._id))
        throw forbiddenError("Người duyệt phải khác người lập");
      if (document.workflowStatus !== "SUBMITTED")
        throw validationError("Chỉ duyệt yêu cầu đã gửi");
      if (!input.reason?.trim())
        throw validationError("Cần ghi căn cứ quyết định");
      // "Request changes" hands the request back to its creator without judging any line.
      const revise = input.decision === "REVISE";
      const lines = revise ? [] : input.lines;
      const seen = new Set();
      for (const decision of lines) {
        if (
          seen.has(decision.lineId) ||
          !document.items.some((item) => same(item._id, decision.lineId))
        )
          throw validationError("Dòng duyệt bị trùng hoặc sai nguồn");
        seen.add(decision.lineId);
      }
      if (input.decision === "APPROVE" && seen.size !== document.items.length)
        throw validationError("Phải xét tất cả dòng hàng");
      const products = await Product.find({
        _id: { $in: document.items.map((item) => item.productId) },
      }).session(session);
      const uoms = await Uom.find({
        code: { $in: document.items.map((item) => item.enteredUnit) },
      }).session(session);
      const cartonCodes = new Set(uoms.filter((row) => row.isCarton).map((row) => row.code));
      const itemDecisions = (revise ? [] : document.items).map((item) => {
        const decision = input.lines.find((row) => same(row.lineId, item._id));
        const product = products.find((row) => same(row._id, item.productId));
        const approve = input.decision === "APPROVE";
        if (approve && decision.approvedQtyBase == null)
          throw validationError("Thiếu lượng duyệt");
        const quantity = exact(approve ? decision.approvedQtyBase : "0");
        if (approve && !quantity.eq(String(item.qtyBase)))
          throw validationError(
            "Lượng duyệt phải bằng lượng đề nghị; chọn Yêu cầu sửa nếu cần đổi lượng",
          );
        if (!product || (product.wholeBaseUnits && !quantity.isInteger()))
          throw validationError(
            "Lượng duyệt phải đúng đơn vị gốc của sản phẩm",
          );
        const uom = uoms.find((row) => row.code === item.enteredUnit);
        const factor = String(item.baseUnitsPerUnit);
        if (isCartonLine(item, cartonCodes) && !quantity.mod(factor).isZero()) {
          const label = uom?.name?.toLocaleLowerCase("vi-VN");
          throw validationError(
            label
              ? `Số ${label} duyệt phải là số nguyên`
              : "Số lượng đóng gói duyệt phải là số nguyên",
          );
        }
        normalizedEnteredQty(quantity, factor, product, uom);
        item.approvedQtyBase = quantity.toFixed();
        return {
          itemId: item._id,
          approvedQtyBase: quantity.toFixed(),
          outcome: input.decision,
          reason: decision?.reason || input.reason,
        };
      });
      const approval = await new ApprovalHistory({
        decisionKey: hash({
          id,
          version: document.version,
          key: input.operationKey,
        }),
        subjectType: "replenishment_requests",
        subjectId: document._id,
        subjectRevision: document.version,
        decisionScope: "REPLENISHMENT",
        reviewedContent: document.toObject(),
        decision: input.decision,
        reason: input.reason,
        itemDecisions,
        requestedBy: document.createdBy,
        decidedBy: actor._id,
        decidedAt: new Date(),
        recordedAt: new Date(),
        authoritySnapshot: {
          roleCode: currentRole(actor).code,
          permissionCode: "replenishment_request:approve",
          warehouseIds: actor.warehouseIds,
        },
      }).save({ session });
      document.header.latestDecisionId = approval._id;
      if (input.decision === "APPROVE")
        document.header.approvedRevision = document.version;
      document.workflowStatus = {
        APPROVE: "APPROVED",
        REJECT: "REJECTED",
        REVISE: "DRAFT",
      }[input.decision];
      return {
        document: await saveVersion(document, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
        decisionId: approval._id,
      };
    },
  );
}

function authorizeCancellation(actor, document, status) {
  if (status === "APPROVED") {
    requirePermission(actor, "replenishment_request:approve");
    return;
  }
  if (!["DRAFT", "SUBMITTED"].includes(status) || !same(document.createdBy, actor._id))
    throw forbiddenError("Chỉ người lập được rút yêu cầu chưa duyệt");
  requirePermission(actor, "replenishment_request:update");
}

export function cancelReplenishment(user, id, input) {
  return command(
    user,
    "CANCEL_REPLENISHMENT",
    CANCEL_PERMISSIONS,
    id,
    input,
    async (subjectId, actor, session, operation) => {
      const document = await readRequest(subjectId, actor, session);
      // Older cancellation receipts have no statusBefore. An approved RR keeps its approval revision when cancelled.
      const statusBefore = operation.statusBefore ??
        (document.header.approvedRevision != null || !same(document.createdBy, actor._id)
          ? "APPROVED"
          : "DRAFT");
      authorizeCancellation(actor, document, statusBefore);
    },
    async (session, actor) => {
      const document = await readRequest(id, actor, session);
      const statusBefore = document.workflowStatus;
      authorizeCancellation(actor, document, statusBefore);
      checkVersion(document, input.expectedVersion);
      if (
        await PurchaseOrder.exists({ replenishmentRequestId: id }).session(
          session,
        )
      )
        throw validationError("Yêu cầu đã có PO; xử lý theo luồng PO");
      if (!input.reason?.trim())
        throw validationError("Cần lý do rút/hủy yêu cầu");
      document.workflowStatus = "CANCELLED";
      document.cancelReason = input.reason;
      document.cancelledBy = actor._id;
      document.cancelledAt = new Date();
      return {
        document: await saveVersion(document, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
        statusBefore,
        reason: input.reason,
      };
    },
  );
}

export function closeReplenishment(user, id, input) {
  const permission = hasPermission(user, "replenishment_request:approve")
    ? "replenishment_request:approve"
    : "purchase_order:create";
  return command(
    user,
    "CLOSE_REPLENISHMENT",
    permission,
    id,
    input,
    replay,
    async (session, actor) => {
      if (permission === "purchase_order:create")
        requirePermission(actor, "replenishment_request:read");
      const document = await readRequest(id, actor, session);
      checkVersion(document, input.expectedVersion);
      if (document.workflowStatus !== "APPROVED")
        throw validationError("Chỉ được đóng đề nghị ở trạng thái Đã duyệt");
      if (
        await PurchaseOrder.exists({
          replenishmentRequestId: document._id,
          workflowStatus: "DRAFT",
        }).session(session)
      )
        throw validationError(
          "Đề nghị còn đơn mua hàng nháp. Xác nhận hoặc hủy đơn nháp trước khi đóng",
        );
      if (!input.reason?.trim())
        throw validationError("Cần lý do đóng đề nghị nhập hàng");
      document.workflowStatus = "CLOSED";
      document.closureReason = input.reason.trim();
      document.closedBy = actor._id;
      document.closedAt = new Date();
      return {
        document: await saveVersion(document, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
        reason: document.closureReason,
      };
    },
  );
}
