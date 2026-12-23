import { lockProducts } from "../../shared/utils/product-availability.js";
import { notifyCommitmentShortage } from "../../shared/utils/sales-commitment-notifications.js";
import {
  PurchaseOrder,
  ReplenishmentRequest,
  Supplier,
  Warehouse,
  Product,
  ApprovalHistory,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import {
  findUom,
  isCartonLine,
  loadCartonCodes,
  normalizedEnteredQty,
  resolvePurchaseConversion,
  resolvePurchasePriceFactor,
  toBaseQuantity,
  groupWithinApproved,
} from "../../shared/utils/conversions.js";
import {
  notBeforeSaigonToday,
  saigonDateOnly,
} from "../../shared/utils/domain.js";
import {
  requirePermission,
  requireWarehouseAccess,
} from "../../shared/utils/access.js";
import {
  PO_CREATE_PERMISSIONS,
  PO_DIRECT_PERMISSION,
  PO_MANAGE_PERMISSIONS,
} from "../../shared/utils/purchase-permissions.js";
import { ApiError, validationError } from "../../shared/utils/ApiError.js";
import {
  command,
  checkVersion,
  saveVersion,
  same,
  newId,
} from "../../shared/utils/document-command.js";
import { copyItem, sourceLink } from "../../shared/utils/document-copy.js";
import { orderSideBase } from "../../shared/utils/po-line-count.js";
import {
  keepsItemConversion,
  makeItem,
} from "../../shared/utils/document-items.js";
import {
  findPurchase,
  newDocument,
  evidenceFor,
} from "../../shared/utils/purchase-core.js";
import {
  purchaseOrderQuantities,
  cancelBlocker,
  returnToDraftBlocker,
  receivingStatus,
  reopenable,
  hasDraftInspection,
  isRrPo,
  poPermission,
  rrItemIdOf,
} from "./purchase-order.service.js";

// A changed or new expected date may not be in the past; an unchanged saved date stays editable.
function checkExpectedOn(next, saved) {
  if (!next) return;
  if (saved && saigonDateOnly(new Date(next)) === saigonDateOnly(saved)) return;
  if (!notBeforeSaigonToday(next))
    throw validationError("Ngày dự kiến giao không được trước hôm nay");
}
async function orderedByRrLine(
  requestId,
  session,
  cartonCodes,
  excludePoId = null,
) {
  const query = {
    replenishmentRequestId: requestId,
    workflowStatus: { $ne: "CANCELLED" },
    ...(excludePoId && { _id: { $ne: excludePoId } }),
  };
  const existing = await PurchaseOrder.find(query)
    .select(
      "items.requestItemId items.sources items.qtyBase items.enteredQty items.baseUnitsPerUnit items.enteredUnit items.baseUnitSnapshot items.packagingSnapshot",
    )
    .session(session)
    .lean();
  const byLine = new Map();
  for (const po of existing) {
    for (const row of po.items ?? []) {
      const rrLineId = rrItemIdOf(row);
      if (!rrLineId) continue;
      const key = String(rrLineId);
      if (!byLine.has(key)) byLine.set(key, []);
      byLine
        .get(key)
        .push({ ...row, isCarton: isCartonLine(row, cartonCodes) });
    }
  }
  return byLine;
}
const orderedTotal = (lines) =>
  lines.reduce((sum, row) => sum.plus(String(row.qtyBase)), exact("0"));
// Cập nhật updatedAt của RR nguồn trong transaction để các thao tác đồng thời trên cùng RR chạy tuần tự, tránh xung đột.
async function touchReplenishment(request, session) {
  const updatedAt = new Date(
    Math.max(Date.now(), (request.updatedAt?.getTime() ?? 0) + 1),
  );
  await ReplenishmentRequest.updateOne(
    { _id: request._id },
    { $set: { updatedAt } },
    { session, timestamps: false },
  );
}

const createPermission = (isRr) =>
  isRr ? "purchase_order:create" : PO_DIRECT_PERMISSION;

// Khi client gửi trùng creationKey của PO, đọc lại chứng từ và kiểm tra lại quyền tạo tương ứng (RR hoặc trực tiếp).
async function replayPoCreate(id, actor, session) {
  const po = await findPurchase(id, actor, session, { kind: "PO" });
  requirePermission(actor, createPermission(isRrPo(po)));
}

async function findManagedPurchaseOrder(id, actor, session) {
  const po = await findPurchase(id, actor, session, { kind: "PO" });
  requirePermission(actor, poPermission(po));
  return po;
}

// Tìm sản phẩm còn hoạt động để đưa vào PO; ném validationError nếu không tồn tại hoặc đã ngừng bán.
async function activeProduct(productId, session) {
  const product = await Product.findOne({
    _id: productId,
    isActive: true,
  }).session(session);
  if (!product)
    throw validationError("Sản phẩm không tồn tại hoặc đã ngừng hoạt động");
  return product;
}

function requireWholeQuantity(line, product, uomCode, enteredUom, isCarton) {
  if (
    (isCarton || (uomCode === product.baseUnit && product.wholeBaseUnits)) &&
    !exact(line.enteredQty).isInteger()
  ) {
    const label = enteredUom?.name?.toLocaleLowerCase("vi-VN");
    throw validationError(
      isCarton
        ? label
          ? `Số ${label} phải là số nguyên`
          : "Số lượng đóng gói phải là số nguyên"
        : "Số lượng theo đơn vị gốc phải là số nguyên",
    );
  }
}

// Tính hệ số quy đổi theo đơn vị tính giá và thành tiền lineAmount cho một dòng PO.
async function pricedLine(product, line, qtyBase, session) {
  const priceFactor = await resolvePurchasePriceFactor(
    product,
    line.priceUnit,
    session,
  );
  return {
    priceUnit: line.priceUnit,
    priceUnitsPerBase: priceFactor.toFixed(),
    unitPurchasePrice: line.unitPurchasePrice,
    lineAmount: exact(line.unitPurchasePrice)
      .mul(qtyBase)
      .mul(priceFactor)
      .toDecimalPlaces(6)
      .toFixed(),
    ...(line.note && { note: line.note }),
  };
}

// Validate từng dòng PO trực tiếp (chống trùng sản phẩm, giữ nguyên quy đổi cũ nếu không đổi đơn vị) và tính sẵn thành tiền.
async function directDraftItems(lines, previous, session, cartonCodes) {
  const items = [];
  const seenProducts = new Set();
  const seenIds = new Set();
  for (const [index, line] of lines.entries()) {
    const old = line.id
      ? previous.find((item) => same(item._id, line.id))
      : null;
    if (
      line.id &&
      (!old || !same(old.productId, line.productId) || seenIds.has(line.id))
    )
      throw validationError("Dòng đã lưu bị trùng hoặc sai sản phẩm");
    if (line.id) seenIds.add(line.id);
    if (seenProducts.has(line.productId))
      throw validationError(
        "Mỗi sản phẩm chỉ được có một dòng trên PO không tham chiếu",
      );
    seenProducts.add(line.productId);
    const product = await activeProduct(line.productId, session);
    const input = {
      productId: product._id,
      enteredUnit: line.uomCode,
      enteredQty: line.enteredQty,
    };
    const saved = keepsItemConversion(input, old);
    const enteredUom = await findUom(
      line.uomCode,
      session,
      saved ? { required: false } : {},
    );
    const isCarton = saved
      ? isCartonLine(old, cartonCodes)
      : enteredUom.isCarton;
    requireWholeQuantity(line, product, line.uomCode, enteredUom, isCarton);
    const item = await makeItem(input, index + 1, session, {
      purchasing: true,
      previous: old,
      enteredUom,
      product,
    });
    items.push({
      ...item,
      ...(await pricedLine(product, line, item.qtyBase, session)),
    });
  }
  return items;
}

// Validate kho, nhà cung cấp, nguồn RR đã duyệt cùng hạn mức BR-08 rồi dựng mảng dòng hàng (kèm giá và quy đổi) cho PO nháp.
async function draftItems(
  actor,
  input,
  session,
  previous = [],
  excludePoId = null,
) {
  requireWarehouseAccess(actor, input.warehouseId);
  const supplier = await Supplier.findOne({
    _id: input.supplierId,
    status: "ACTIVE",
  }).session(session);
  if (
    !supplier ||
    !(await Warehouse.exists({
      _id: input.warehouseId,
      isActive: true,
    }).session(session))
  )
    throw validationError("Kho hoặc nhà cung cấp không hoạt động");
  const cartonCodes = await loadCartonCodes(session);
  if (!input.lines[0].rrLineId) {
    const items = await directDraftItems(
      input.lines,
      previous,
      session,
      cartonCodes,
    );
    return { request: null, supplier, items, total: orderedAmount(items) };
  }
  // One PO line per RR line within a single PO; an RR may span multiple POs across suppliers.
  let request, existingByLine;
  const items = [],
    seen = new Set();
  for (const [index, line] of input.lines.entries()) {
    const rr = await ReplenishmentRequest.findOne({
      "items._id": line.rrLineId,
    }).session(session);
    if (
      !rr ||
      !same(rr.header.warehouseId, input.warehouseId) ||
      (request && !same(request._id, rr._id))
    )
      throw validationError("Một PO phải thuộc một RR đã duyệt và cùng kho");
    if (rr.workflowStatus !== "APPROVED")
      throw validationError(
        `Đề nghị ${rr.documentNo} không ở trạng thái Duyệt`,
      );
    if (!request) {
      request = rr;
      existingByLine = await orderedByRrLine(
        rr._id,
        session,
        cartonCodes,
        excludePoId,
      );
    }
    const approval = await ApprovalHistory.findOne({
      _id: line.approvalId,
      subjectType: "replenishment_requests",
      subjectId: rr._id,
      subjectRevision: rr.header.approvedRevision,
      decision: "APPROVE",
    }).session(session);
    if (!approval || !same(rr.header.latestDecisionId, approval._id))
      throw validationError("Đề nghị đã được sửa. Hãy tải lại trang");
    const source = rr.items.id(line.rrLineId),
      decision = approval.itemDecisions.find((row) =>
        same(row.itemId, source._id),
      );
    if (seen.has(String(source._id)))
      throw validationError("Gộp lượng của cùng dòng RR");
    seen.add(String(source._id));
    const product = await activeProduct(source.productId, session);

    if (!decision) {
      throw validationError("Không tìm thấy lượng duyệt cho dòng RR");
    }
    const others = existingByLine.get(String(source._id)) ?? [];
    const old = line.id ? previous.find((row) => same(row._id, line.id)) : null;
    if (line.id && (!old || !same(old.requestItemId, source._id)))
      throw validationError("Không đổi nguồn của dòng đã lưu");
    // An edit that omits the unit keeps the saved one; reading it in the RR unit would silently rescale the quantity.
    const uomCode = line.uomCode ?? old?.enteredUnit ?? source.enteredUnit;
    // A kept unit keeps the saved factor and carton spec; the RR unit keeps the RR snapshot (a lot carton may differ from the product default).
    // Neither asks the catalogue to exist, so a unit code renamed after saving (Thùng -> Hộp) still works.
    const changedUnit = uomCode !== source.enteredUnit;
    const kept = old && uomCode === old.enteredUnit ? old : null;
    const saved = kept ?? (changedUnit ? null : source);
    const enteredUom = await findUom(
      uomCode,
      session,
      saved ? { required: false } : {},
    );
    const isCarton = saved
      ? isCartonLine(saved, cartonCodes)
      : enteredUom.isCarton;
    requireWholeQuantity(line, product, uomCode, enteredUom, isCarton);
    const picked = saved
      ? null
      : await resolvePurchaseConversion(product, null, uomCode, session, {
          enteredUom,
        });
    const factor = String(saved?.baseUnitsPerUnit ?? picked.factor.toFixed());
    const amount = toBaseQuantity(line.enteredQty, factor, product, enteredUom);
    if (product.wholeBaseUnits && !amount.isInteger())
      throw validationError(
        "Số lượng sau quy đổi sang đơn vị gốc phải là số nguyên",
      );
    const approved = exact(String(decision.approvedQtyBase));
    const othersTotal = orderedTotal(others);
    const isNewLine = !excludePoId || !old;
    if (isNewLine && othersTotal.gte(approved))
      throw validationError("Dòng yêu cầu bổ sung đã được lập đủ đơn mua");
    // BR-08: a new or raised line rounds up by its own carton only; it cannot borrow a bigger carton of another PO.
    const total = othersTotal.plus(amount);
    if (
      (isNewLine || amount.gt(String(old.qtyBase))) &&
      (isCarton ? total.minus(factor).gte(approved) : total.gt(approved))
    )
      throw validationError("Sản phẩm hoặc lượng PO vượt nguồn được duyệt");
    const current = {
      qtyBase: amount,
      enteredQty: line.enteredQty,
      baseUnitsPerUnit: factor,
      isCarton,
    };
    if (!groupWithinApproved([...others, current], decision.approvedQtyBase))
      throw validationError(
        othersTotal.gte(approved)
          ? "Dòng yêu cầu bổ sung đã được lập đủ đơn mua"
          : "Sản phẩm hoặc lượng PO vượt nguồn được duyệt",
      );
    if (amount.lte(0)) {
      throw validationError("Số lượng sau quy đổi phải lớn hơn 0");
    }

    if (amount.decimalPlaces() > 6) {
      throw validationError(
        "Số lượng sau quy đổi không được vượt quá 6 chữ số thập phân",
      );
    }
    const enteredQty = normalizedEnteredQty(
      amount,
      factor,
      product,
      enteredUom,
      line.enteredQty,
    );
    items.push(
      copyItem(source, amount.toFixed(), {
        _id: old?._id ?? newId(),
        lineNo: index + 1,
        requestItemId: source._id,
        ...(await pricedLine(product, line, amount, session)),
        enteredUnit: uomCode,
        baseUnitSnapshot: saved ? saved.baseUnitSnapshot : product.baseUnit,
        baseUnitsPerUnit: factor,
        enteredQty,
        // The lot chosen on the request stays there; a PO line never carries one.
        lotId: undefined,
        packagingSnapshot: (saved ?? picked).packagingSnapshot,
        sources: [
          sourceLink(rr, source, amount.toFixed(), "REPLENISHMENT_PURCHASE"),
        ],
      }),
    );
  }
  return { request, supplier, items, total: orderedAmount(items) };
}

const orderedAmount = (items) =>
  items.reduce((sum, item) => sum.plus(item.lineAmount), exact("0")).toFixed();

export function createPurchaseOrder(user, input) {
  return command(
    user,
    "CREATE_PURCHASE_ORDER",
    PO_CREATE_PERMISSIONS,
    null,
    input,
    replayPoCreate,
    async (session, actor) => {
      requirePermission(
        actor,
        createPermission(Boolean(input.lines[0].rrLineId)),
      );
      checkExpectedOn(input.expectedOn);
      const { request, supplier, items, total } = await draftItems(
        actor,
        input,
        session,
      );
      // Serialize concurrent PO creation/update/confirm and RR close/cancel on the same RR.
      if (request) await touchReplenishment(request, session);
      const po = await newDocument(
        PurchaseOrder,
        "PO",
        actor,
        {
          warehouseId: input.warehouseId,
          supplierId: input.supplierId,
          expectedOn: input.expectedOn,
          ...(request && {
            approvedRequestRevision: request.header.approvedRevision,
          }),
          supplierSnapshot: {
            code: supplier.code,
            name: supplier.name,
            phone: supplier.phone,
          },
        },
        items,
      );
      if (request) {
        po.replenishmentRequestId = request._id;
        po.sources = [sourceLink(request)];
      }
      po.totalAmount = total;
      po.currency = input.currency;
      await po.save({ session });
      return { document: po };
    },
  );
}
export function updatePurchaseOrder(user, id, input) {
  return command(
    user,
    "UPDATE_PURCHASE_ORDER",
    PO_MANAGE_PERMISSIONS,
    id,
    input,
    findManagedPurchaseOrder,
    async (session, actor) => {
      const po = await findManagedPurchaseOrder(id, actor, session);
      checkVersion(po, input.expectedVersion);
      if (po.workflowStatus !== "DRAFT")
        throw validationError("Chỉ sửa trực tiếp PO nháp");
      if (isRrPo(po) !== Boolean(input.lines[0].rrLineId))
        throw validationError("Không đổi dạng PO");
      if (!same(po.header.warehouseId, input.warehouseId))
        throw validationError(
          "Không đổi kho sau khi đã cấp mã đơn mua; hủy và lập đơn mới",
        );
      checkExpectedOn(input.expectedOn, po.header.expectedOn);
      const prepared = await draftItems(
        actor,
        input,
        session,
        po.items,
        po._id,
      );
      if (prepared.request) {
        if (!same(prepared.request._id, po.replenishmentRequestId))
          throw validationError("Không đổi RR nguồn của PO");
        await touchReplenishment(prepared.request, session);
      }
      po.items = prepared.items;
      po.totalAmount = prepared.total;
      po.currency = input.currency;
      po.header.supplierId = input.supplierId;
      po.header.expectedOn = input.expectedOn;
      po.header.supplierSnapshot = {
        code: prepared.supplier.code,
        name: prepared.supplier.name,
        phone: prepared.supplier.phone,
      };
      return {
        document: await saveVersion(po, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
      };
    },
  );
}
export function confirmPurchaseOrder(user, id, input) {
  return command(
    user,
    "CONFIRM_PURCHASE_ORDER",
    PO_MANAGE_PERMISSIONS,
    id,
    input,
    findManagedPurchaseOrder,
    async (session, actor) => {
      const po = await findManagedPurchaseOrder(id, actor, session);
      checkVersion(po, input.expectedVersion);
      if (po.workflowStatus !== "DRAFT" || !po.items.length)
        throw validationError("PO không phải nháp có dòng hàng");
      const cartonCodes = await loadCartonCodes(session);
      let rr, approval, existingByLine;
      if (isRrPo(po)) {
        rr = po.replenishmentRequestId
          ? await ReplenishmentRequest.findById(
              po.replenishmentRequestId,
            ).session(session)
          : null;
        if (
          rr?.workflowStatus !== "APPROVED" ||
          rr.header.approvedRevision !== po.header.approvedRequestRevision
        )
          throw validationError("Nguồn RR đã đổi");
        approval = await ApprovalHistory.findOne({
          _id: rr.header.latestDecisionId,
          subjectType: "replenishment_requests",
          subjectId: rr._id,
          subjectRevision: rr.header.approvedRevision,
          decision: "APPROVE",
        }).session(session);
        await touchReplenishment(rr, session);
        existingByLine = await orderedByRrLine(
          rr._id,
          session,
          cartonCodes,
          po._id,
        );
      }
      const seen = new Set();
      for (const item of po.items) {
        if (
          !item.priceUnit ||
          item.priceUnitsPerBase == null ||
          !exact(item.priceUnitsPerBase).gt(0)
        ) {
          throw validationError(
            "Dòng PO thiếu đơn vị hoặc hệ số tính giá hợp lệ",
          );
        }
        const isCarton = isCartonLine(item, cartonCodes);
        if (isCarton && !exact(item.enteredQty).isInteger())
          throw validationError("Số lượng đóng gói phải là số nguyên");
        const key = String(rr ? rrItemIdOf(item) : item.productId);
        if (rr) {
          const source = rr.items.id(key);
          const decision = approval?.itemDecisions.find((row) =>
            same(row.itemId, key),
          );
          const current = {
            qtyBase: item.qtyBase,
            enteredQty: item.enteredQty,
            baseUnitsPerUnit: item.baseUnitsPerUnit,
            isCarton,
          };
          if (
            !source ||
            !decision ||
            seen.has(key) ||
            !same(source.productId, item.productId) ||
            !groupWithinApproved(
              [...(existingByLine.get(key) ?? []), current],
              decision.approvedQtyBase,
            )
          )
            throw validationError("Nguồn duyệt PO không còn hợp lệ");
        } else if (seen.has(key)) {
          throw validationError(
            "Mỗi sản phẩm chỉ được có một dòng trên PO không tham chiếu",
          );
        }
        seen.add(key);
        if (
          !(await Product.exists({
            _id: item.productId,
            isActive: true,
          }).session(session))
        )
          throw validationError("Sản phẩm đã ngừng hoạt động");
      }
      if (
        !(await Supplier.exists({
          _id: po.header.supplierId,
          status: "ACTIVE",
        }).session(session))
      )
        throw validationError("NCC đã ngừng hoạt động");
      if (
        !(await Warehouse.exists({
          _id: po.header.warehouseId,
          isActive: true,
        }).session(session))
      )
        throw validationError("Kho đã ngừng hoạt động");
      po.workflowStatus = "OPEN";
      po.header.issuedAt = new Date();
      return {
        document: await saveVersion(po, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
      };
    },
  );
}
export function rescheduleExpectedOn(user, id, input) {
  return command(
    user,
    "RESCHEDULE_PO_EXPECTED_ON",
    PO_MANAGE_PERMISSIONS,
    id,
    input,
    findManagedPurchaseOrder,
    async (session, actor) => {
      const po = await findManagedPurchaseOrder(id, actor, session);
      checkVersion(po, input.expectedVersion);
      if (!["OPEN", "PARTIAL"].includes(po.workflowStatus))
        throw validationError("PO không còn mở");
      checkExpectedOn(input.expectedOn);

      const before = po.header.expectedOn?.toISOString() ?? null;
      po.header.expectedOn = input.expectedOn;
      return {
        document: await saveVersion(po, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
        reason: input.reason,
        auditChanges: [
          {
            field: "header.expectedOn",
            before,
            after: po.header.expectedOn.toISOString(),
          },
        ],
      };
    },
  );
}
async function validateClose(po, lines, session) {
  const quantities = await purchaseOrderQuantities(po, session),
    seen = new Set();
  for (const row of lines) {
    const available = quantities.find(
      (item) => item.lineId === String(row.poLineId),
    );
    if (available && row.unit !== available.quantityUnit)
      throw new ApiError(
        409,
        "Đơn vị chốt thiếu không khớp, hãy tải lại trang",
      );
    const item = po.items.id(row.poLineId);
    const product =
      item && (await Product.findById(item.productId).session(session));
    const quantity = exact(row.qty);
    if (
      !available?.countsCartons &&
      product?.wholeBaseUnits &&
      !quantity.isInteger()
    )
      throw validationError(
        "Lượng chốt thiếu phải đúng đơn vị gốc của sản phẩm",
      );
    if (
      !available ||
      seen.has(row.poLineId) ||
      quantity.gt(
        exact(available.outstandingQtyBase).minus(
          available.openDraftCommitmentQtyBase,
        ),
      )
    )
      throw validationError("Lượng chốt thiếu vượt phần chưa cam kết");
    seen.add(row.poLineId);
  }
}
// One step by the Accountant (user decision 16/11/2026): no Owner approval and
// evidence optional. The remainder cancellation cannot be undone; the audit
// entry keeps the lines, reason and any evidence.
export function closeRemainder(user, id, input) {
  return command(
    user,
    "CLOSE_PO_REMAINDER",
    PO_MANAGE_PERMISSIONS,
    id,
    input,
    findManagedPurchaseOrder,
    async (session, actor) => {
      const po = await findManagedPurchaseOrder(id, actor, session);
      checkVersion(po, input.expectedVersion);
      if (!["OPEN", "PARTIAL"].includes(po.workflowStatus))
        throw validationError("PO không còn mở");
      // Closing first would strand the counted goods: the draft could no longer be confirmed (user decision 27/11/2026).
      if (await hasDraftInspection(po, session))
        throw validationError(
          "PO còn phiếu nhập kho nháp. Nhập kho hoặc hủy phiếu trước khi chốt thiếu",
        );
      await evidenceFor(actor, po, input.evidenceIds, session);
      await validateClose(po, input.lines, session);
      const cartonCodes = await loadCartonCodes(session);
      const affectedProducts = input.lines.map(
        (row) => po.items.id(row.poLineId).productId,
      );
      await lockProducts(affectedProducts, session);
      for (const row of input.lines) {
        const item = po.items.id(row.poLineId);
        // Stored at the PO factor, the form the line's qtyBase uses.
        item.cancelledRemainderQtyBase = exact(
          item.cancelledRemainderQtyBase ?? "0",
        )
          .plus(orderSideBase(item, row.qty, cartonCodes))
          .toFixed();
      }
      const quantities = await purchaseOrderQuantities(po, session);
      if (quantities.every((row) => exact(row.outstandingQtyBase).isZero())) {
        po.workflowStatus = "CLOSED";
        po.header.closedAt = new Date();
      }
      po.header.closureReason = input.reason;
      const saved = await saveVersion(po, input.expectedVersion, session);
      await notifyCommitmentShortage(affectedProducts, session);
      return {
        document: saved,
        versionBefore: input.expectedVersion,
        reason: input.reason,
        auditChanges: [
          {
            field: "closure",
            before: null,
            after: { lines: input.lines, evidenceIds: input.evidenceIds ?? [] },
          },
        ],
      };
    },
  );
}
// Only the reversed quantity becomes receivable again; the short-closed quantity stays closed.
export function reopenPurchaseOrder(user, id, input) {
  return command(
    user,
    "REOPEN_PURCHASE_ORDER",
    PO_MANAGE_PERMISSIONS,
    id,
    input,
    findManagedPurchaseOrder,
    async (session, actor) => {
      const po = await findManagedPurchaseOrder(id, actor, session);
      checkVersion(po, input.expectedVersion);
      if (po.workflowStatus !== "CLOSED")
        throw validationError("PO không ở trạng thái đã đóng");
      const quantities = await purchaseOrderQuantities(po, session);
      if (!reopenable(po, quantities))
        throw validationError("PO không có lượng chưa nhận để mở lại");
      po.workflowStatus = receivingStatus(quantities);
      po.header.closedAt = undefined;
      return {
        document: await saveVersion(po, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
        reason: input.reason,
        auditChanges: [
          {
            field: "workflowStatus",
            before: "CLOSED",
            after: po.workflowStatus,
          },
        ],
      };
    },
  );
}
// QD-07: edit an issued PO by returning it to draft; confirming again re-checks the request and its limit.
export function returnPurchaseOrderToDraft(user, id, input) {
  return command(
    user,
    "RETURN_PURCHASE_ORDER_TO_DRAFT",
    PO_MANAGE_PERMISSIONS,
    id,
    input,
    findManagedPurchaseOrder,
    async (session, actor) => {
      const po = await findManagedPurchaseOrder(id, actor, session);
      checkVersion(po, input.expectedVersion);
      const blocker = await returnToDraftBlocker(po, session);
      if (blocker) throw validationError(blocker);
      // Same RR timestamp write as creation, so a concurrent RR close cannot slip through.
      if (po.replenishmentRequestId) {
        const rr = await ReplenishmentRequest.findById(
          po.replenishmentRequestId,
        ).session(session);
        await touchReplenishment(rr, session);
      }
      const affectedProducts = po.items.map((item) => item.productId);
      await lockProducts(affectedProducts, session);
      po.workflowStatus = "DRAFT";
      po.header.issuedAt = undefined;
      const saved = await saveVersion(po, input.expectedVersion, session);
      await notifyCommitmentShortage(affectedProducts, session);
      return {
        document: saved,
        versionBefore: input.expectedVersion,
        reason: input.reason,
      };
    },
  );
}
export function cancelPurchaseOrder(user, id, input) {
  return command(
    user,
    "CANCEL_PURCHASE_ORDER",
    PO_MANAGE_PERMISSIONS,
    id,
    input,
    findManagedPurchaseOrder,
    async (session, actor) => {
      const po = await findManagedPurchaseOrder(id, actor, session);
      checkVersion(po, input.expectedVersion);
      const blocker = await cancelBlocker(po, session);
      if (blocker) throw validationError(blocker);
      // Same RR timestamp write as creation: a concurrent new PO or RR cancel
      // conflicts with this transaction instead of both committing.
      const rrId = po.replenishmentRequestId;
      if (rrId) {
        const rr = await ReplenishmentRequest.findById(rrId).session(session);
        if (rr) await touchReplenishment(rr, session);
      }
      const affectedProducts =
        po.workflowStatus === "OPEN"
          ? po.items.map((item) => item.productId)
          : [];
      await lockProducts(affectedProducts, session);
      po.workflowStatus = "CANCELLED";
      po.cancelReason = input.reason;
      po.cancelledBy = actor._id;
      po.cancelledAt = new Date();
      const saved = await saveVersion(po, input.expectedVersion, session);
      // A cancelled PO drops its RR link so the RR's linked-PO lookup skips it; sources[] keeps history.
      if (rrId) {
        await PurchaseOrder.updateOne(
          { _id: po._id, version: saved.version },
          { $unset: { replenishmentRequestId: 1 } },
          { session },
        );
      }
      if (affectedProducts.length)
        await notifyCommitmentShortage(affectedProducts, session);
      return {
        document: saved,
        versionBefore: input.expectedVersion,
        reason: input.reason,
      };
    },
  );
}
