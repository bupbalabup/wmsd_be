// Frozen migration from c6e57f2^ for the legacy-data regression suite only.
import { parseArgs } from "node:util";
import mongoose from "mongoose";
import {
  CustodyReceipt, GoodsArrival, GoodsInspection, PurchaseOrder, PurchaseReceipt,
  ReplenishmentRequest, Role, User,
} from "../../src/models/runtime.js";
import { appendAudit } from "../../src/shared/utils/audit.js";
import { loadCartonCodes } from "../../src/shared/utils/conversions.js";
import { transaction } from "../../src/shared/utils/persistence.js";

const reason = "Đổi quy trình 07/12/2026";
const action = "MIGRATE_PURCHASE_FLOW_2026_12_07";
const inspectionCollection = GoodsInspection.collection.name;
const arrivalCollection = GoodsArrival.collection.name;
const poCollection = PurchaseOrder.collection.name;
const byId = (rows) => new Map(rows.map((row) => [String(row._id), row]));
const refIds = (document, collection) => (document.sources ?? [])
  .filter((source) => source.subjectCollection === collection)
  .map((source) => source.documentId).filter(Boolean);
const sourceFilter = (collection, ids, path = "sources") => ({
  [path]: { $elemMatch: { subjectCollection: collection, documentId: { $in: ids } } },
});
const arrivalOf = (inspection) => inspection.header?.arrivalId ?? refIds(inspection, arrivalCollection)[0];
const poOf = (document) => document?.header?.purchaseOrderId ?? refIds(document ?? {}, poCollection)[0];
const receiptInspections = (receipt) => [
  ...refIds(receipt, inspectionCollection),
  ...(receipt.items ?? []).flatMap((item) => [
    ...(item.inspectionId ? [item.inspectionId] : []), ...refIds(item, inspectionCollection),
  ]),
];
const affectedStock = (receipt) => receipt.stockTransactionId || ["POSTED", "REVERSED", "CLOSED"].includes(receipt.workflowStatus);
const documented = (doc) => doc.documentNo ?? String(doc._id);

function inspectionUpdate(inspection, arrival, cartonCodes) {
  const insSet = {}, arrSet = {}, insUnset = {};
  const arrivalLineIndex = new Map(arrival.items.map((item, index) => [String(item._id), index]));
  for (const [index, item] of inspection.items.entries()) {
    const packaging = item.enteredUnit !== item.baseUnitSnapshot || cartonCodes.has(item.enteredUnit) ? "SEALED" : "LOOSE";
    if (item.details.packagingCondition !== packaging) insSet["items." + index + ".details.packagingCondition"] = packaging;
    if (Object.hasOwn(item.details, "receivingLocationId")) insUnset["items." + index + ".details.receivingLocationId"] = "";
    const arrIndex = arrivalLineIndex.get(String(item.details.inspectedSourceLineId));
    if (arrIndex !== undefined && arrival.items[arrIndex].packagingCondition !== packaging)
      arrSet["items." + arrIndex + ".packagingCondition"] = packaging;
  }
  return { insSet, arrSet, insUnset };
}

async function receivingPlan(cartonCodes, session = null, group = null) {
  const arrivals = await GoodsArrival.find(group ? { $or: [
    { _id: { $in: group.arrivalIds } },
    { "header.purchaseOrderId": group.poId ?? { $in: [] } },
    sourceFilter(poCollection, group.poId ? [group.poId] : []),
  ] } : {}).select("documentNo workflowStatus version header sources items._id items.packagingCondition").session(session).lean();
  const arrivalIds = arrivals.map((row) => row._id);
  // Reinspections created by the custody module can share the original ARR.
  const inspections = await GoodsInspection.find({
    "sources.subjectCollection": { $ne: CustodyReceipt.collection.name },
    $or: group ? [
      { _id: { $in: group.inspectionIds } },
      { "header.arrivalId": { $in: arrivalIds } },
      sourceFilter(arrivalCollection, arrivalIds),
    ] : [
      { "header.arrivalId": { $ne: null } },
      { "sources.subjectCollection": arrivalCollection },
    ],
  }).select("documentNo workflowStatus version header sources items.enteredUnit items.baseUnitSnapshot items.details").session(session).lean();
  const inspectionIds = inspections.map((row) => row._id);
  const linked = [
    sourceFilter(inspectionCollection, inspectionIds),
    sourceFilter(inspectionCollection, inspectionIds, "items.sources"),
  ];
  const receipts = await PurchaseReceipt.find({
    workflowStatus: { $in: ["DRAFT", "POSTED", "REVERSED"] },
    ...(group && { $or: [
      { _id: { $in: group.receiptIds } },
      { "header.purchaseOrderId": group.poId ?? { $in: [] } },
      { "header.arrivalId": { $in: arrivalIds } },
      { "items.inspectionId": { $in: inspectionIds } },
      ...linked,
    ] }),
  }).select("documentNo workflowStatus version header sources items.inspectionId items.sources custodyDecisionId stockTransactionId").session(session).lean();
  const custody = await CustodyReceipt.find({
    "header.ownerType": "SUPPLIER",
    workflowStatus: { $in: ["DRAFT", "POSTED", "REVERSED", "CLOSED"] },
    $or: group ? [...linked, { _id: { $in: group.custodyIds } }] : [
      { "sources.subjectCollection": inspectionCollection },
      { "items.sources.subjectCollection": inspectionCollection },
    ],
  }).select("documentNo workflowStatus version header sources items.sources stockTransactionId").session(session).lean();

  const poIds = [...arrivals, ...receipts].map(poOf).filter(Boolean);
  const orders = byId(await PurchaseOrder.find({ _id: { $in: poIds } })
    .select("documentNo workflowStatus version header.warehouseId").session(session).lean());
  const arrivalById = byId(arrivals);
  const inspectionById = byId(inspections);
  const protectedInspections = new Set();
  const protectedArrivals = new Set();
  const directStockArrivals = new Set();
  for (const receipt of [...receipts, ...custody].filter(affectedStock)) {
    const ids = receiptInspections(receipt);
    for (const id of ids) {
      protectedInspections.add(String(id));
      const arrivalId = arrivalOf(inspectionById.get(String(id)) ?? {});
      if (arrivalId) protectedArrivals.add(String(arrivalId));
    }
    if (receipt.header.arrivalId) {
      protectedArrivals.add(String(receipt.header.arrivalId));
      if (!ids.length) directStockArrivals.add(String(receipt.header.arrivalId));
    }
  }

  const changes = [];
  const preserved = [];
  const cancelledArrivals = new Set();
  const queue = (step, Model, doc, poId, fields = {}, unset = {}, context = {}) => {
    changes.push({ step, Model, doc, poId, fields, unset, context });
  };
  const cancel = (step, Model, doc, poId, context) =>
    queue(step, Model, doc, poId, { workflowStatus: "CANCELLED" }, {}, context);
  const sourceInspection = (receipt) => receiptInspections(receipt)
    .map((id) => inspectionById.get(String(id))).find(Boolean);
  const sourceArrival = (receipt) => arrivalById.get(String(receipt.header.arrivalId ?? arrivalOf(sourceInspection(receipt) ?? {})));

  for (const gr of receipts) {
    if (gr.workflowStatus === "DRAFT" && !gr.custodyDecisionId && !affectedStock(gr))
      cancel(2, PurchaseReceipt, gr, poOf(gr) ?? poOf(sourceArrival(gr)));
  }
  for (const cr of custody) {
    if (cr.workflowStatus === "DRAFT" && !affectedStock(cr) && receiptInspections(cr).length)
      cancel(3, CustodyReceipt, cr, poOf(sourceArrival(cr)));
  }

  for (const ins of inspections) {
    const arrivalId = String(arrivalOf(ins));
    const arrival = arrivalById.get(arrivalId);
    const poId = poOf(arrival);
    const order = orders.get(String(poId));
    const context = { purchaseOrder: order?.documentNo ?? poId, deliveryReference: arrival?.header.deliveryReference };
    const hasStock = protectedInspections.has(String(ins._id)) || directStockArrivals.has(arrivalId);
    if (hasStock) {
      if (ins.workflowStatus === "CONFIRMED") {
        preserved.push({
          ...describe({ Model: GoodsInspection, doc: ins, context }),
          hasRejectedOrCustodyLines: ins.items.some((item) => ["REJECT", "CUSTODY"].includes(item.details?.ownershipDecision)),
          previousInspectionId: ins.header.previousInspectionId,
        });
      }
      continue;
    }

    let step;
    if (ins.workflowStatus === "CONFIRMED") step = 7;
    if (ins.workflowStatus === "DRAFT") {
      if (ins.items.some((item) => item.details?.qualityCode !== "GOOD" || item.details?.ownershipDecision !== "ACCEPT"))
        step = 4;
      else if (!["OPEN", "PARTIAL"].includes(order?.workflowStatus))
        step = 5;
      else {
        const { insSet, arrSet, insUnset } = inspectionUpdate(ins, arrival, cartonCodes);
        if (Object.keys(insSet).length || Object.keys(insUnset).length)
          queue(6, GoodsInspection, ins, poId, insSet, insUnset, context);
        if (Object.keys(arrSet).length) queue(6, GoodsArrival, arrival, poId, arrSet, {}, context);
      }
    }
    if (!step) continue;
    cancel(step, GoodsInspection, ins, poId, context);
    if (arrival && arrival.workflowStatus !== "CANCELLED" && !protectedArrivals.has(arrivalId) && !cancelledArrivals.has(arrivalId)) {
      cancel(step, GoodsArrival, arrival, poId, context);
      cancelledArrivals.add(arrivalId);
    }
  }
  return { changes, preserved, orders };
}

function describe({ doc, Model, context }) {
  return {
    collection: Model.collection.name,
    documentNo: documented(doc),
    workflowStatus: doc.workflowStatus,
    warehouseId: doc.header?.warehouseId ?? doc.warehouseId,
    ...context,
  };
}

async function applyChange({ Model, doc, fields = {}, unset = {} }, actorId, session) {
  const now = new Date();
  const set = { ...fields, updatedBy: actorId, updatedAt: now };
  if (fields.workflowStatus === "CANCELLED")
    Object.assign(set, { cancelReason: reason, cancelledAt: now, cancelledBy: actorId });
  // Update historical item details without recasting the embedded discriminators.
  const { modifiedCount } = await Model.collection.updateOne(
    { _id: doc._id, version: doc.version },
    { $set: set, ...(Object.keys(unset).length && { $unset: unset }), $inc: { version: 1 } },
    { session },
  );
  if (modifiedCount !== 1) throw new Error("Chứng từ đã thay đổi: " + documented(doc));
  const warehouseId = doc.header?.warehouseId ?? doc.warehouseId;
  await appendAudit({
    actorId, action, entityType: Model.collection.name, entityId: doc._id,
    versionBefore: doc.version, versionAfter: doc.version + 1, details: { reason },
    warehouseIds: warehouseId ? [warehouseId] : [],
    changes: [...Object.entries(fields), ...Object.keys(unset).map((field) => [field, null])]
      .map(([field, after]) => ({
        field, before: field.split(".").reduce((value, key) => value?.[key], doc) ?? null, after,
      })),
    session,
  });
}

async function migration(values) {
  const actorId = values.apply ? new mongoose.Types.ObjectId(values["actor-id"]) : undefined;
  const warehouseRole = await Role.findOne({ code: "WAREHOUSE" }).select("_id").lean();
  const authors = warehouseRole ? await User.distinct("_id", { roleId: warehouseRole._id }) : [];
  const candidates = await ReplenishmentRequest.find({
    createdBy: { $in: authors },
    workflowStatus: { $in: ["DRAFT", "SUBMITTED"] },
  }).select("documentNo workflowStatus createdBy version header.warehouseId").sort({ _id: 1 }).lean();
  const cartonCodes = await loadCartonCodes();
  const { changes, preserved } = await receivingPlan(cartonCodes);
  const pending = candidates.length + changes.length;
  let updated = 0, purchaseOrdersUpdated = 0;
  if (values.apply) {
    for (const rr of candidates) {
      updated += await transaction(async (session) => {
        if (!(await User.exists({ _id: rr.createdBy, roleId: warehouseRole._id }).session(session))) return 0;
        const doc = await ReplenishmentRequest.findOne({
          _id: rr._id, createdBy: rr.createdBy, workflowStatus: { $in: ["DRAFT", "SUBMITTED"] },
        }).session(session).lean();
        if (!doc) return 0;
        await applyChange({ Model: ReplenishmentRequest, doc, fields: { workflowStatus: "CANCELLED" } }, actorId, session);
        return 1;
      });
    }
    const groups = new Map();
    const keys = new Map([
      [GoodsArrival, "arrivalIds"], [GoodsInspection, "inspectionIds"],
      [PurchaseReceipt, "receiptIds"], [CustodyReceipt, "custodyIds"],
    ]);
    for (const { Model, doc, poId } of changes) {
      const key = poId ? "PO:" + poId : "ORPHAN";
      if (!groups.has(key)) groups.set(key, { poId, arrivalIds: [], inspectionIds: [], receiptIds: [], custodyIds: [] });
      groups.get(key)[keys.get(Model)].push(doc._id);
    }
    for (const group of groups.values()) {
      const result = await transaction(async (session) => {
        const planned = await receivingPlan(cartonCodes, session, group);
        const groupChanges = planned.changes.filter(({ poId }) => String(poId) === String(group.poId));
        const order = planned.orders.get(String(group.poId));
        for (const change of groupChanges.sort((a, b) => a.step - b.step))
          await applyChange(change, actorId, session);
        if (groupChanges.length && order) await applyChange({ Model: PurchaseOrder, doc: order }, actorId, session);
        return { updated: groupChanges.length, poUpdated: groupChanges.length && order ? 1 : 0 };
      });
      updated += result.updated;
      purchaseOrdersUpdated += result.poUpdated;
    }
  }
  const steps = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [index + 1, []]));
  steps[1] = candidates.map((doc) => describe({ Model: ReplenishmentRequest, doc }));
  for (const change of changes) steps[change.step].push(describe(change));
  steps[8] = preserved;
  console.log(JSON.stringify({
    database: mongoose.connection.name,
    dryRun: !values.apply,
    check: Boolean(values.check),
    candidates: candidates.map(({ documentNo, workflowStatus }) => ({ documentNo, workflowStatus })),
    steps: Object.fromEntries(Object.entries(steps).map(([step, documents]) => [step, { count: documents.length, documents }])),
    pending,
    updated,
    purchaseOrdersUpdated,
    skipped: values.apply ? Math.max(0, pending - updated) : 0,
  }, null, 2));
  if (values.check && pending) process.exitCode = 1;
}

const { values } = parseArgs({
  options: {
    apply: { type: "boolean" },
    "dry-run": { type: "boolean" },
    check: { type: "boolean" },
    "actor-id": { type: "string" },
  },
});
if ([values.apply, values["dry-run"], values.check].filter(Boolean).length > 1)
  throw new Error("Chọn --dry-run, --apply hoặc --check");
if (values.apply && !mongoose.isObjectIdOrHexString(values["actor-id"]))
  throw new Error("--apply yêu cầu --actor-id là ID tài khoản hệ thống");
const uri = process.env.MONGODB_URI;
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/wmsd_api_test_phase4_[a-f0-9]{24}\?replicaSet=\w+&directConnection=true$/.test(uri))
  throw new Error("Expected an isolated phase 4 test database");
try {
  await mongoose.connect(uri, { autoCreate: false, autoIndex: false });
  if (values.apply && !(await User.exists({ _id: values["actor-id"], isActive: true })))
    throw new Error("Tài khoản hệ thống không tồn tại hoặc đã ngừng hoạt động");
  await migration(values);
} finally {
  await mongoose.disconnect();
}
