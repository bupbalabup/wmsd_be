import { forbiddenError } from "../../shared/utils/ApiError.js";
import { currentRole } from "../../shared/utils/userRole.js";
import {
  exact,
  hasPermission,
  m,
  requireWarehouseAccess,
} from "./native.shared.js";
import { unarrivedLines } from "./customer-arrivals.js";
import { quantityProgress } from "./quantity-progress.js";

const supplierStates = ["READY", "PARTIAL", "ACKNOWLEDGED"];
const activeStatuses = ["DRAFT", "CONFIRMED"];

function supplierFlow(doc) {
  const custody = doc.items.map(
    (item) =>
      item.details?.ownerType === "SUPPLIER" ||
      item.sources?.some(
        (source) => source.subjectCollection === "custody_receipts",
      ),
  );
  if (!custody.some(Boolean)) return "STORE";
  return custody.every(Boolean) ? "CUSTODY" : "MIXED";
}

function customerRows(doc) {
  const batches = new Map();
  const replaced = new Set(
    (doc.inspectionCorrections ?? []).map((row) => row.returnVersion),
  );
  for (const record of doc.inspections ?? []) {
    // A confirmation writes one record per line at the same parent version.
    const key = record.returnVersion ?? String(record._id);
    if (!batches.has(key)) batches.set(key, { record, lineCount: 0 });
    batches.get(key).lineCount += 1;
  }
  const sequences = new Map();
  let sequence = 0;
  const rows = [...batches.values()].map(({ record, lineCount }) => {
    const number = sequences.get(record.replacesReturnVersion) ?? ++sequence;
    if (record.returnVersion != null)
      sequences.set(record.returnVersion, number);
    return {
      inspectionId: String(record._id),
      sequence: number,
      status: replaced.has(record.returnVersion) ? "CANCELLED" : "CONFIRMED",
      recordedAt: record.inspectedAt,
      lineCount,
    };
  });
  const pending = doc.pendingInspection;
  const lastInspection = doc.inspections?.at(-1)?.returnVersion;
  const isReplacement = replaced.has(lastInspection);
  const nextSequence = isReplacement
    ? sequences.get(lastInspection)
    : sequence + 1;
  const replacement = isReplacement ? { nextAction: "REPLACE_INSPECTION" } : {};
  if (pending && ["OPEN", "INSPECTED"].includes(doc.workflowStatus)) {
    rows.push({
      status: "DRAFT",
      sequence: nextSequence,
      recordedAt: pending.savedAt,
      editMode: pending.reassess ? "reassess" : "inspect",
      lineCount: pending.lines?.length ?? 0,
      ...replacement,
    });
  } else if (!pending && doc.workflowStatus === "OPEN") {
    rows.push({
      status: "WAITING",
      sequence: nextSequence,
      editMode: "inspect",
      lineCount:
        doc.header.arrivalMode === "MULTIPLE"
          ? unarrivedLines(doc).length
          : (doc.items?.length ?? 0),
      ...replacement,
    });
  }
  return rows;
}

async function postingActions(items, customers, suppliers, user) {
  const customerById = new Map(customers.map((doc) => [String(doc._id), doc]));
  const supplierById = new Map(suppliers.map((doc) => [String(doc._id), doc]));
  const customerBatches = items
    .filter((row) => row.flow === "CUSTOMER" && row.status === "CONFIRMED")
    .map((row) => {
      const doc = customerById.get(row.returnId);
      const record = doc.inspections.find(
        (inspection) => String(inspection._id) === row.inspectionId,
      );
      const batch =
        record.returnVersion == null
          ? [record]
          : doc.inspections.filter(
              (inspection) => inspection.returnVersion === record.returnVersion,
            );
      return {
        row,
        doc,
        inspectionIds: new Set(
          batch.map((inspection) => String(inspection._id)),
        ),
      };
    });
  const supplierBatches = items
    .filter(
      (row) =>
        row.flow !== "CUSTOMER" &&
        ["CONFIRMED", "DISPATCHED"].includes(row.status),
    )
    .map((row) => ({
      row,
      inspection: supplierById
        .get(row.returnId)
        .preDispatchInspections.find(
          (record) => String(record._id) === row.inspectionId,
        ),
    }));
  const customerIds = [
    ...new Set(customerBatches.map(({ row }) => row.returnId)),
  ];
  const dispatchIds = [
    ...new Set(
      supplierBatches
        .filter(({ row }) => row.status === "CONFIRMED")
        .flatMap(({ inspection }) => inspection.draftDispatchIds ?? []),
    ),
  ];
  const draftQuery = { _id: { $in: dispatchIds }, workflowStatus: "DRAFT" };
  const [receipts, issues, releases] = await Promise.all([
    customerIds.length
      ? m.CustomerReturnReceipt.find({
          "header.returnId": { $in: customerIds },
          workflowStatus: { $in: ["DRAFT", "REVERSED"] },
        })
          .select("header.returnId workflowStatus items.inspectionId")
          .lean()
      : [],
    dispatchIds.length
      ? m.SupplierReturnIssue.find(draftQuery).select("_id").lean()
      : [],
    dispatchIds.length
      ? m.CustodyRelease.find(draftQuery).select("_id").lean()
      : [],
  ]);
  const canPost = hasPermission(user, "customer_return:post");
  for (const { row, doc, inspectionIds } of customerBatches) {
    const linked = receipts.filter(
      (receipt) =>
        String(receipt.header.returnId) === row.returnId &&
        receipt.items.some((item) =>
          inspectionIds.has(String(item.inspectionId)),
        ),
    );
    const draft = linked.find((receipt) => receipt.workflowStatus === "DRAFT");
    if (draft && canPost && !doc.pendingInspection?.reassess) {
      row.nextAction = "OPEN_RECEIPT_DRAFT";
      row.postingDraftId = String(draft._id);
    } else if (
      ["ACCEPTED", "PARTIAL"].includes(doc.workflowStatus) &&
      inspectionIds.has(String(doc.inspections.at(-1)._id)) &&
      linked.some((receipt) => receipt.workflowStatus === "REVERSED")
    ) {
      row.nextAction = "REVIEW_REVERSED_RECEIPT";
    }
  }
  const liveDrafts = new Set(
    [...issues, ...releases].map((draft) => String(draft._id)),
  );
  const canOpenIssue = hasPermission(user, "goods_issue:read");
  for (const { row, inspection } of supplierBatches) {
    const drafts =
      row.status === "CONFIRMED"
        ? (inspection.draftDispatchIds ?? []).filter((id) => liveDrafts.has(id))
        : [];
    if (drafts.length > 1 || (drafts.length === 1 && canOpenIssue)) {
      row.nextAction = "OPEN_DISPATCH_DRAFT";
      if (drafts.length === 1) row.postingDraftId = drafts[0];
    } else if (
      row.status === "DISPATCHED" &&
      inspection.reversedDispatchIds?.length
    ) {
      row.nextAction = "REVIEW_REVERSED_DISPATCH";
    }
  }
}

async function supplierDispatches(docs) {
  if (!docs.length) return new Map();
  const ids = docs.map((doc) => doc._id);
  const [issues, releases] = await Promise.all([
    m.SupplierReturnIssue.find({
      "header.supplierReturnId": { $in: ids },
      workflowStatus: "POSTED",
    })
      .select(
        "documentKind workflowStatus header.supplierReturnId items.qtyBase items.sources.itemId",
      )
      .lean(),
    m.CustodyRelease.find({
      "sources.documentId": { $in: ids },
      workflowStatus: "POSTED",
    })
      .select(
        "documentKind workflowStatus sources.documentId items.qtyBase items.sources.itemId",
      )
      .lean(),
  ]);
  const byReturn = new Map();
  function append(id, doc) {
    const key = String(id);
    byReturn.set(key, [...(byReturn.get(key) ?? []), doc]);
  }
  for (const issue of issues) append(issue.header.supplierReturnId, issue);
  for (const release of releases) {
    for (const id of new Set(
      (release.sources ?? []).map((link) => String(link.documentId)),
    ))
      append(id, release);
  }
  return byReturn;
}

export async function listReturnInspections(user, query) {
  const inspectCustomer =
    hasPermission(user, "customer_return:inspect") &&
    hasPermission(user, "customer_return:read");
  const inspectSupplier =
    hasPermission(user, "supplier_return:dispatch") &&
    hasPermission(user, "supplier_return:read");
  if (!inspectCustomer && !inspectSupplier) throw forbiddenError();
  if (query.warehouseId) requireWarehouseAccess(user, query.warehouseId);
  const scope = query.warehouseId
    ? { "header.warehouseId": query.warehouseId }
    : currentRole(user)?.code === "OWNER"
      ? {}
      : { "header.warehouseId": { $in: user.warehouseIds ?? [] } };
  if (query.search) {
    const escaped = query.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    scope.documentNo = { $regex: escaped, $options: "i" };
  }
  const includeWaiting = !query.status || query.status === "WAITING";
  const customerHistory = { "inspections.0": { $exists: true } };
  const customerDraft = {
    pendingInspection: { $ne: null },
    workflowStatus: { $in: ["OPEN", "INSPECTED"] },
  };
  const supplierHistory = { "preDispatchInspections.0": { $exists: true } };
  const supplierWaiting = {
    "header.inspectionRequired": true,
    workflowStatus: { $in: supplierStates },
    items: { $elemMatch: { "details.agreedQty": { $gt: 0 } } },
    preDispatchInspections: {
      $not: { $elemMatch: { status: { $in: activeStatuses } } },
    },
  };
  const [customers, suppliers] = await Promise.all([
    inspectCustomer && (!query.flow || query.flow === "CUSTOMER")
      ? m.CustomerReturn.find({
          ...scope,
          $or: [
            customerHistory,
            customerDraft,
            ...(includeWaiting ? [{ workflowStatus: "OPEN" }] : []),
          ],
        })
          .select(
            "documentNo workflowStatus header.warehouseId header.arrivalMode updatedAt createdAt items._id inspections._id inspections.returnLineId inspections.returnVersion inspections.replacesReturnVersion inspections.inspectedAt inspectionCorrections.returnVersion inspectionCorrections.retiredLineIds pendingInspection.savedAt pendingInspection.reassess pendingInspection.lines.returnLineId",
          )
          .lean()
      : [],
    inspectSupplier && query.flow !== "CUSTOMER"
      ? m.SupplierReturn.find({
          ...scope,
          $or: [supplierHistory, ...(includeWaiting ? [supplierWaiting] : [])],
        })
          .select(
            "documentNo workflowStatus header.warehouseId header.inspectionRequired updatedAt createdAt items._id items.qtyBase items.details.ownerType items.details.agreedQty items.details.shortClosedQty items.sources.subjectCollection preDispatchInspections._id preDispatchInspections.status preDispatchInspections.inspectedAt preDispatchInspections.lines.itemId preDispatchInspections.draftDispatchIds preDispatchInspections.reversedDispatchIds",
          )
          .lean()
      : [],
  ]);
  const records = [];
  function append(doc, flow, rows) {
    if (
      query.flow &&
      flow !== query.flow &&
      !(flow === "MIXED" && ["STORE", "CUSTODY"].includes(query.flow))
    )
      return;
    for (const row of rows) {
      if (query.status && row.status !== query.status) continue;
      records.push({
        ...row,
        flow,
        returnId: String(doc._id),
        returnNo: doc.documentNo,
        warehouseId: String(doc.header.warehouseId),
        recordedAt: row.recordedAt ?? doc.updatedAt ?? doc.createdAt,
      });
    }
  }
  for (const doc of customers) append(doc, "CUSTOMER", customerRows(doc));
  const waiting = includeWaiting
    ? suppliers.filter(
        (doc) =>
          doc.header.inspectionRequired &&
          supplierStates.includes(doc.workflowStatus) &&
          doc.items.every((item) => item.details?.agreedQty != null) &&
          !doc.preDispatchInspections?.some((record) =>
            activeStatuses.includes(record.status),
          ),
      )
    : [];
  const dispatches = await supplierDispatches(waiting);
  const awaiting = new Set(
    waiting
      .filter((doc) =>
        quantityProgress(
          "supplier-returns",
          doc,
          dispatches.get(String(doc._id)),
        ).some((line) => exact(line.remaining).gt(0)),
      )
      .map((doc) => String(doc._id)),
  );
  for (const doc of suppliers) {
    const rows = (doc.preDispatchInspections ?? []).map((record, index) => ({
      inspectionId: String(record._id),
      sequence: index + 1,
      status: record.status,
      recordedAt: record.inspectedAt,
      lineCount: record.lines?.length ?? 0,
      ...(record.status === "DRAFT" &&
        supplierStates.includes(doc.workflowStatus) && {
          editMode: "supplier",
        }),
    }));
    if (awaiting.has(String(doc._id))) {
      rows.push({
        status: "WAITING",
        editMode: "supplier",
        lineCount: doc.items.length,
      });
    }
    append(doc, supplierFlow(doc), rows);
  }
  records.sort(
    (a, b) =>
      +new Date(b.recordedAt || 0) - +new Date(a.recordedAt || 0) ||
      b.returnNo.localeCompare(a.returnNo) ||
      (b.sequence ?? 0) - (a.sequence ?? 0),
  );
  const start = (query.page - 1) * query.limit;
  const items = records.slice(start, start + query.limit);
  const [warehouses] = await Promise.all([
    m.Warehouse.find({
      _id: { $in: [...new Set(items.map((row) => row.warehouseId))] },
    })
      .select("code name")
      .lean(),
    postingActions(items, customers, suppliers, user),
  ]);
  const warehouseById = new Map(
    warehouses.map((warehouse) => [String(warehouse._id), warehouse]),
  );
  return {
    items: items.map((row) => {
      const warehouse = warehouseById.get(row.warehouseId);
      return {
        ...row,
        warehouseCode: warehouse?.code,
        warehouseName: warehouse?.name,
      };
    }),
    total: records.length,
    page: query.page,
    limit: query.limit,
  };
}
