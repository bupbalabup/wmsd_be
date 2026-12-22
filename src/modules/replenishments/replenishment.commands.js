import { nextDocumentFields } from "../../shared/utils/document-number.js";
import {
  notifyApprovers,
  notifySubmitter,
} from "../notifications/request-approval.js";
import {
  ReplenishmentRequest,
  Warehouse,
  Product,
  PurchaseOrder,
  ApprovalHistory,
  ProductBatch,
  CustomerRequest,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import {
  CURRENT_SALES_REPLENISHMENT_INDEX,
  currentSalesReplenishmentFilter,
} from "../../models/replenishment-request.model.js";
import {
  findUom,
  isCartonLine,
  loadCartonCodes,
  normalizedEnteredQty,
} from "../../shared/utils/conversions.js";
import { saigonDateOnly } from "../../shared/utils/domain.js";
import {
  buildProductOptions,
  productOptionFields,
} from "../../shared/utils/product-options.js";
import { UNITS } from "../../shared/utils/units.js";
import {
  hasPermission,
  requirePermission,
  requireWarehouseAccess,
  isOwner,
} from "../../shared/utils/access.js";
import { currentRole } from "../../shared/utils/userRole.js";
import {
  ApiError,
  ERROR_CODES,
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
import {
  keepsItemConversion,
  makeItem,
} from "../../shared/utils/document-items.js";
import { authorizeCustomerRequestWrite } from "../customer-requests/customer-request.access.js";
import {
  evaluateLines,
  reviewRequired,
  suggestLines,
} from "./replenishment.evaluation.js";
import {
  replenishmentChange,
  replenishmentSnapshot,
} from "./replenishment.snapshot.js";
import { transaction } from "../../shared/utils/persistence.js";
import {
  CANCEL_PERMISSIONS,
  idString,
  visibleDraft,
} from "./replenishment.access.js";

export async function readRequest(id, user, session) {
  const document = await scopedDocument(
    ReplenishmentRequest,
    id,
    user,
    session,
  );
  const role = currentRole(user)?.code;
  if (
    (["SALES", "WAREHOUSE"].includes(role) &&
      !same(document.createdBy, user._id)) ||
    !visibleDraft(user, document)
  )
    throw notFoundError();
  return document;
}

// Callback dùng khi gửi trùng operationKey để đọc lại RR và xác minh quyền truy cập hiện tại.
const replay = (id, user, session) => readRequest(id, user, session);

// Validate kho nhận, ngày cần hàng (giữ nguyên kho sau khi đã cấp mã RR) và dựng dữ liệu header chuẩn để lưu.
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

// Kiểm tra quy cách từng dòng, chạy đánh giá tồn khả dụng/cảnh báo rồi ghép thành mảng items đầy đủ snapshot để lưu RR.
async function items(input, actor, session, previous = [], requestId) {
  const staged = [],
    seen = new Set();
  const previousById = new Map(
    previous.map((item) => [String(item._id), item]),
  );
  const cartonCodes = previous.length
    ? await loadCartonCodes(session)
    : undefined;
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
      kept ? { required: false } : {},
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

// Chụp snapshot toàn bộ thông tin dòng hàng tại lần gửi duyệt, ghi vào mảng submissions và chuyển RR sang SUBMITTED.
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

  const [warehouses, products] = await Promise.all([
    warehouseQuery,
    Product.find({ isActive: true }).select(productOptionFields).lean(),
  ]);
  return {
    warehouses: warehouses.map(dto),
    products: await buildProductOptions(products, includePriceUnits),
    sources: [],
  };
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
const currentSalesReplenishmentConflict = () =>
  new ApiError(409, "Yêu cầu khách hàng đã có yêu cầu mua hàng hiện hành", {
    code: ERROR_CODES.RR_CURRENT_CUSTOMER_REQUEST_EXISTS,
  });

async function linkedCustomerRequest(id, actor, session) {
  requirePermission(actor, "customer_request:update");
  return authorizeCustomerRequestWrite(id, actor, session);
}

// Xác thực liên kết với yêu cầu khách hàng nháp/chờ duyệt (chống tạo trùng RR hiện hành)
// và cập nhật updatedAt của CRQ trong transaction để tránh race condition khi sửa song song.
async function linkDraftCustomerRequest(id, actor, session, warehouseId) {
  const order = await linkedCustomerRequest(id, actor, session);
  if (order.header.warehouseId && !same(order.header.warehouseId, warehouseId))
    throw forbiddenError(
      "Kho nhận hàng phải trùng với kho của yêu cầu khách hàng",
    );
  if (!["DRAFT", "PENDING_APPROVAL"].includes(order.workflowStatus))
    throw validationError(
      "Chỉ tạo yêu cầu mua hàng từ yêu cầu khách hàng nháp hoặc chờ duyệt",
    );
  if (
    await ReplenishmentRequest.exists(
      currentSalesReplenishmentFilter(order._id),
    ).session(session)
  )
    throw currentSalesReplenishmentConflict();

  // Serialize RR creation with CRQ edits and status changes without advancing its public version.
  const updatedAt = new Date(
    Math.max(Date.now(), (order.updatedAt?.getTime() ?? 0) + 1),
  );
  await CustomerRequest.updateOne(
    { _id: order._id },
    { $set: { updatedAt } },
    { session, timestamps: false },
  );
  return order._id;
}

export async function createReplenishment(user, input) {
  return command(
    user,
    "CREATE_REPLENISHMENT",
    "replenishment_request:create",
    null,
    input,
    async (id, actor, session) => {
      const request = await readRequest(id, actor, session);
      if (request.header.customerRequestId)
        await linkedCustomerRequest(
          request.header.customerRequestId,
          actor,
          session,
        );
    },
    async (session, actor) => {
      const requestHeader = await header(input, actor, session);
      const customerRequestId =
        input.customerRequestId &&
        (await linkDraftCustomerRequest(
          input.customerRequestId,
          actor,
          session,
          requestHeader.warehouseId,
        ));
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
          ...requestHeader,
          creationKey: input.creationKey,
          ...(customerRequestId && { customerRequestId }),
        },
        items: await items(input, actor, session),
      });
      if (input.action === "SUBMIT") await submission(document, actor, session);
      await document.save({ session });
      return {
        document,
        auditChanges: [replenishmentChange(null, document)],
        notify:
          document.workflowStatus === "SUBMITTED" ? notifyApprovers : undefined,
      };
    },
  ).catch((error) => {
    if (
      error.code === 11000 &&
      (error.keyPattern?.["header.customerRequestId"] === 1 ||
        error.message?.includes(`index: ${CURRENT_SALES_REPLENISHMENT_INDEX} `))
    )
      throw currentSalesReplenishmentConflict();
    throw error;
  });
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
      const before = replenishmentSnapshot(document);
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
      // A draft with a decision was returned for revision. Only an unsent draft stays private.
      if (statusBefore !== "DRAFT" || document.header.latestDecisionId) {
        await assessSavedRequest(document, actor, session);
        document.version = input.expectedVersion + 1;
        await submission(document, actor, session);
      }
      const saved = await saveVersion(document, input.expectedVersion, session);
      return {
        document: saved,
        notify:
          document.workflowStatus === "SUBMITTED" ? notifyApprovers : undefined,
        versionBefore: input.expectedVersion,
        statusBefore,
        auditChanges: [
          ...(statusBefore !== document.workflowStatus
            ? [
                {
                  field: "workflowStatus",
                  before: statusBefore,
                  after: document.workflowStatus,
                },
              ]
            : []),
          replenishmentChange(before, saved),
        ],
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
      const before = replenishmentSnapshot(document);
      checkVersion(document, input.expectedVersion);
      if (!same(document.createdBy, actor._id))
        throw forbiddenError("Chỉ người lập được gửi");
      if (document.workflowStatus !== "DRAFT")
        throw validationError("Yêu cầu không thể gửi ở trạng thái hiện tại");
      await assessSavedRequest(document, actor, session, input.evaluations);
      document.version = input.expectedVersion + 1;
      await submission(document, actor, session);
      const saved = await saveVersion(document, input.expectedVersion, session);
      return {
        document: saved,
        auditChanges: [replenishmentChange(before, saved)],
        notify: notifyApprovers,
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
      const before = replenishmentSnapshot(document);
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
      const cartonCodes = new Set(
        UNITS.filter((row) => row.isCarton).map((row) => row.code),
      );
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
        const uom = UNITS.find((row) => row.code === item.enteredUnit);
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
      const saved = await saveVersion(document, input.expectedVersion, session);
      return {
        document: saved,
        auditChanges: [replenishmentChange(before, saved)],
        versionBefore: input.expectedVersion,
        decisionId: approval._id,
        notify: notifySubmitter(
          document.header.submittedBy ?? document.createdBy,
          approval.reason,
        ),
      };
    },
  );
}

function authorizeCancellation(actor, document, status) {
  if (status === "APPROVED") {
    requirePermission(actor, "replenishment_request:approve");
    return;
  }
  if (
    !["DRAFT", "SUBMITTED"].includes(status) ||
    !same(document.createdBy, actor._id)
  )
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
      const statusBefore =
        operation.statusBefore ??
        (document.header.approvedRevision != null ||
        !same(document.createdBy, actor._id)
          ? "APPROVED"
          : "DRAFT");
      authorizeCancellation(actor, document, statusBefore);
    },
    async (session, actor) => {
      const document = await readRequest(id, actor, session);
      const before = replenishmentSnapshot(document);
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
      const saved = await saveVersion(document, input.expectedVersion, session);
      return {
        document: saved,
        auditChanges: [replenishmentChange(before, saved)],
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
      const before = replenishmentSnapshot(document);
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
      const saved = await saveVersion(document, input.expectedVersion, session);
      return {
        document: saved,
        auditChanges: [replenishmentChange(before, saved)],
        versionBefore: input.expectedVersion,
        reason: document.closureReason,
      };
    },
  );
}
