import app from "../src/app.js";
import jwt from "jsonwebtoken";
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import * as m from "../src/models/runtime.js";
import {
  PERMISSION_CATALOGUE,
  ROLE_PERMISSIONS,
} from "../src/seeds/data/permissions.data.js";
const enabled = process.env.RUN_NATIVE_API_TESTS === "1";
const run = (name, fn) => test(name, { skip: !enabled }, fn);
let owner,
  worker,
  accountant,
  warehouse,
  product,
  supplier,
  server;
const key = () => new mongoose.Types.ObjectId().toString();
const input = () => ({ operationKey: key() });
test.before(async () => {
  if (!enabled) return;
  // A new isolated test database each run. Never use the application's URI.
  await mongoose.connect(
    `mongodb://127.0.0.1:${process.env.MONGODB_TEST_PORT || 27017}/wmsd_api_test_rr_warnings_${key()}?replicaSet=${process.env.MONGODB_TEST_REPLICA_SET || "rs0"}`,
    { serverSelectionTimeoutMS: 5000 },
  );
  for (const Model of m.models.values()) {
    await Model.createCollection();
    await Model.createIndexes();
  }
  const [, carton, area] = await m.Uom.create([
    { code: "PIECE", name: "Viên" },
    { code: "BOX", name: "Thùng", isCarton: true },
    { code: "M2", name: "Mét vuông", areaMm2: "1000000" },
  ]);
  const permissions = await m.Permission.insertMany(
    PERMISSION_CATALOGUE.map((p) => ({
      code: p.code,
      description: p.description,
      name: p.code,
    })),
  );
  const roles = [];
  for (const code of ["OWNER", "WAREHOUSE", "ACCOUNTANT"])
    roles.push(
      await m.Role.create({
        code,
        name: code,
        permissionIds: permissions
          .filter((p) => ROLE_PERMISSIONS[code].includes(p.code) ||
          (code === "OWNER" && p.code === "replenishment_request:create"))
          .map((p) => p._id),
      }),
    );
  warehouse = await m.Warehouse.create({
    code: "TEST",
    name: "Test warehouse",
    lengthMm: "10000",
    widthMm: "10000",
    clearHeightMm: "3000",
  });
  const users = [];
  for (const role of roles) {
    const u = await m.User.create({
      username: role.code.toLowerCase(),
      fullName: role.code,
      passwordHash: "test-only-unused",
      roleId: role._id,
      warehouseIds: [warehouse._id],
    });
    users.push(
      await m.User.findById(u._id).populate({
        path: "roleId",
        populate: { path: "permissionIds" },
      }),
    );
  }
  [owner, worker, accountant] = users;
  const category = await m.Category.create({ code: "TILE", name: "Tile" });
  product = await m.Product.create({
    sku: "TEST",
    name: "Test tile",
    manufacturerCode: "TEST",
    categoryId: category._id,
    color: "White",
    baseUnit: "PIECE",
    wholeBaseUnits: true,
    lengthMm: "600",
    widthMm: "600",
    heightMm: "10",
  });
  await m.Conversion.create([
    { uomId: carton._id, basePerUnit: "4" },
    { uomId: area._id, basePerUnit: "2.777777777778" },
  ].map(unit => ({
    ...unit, productId: product._id, productBatchId: null, validFrom: new Date(0),
    version: 1, verificationReference: "RR quantity fixture", createdBy: owner._id,
  })));
  supplier = await m.Supplier.create({
    code: "SUP",
    name: "Supplier",
    status: "ACTIVE",
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
});
test.after(async () => {
  if (enabled) {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (!mongoose.connection.name.startsWith("wmsd_api_test_rr_warnings_"))
      throw Error("Unsafe test DB");
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test.beforeEach(async () => {
  if (!enabled) return;
  await m.PurchaseOrder.deleteMany({});
  await m.ReplenishmentRequest.deleteMany({});
});

// Always in the future so "not before today" validation never expires.
const nextYear = new Date().getUTCFullYear() + 1;
const rr = "/replenishments";
const po = "/purchase-orders";
const accepted = { independentNeedConfirmed: true, independentNeedReason: "Nhu cầu mua riêng" };
const deprecated = { evaluationKey: "0".repeat(64), quantityAdjustmentReason: "Old client" };
const draft = (fields = {}) => ({
  creationKey: key(),
  action: "SAVE_DRAFT",
  warehouseId: String(warehouse._id),
  neededOn: `${nextYear}-12-01`,
  triggerReason: "Bổ sung hàng",
  lines: [{ productId: String(product._id), enteredUnit: "PIECE", enteredQty: "20" }],
  ...fields,
});

async function api(path, actor, body, method = "POST") {
  const token = actor && jwt.sign(
    { userId: String(actor._id) },
    process.env.JWT_SECRET || "wmsd_default_super_secret_jwt_key_2026",
  );
  const response = await fetch("http://127.0.0.1:" + server.address().port + "/api" + path, {
    method,
    headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function create(body = draft(), actor = worker) {
  const result = await api(rr, actor, body);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  return m.ReplenishmentRequest.findById(result.body.data.id);
}

// Review must approve exactly the requested quantity; REVISE is the only way to change it.
function decision(document, approvedQtyBase = String(document.items[0].qtyBase)) {
  return {
    ...input(), expectedVersion: document.version,
    decision: "APPROVE", reason: "Đã kiểm tra nhu cầu",
    lines: [{ lineId: String(document.items[0]._id), approvedQtyBase, reason: "Giảm theo nhu cầu đã kiểm" }],
  };
}

function purchaseForm(document, approvalId, enteredQty) {
  return {
    creationKey: key(),
    warehouseId: String(warehouse._id), supplierId: String(supplier._id), currency: "VND",
    expectedOn: `${nextYear}-12-15T00:00:00Z`,
    lines: [{ rrLineId: String(document.items[0]._id), approvalId, enteredQty, priceUnit: "PIECE", unitPurchasePrice: "10" }],
  };
}

function warningConflict(result) {
  assert.equal(result.status, 409, JSON.stringify(result.body));
  assert.equal(result.body.code, "ERR-RR-409-004");
  assert.equal(result.body.details.requiresReview, true);
  assert.deepEqual(result.body.details.invalidLines.map((line) => line.lineNo), [1]);
  assert.deepEqual(result.body.details.latestEvaluations[0].warnings, ["OPEN_REQUEST"]);
}

run("HTTP preview is read-only and a sourced draft needs acknowledgment when an RR is open", async () => {
  await create(draft(), owner);
  const body = draft();
  Object.assign(body.lines[0], { enteredQty: "9000", source: { triggerType: "STOCK_THRESHOLD" }, ...deprecated });
  const preview = {
    warehouseId: body.warehouseId, neededOn: body.neededOn,
    lines: [{ productId: body.lines[0].productId, source: body.lines[0].source }],
  };
  assert.equal((await api(rr + "/evaluate", null, preview)).status, 401);
  const operationCount = await m.OperationRecord.countDocuments({});
  const evaluated = await api(rr + "/evaluate", worker, preview);
  assert.equal(evaluated.status, 200, JSON.stringify(evaluated.body));
  assert.deepEqual(evaluated.body.data[0].warnings, ["OPEN_REQUEST"]);
  assert.equal(evaluated.body.data[0].pendingRequestQtyBase, "20");
  assert.deepEqual(evaluated.body.data[0].relatedRequests, []);
  assert.equal(await m.OperationRecord.countDocuments({}), operationCount);
  assert.equal(await m.ReplenishmentRequest.countDocuments({}), 1);

  warningConflict(await api(rr, worker, body));
  warningConflict(await api(rr, worker, {
    ...body, lines: [{ ...body.lines[0], independentNeedConfirmed: true }],
  }));
  const saved = await create({ ...body, lines: [{ ...body.lines[0], ...accepted, reasonNote: "Lý do đã lưu" }] });
  assert.equal(String(saved.items[0].qtyBase), "9000");
  assert.equal(saved.items[0].details.evaluationKey, undefined);
  assert.equal(saved.items[0].details.quantityAdjustmentReason, undefined);
  assert.equal(saved.items[0].details.canonicalSourceKey, undefined);
  assert.equal(String(saved.items[0].details.pendingRequestCoverageQtySnapshot), "20");

  const { action, creationKey, ...form } = body;
  const edit = { ...form, ...input(), expectedVersion: saved.version,
    lines: [{ ...body.lines[0], id: String(saved.items[0]._id), enteredQty: "2" }] };
  warningConflict(await api(rr + "/" + saved._id, worker, edit, "PUT"));
  Object.assign(edit.lines[0], accepted);
  assert.equal((await api(rr + "/" + saved._id, worker, edit, "PUT")).status, 200);
  assert.equal((await m.ReplenishmentRequest.findById(saved._id)).items[0].details.reasonNote, "Lý do đã lưu");
});

run("updating an existing line keeps the selected source document and item", async () => {
  async function salesSource() {
    const order = await m.SalesOrder.create({
      documentNo: "SO-" + key(), workflowStatus: "OPEN", version: 1, createdBy: worker._id,
      header: { externalReferenceId: key(), customerId: key(), neededOn: new Date(`${nextYear}-12-01`), deliveryAddressSnapshot: "Test address" },
      items: [{ lineNo: 1, lineKind: "STANDARD", productId: product._id,
        enteredUnit: "PIECE", baseUnitSnapshot: "PIECE", baseUnitsPerUnit: "1",
        enteredQty: "1", qtyBase: "1", productNameSnapshot: product.name, unitSellingPrice: "0", lineAmount: "0" }],
      orderAmount: "0", currencyCode: "VND",
    });
    return { triggerType: "SALES_SHORTAGE", documentType: "sales_orders", documentId: String(order._id),
      itemId: String(order.items[0]._id), version: order.version };
  }
  const body = draft();
  const source = await salesSource();
  const saved = await create({ ...body, lines: [{ ...body.lines[0], source }] });
  const edit = {
    ...input(), expectedVersion: saved.version, warehouseId: body.warehouseId,
    neededOn: body.neededOn, triggerReason: body.triggerReason,
    lines: [{ ...body.lines[0], id: String(saved.items[0]._id), source: await salesSource() }],
  };
  const path = rr + "/" + saved._id;
  const switched = await api(path, worker, edit, "PUT");
  assert.equal(switched.status, 400, JSON.stringify(switched.body));
  assert.match(switched.body.message, /Không đổi nguồn/);
  edit.lines[0].source = source;
  assert.equal((await api(path, worker, edit, "PUT")).status, 200);
  const { source: _dropped, ...manualLine } = edit.lines[0];
  const toManual = await api(path, worker, { ...edit, ...input(), expectedVersion: saved.version + 1, lines: [manualLine] }, "PUT");
  assert.equal(toManual.status, 400, JSON.stringify(toManual.body));
  assert.match(toManual.body.message, /Không đổi nguồn/);

  const manual = await create(draft({ lines: [{ ...body.lines[0], ...accepted }] }));
  const linked = await salesSource();
  const attached = await api(rr + "/" + manual._id, worker, {
    ...input(), expectedVersion: manual.version, warehouseId: body.warehouseId,
    neededOn: body.neededOn, triggerReason: body.triggerReason,
    lines: [{ ...body.lines[0], id: String(manual.items[0]._id), source: linked, ...accepted }],
  }, "PUT");
  assert.equal(attached.status, 200, JSON.stringify(attached.body));
  const reloaded = await m.ReplenishmentRequest.findById(manual._id);
  assert.equal(reloaded.items[0].details.triggerType, "SALES_SHORTAGE");
  assert.equal(String(reloaded.items[0].details.source.documentId), linked.documentId);
});

run("submission rejects a source document changed after the requester reviewed it", async () => {
  const order = await m.SalesOrder.create({
    documentNo: "SO-" + key(), workflowStatus: "OPEN", version: 1, createdBy: worker._id,
    header: { externalReferenceId: key(), customerId: key(), neededOn: new Date(`${nextYear}-12-01`), deliveryAddressSnapshot: "Test address" },
    items: [{ lineNo: 1, lineKind: "STANDARD", productId: product._id,
      enteredUnit: "PIECE", baseUnitSnapshot: "PIECE", baseUnitsPerUnit: "1",
      enteredQty: "1", qtyBase: "1", productNameSnapshot: product.name, unitSellingPrice: "0", lineAmount: "0" }],
    orderAmount: "0", currencyCode: "VND",
  });
  const source = { triggerType: "SALES_SHORTAGE", documentType: "sales_orders", documentId: String(order._id),
    itemId: String(order.items[0]._id), version: order.version };
  const body = draft();
  const line = { ...body.lines[0], source, ...accepted };
  const saved = await create({ ...body, lines: [line] });
  await m.SalesOrder.updateOne({ _id: order._id }, { $inc: { version: 1 } });
  const evaluations = [{ lineId: String(saved.items[0]._id), ...accepted }];

  const stale = await api(rr + "/" + saved._id + "/submit", worker, { ...input(), expectedVersion: saved.version, evaluations });
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.match(stale.body.message, /nguồn đã thay đổi/i);
  assert.equal(stale.body.details.invalidLines[0].lineNo, 1);
  assert.equal(stale.body.details.invalidLines[0].reason, 'SOURCE_VERSION_CHANGED');
  assert.equal((await m.ReplenishmentRequest.findById(saved._id)).workflowStatus, "DRAFT");
  const direct = await api(rr, worker, draft({ action: "SUBMIT", lines: [line] }));
  assert.equal(direct.status, 409, JSON.stringify(direct.body));

  // Saving the draft again binds the current version; then submission passes.
  const resaved = await api(rr + "/" + saved._id, worker, { ...input(), expectedVersion: saved.version,
    warehouseId: body.warehouseId, neededOn: body.neededOn, triggerReason: body.triggerReason,
    lines: [{ ...line, id: String(saved.items[0]._id) }] }, "PUT");
  assert.equal(resaved.status, 200, JSON.stringify(resaved.body));
  const fresh = await api(rr + "/" + saved._id + "/submit", worker, { ...input(), expectedVersion: saved.version + 1, evaluations });
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
});

run("submit reevaluates the saved lines and persists confirmation and snapshots", async () => {
  const document = await create();
  await create(draft({ lines: [{ ...draft().lines[0], ...accepted }] }));
  const path = rr + "/" + document._id + "/submit";
  const submit = { ...input(), expectedVersion: document.version };
  warningConflict(await api(path, worker, submit));
  assert.equal((await m.ReplenishmentRequest.findById(document._id)).workflowStatus, "DRAFT");

  const result = await api(path, worker, {
    ...submit, evaluations: [{ lineId: String(document.items[0]._id), ...accepted, ...deprecated }],
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.data.workflowStatus, "SUBMITTED");
  const saved = await m.ReplenishmentRequest.findById(document._id);
  assert.equal(saved.items[0].details.independentNeedReason, accepted.independentNeedReason);
  assert.equal(String(saved.submissions[0].lines[0].evaluation.pendingRequestCoverageQtySnapshot), "20");
  assert.equal(saved.submissions[0].lines[0].evaluation.evaluationKey, undefined);
  assert.equal(saved.submissions[0].lines[0].reasonNote, undefined);
});

run("review skips new warnings and keeps quantity and separation-of-duties checks", async () => {
  const document = await create(draft({ action: "SUBMIT" }));
  const own = await create(draft({ action: "SUBMIT", lines: [{ ...draft().lines[0], ...accepted }] }), owner);
  const reviewPath = (id) => rr + "/" + id + "/review";
  const self = await api(reviewPath(own._id), owner, decision(own));
  assert.equal(self.status, 403, JSON.stringify(self.body));
  assert.match(self.body.message, /khác người lập/);

  const excessive = await api(reviewPath(document._id), owner, decision(document, "21"));
  assert.equal(excessive.status, 400, JSON.stringify(excessive.body));
  assert.match(excessive.body.message, /phải bằng lượng đề nghị/);
  const preview = await api(rr + "/evaluate", owner, {
    warehouseId: String(warehouse._id), neededOn: `${nextYear}-12-01`, requestId: String(document._id),
    lines: [{ productId: String(product._id) }],
  });
  assert.deepEqual(preview.body.data[0].warnings, ["OPEN_REQUEST"]);

  const approved = await api(reviewPath(document._id), owner, decision(document));
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.data.workflowStatus, "APPROVED");
});

run("RR area quantities are normalized and review only accepts a base amount", async () => {
  const document = await create(draft({
    action: "SUBMIT", lines: [{ ...draft().lines[0], enteredUnit: "M2" }],
  }));
  assert.equal(String(document.items[0].enteredQty), "20.16");
  assert.equal(String(document.items[0].qtyBase), "56");
  const reviewPath = rr + "/" + document._id + "/review";
  const approval = decision(document);
  const [line] = approval.lines;
  const missing = await api(reviewPath, owner, { ...approval, lines: [{ lineId: line.lineId }] });
  assert.equal(missing.status, 400, JSON.stringify(missing.body));
  const legacyInput = await api(reviewPath, owner, { ...approval, lines: [{ ...line, approvedEnteredQty: "10" }] });
  assert.equal(legacyInput.status, 400, JSON.stringify(legacyInput.body));
  const reduced = await api(reviewPath, owner, { ...approval, lines: [{ ...line, approvedQtyBase: "28" }] });
  assert.equal(reduced.status, 400, JSON.stringify(reduced.body));
  assert.match(reduced.body.message, /phải bằng lượng đề nghị/);
  const approved = await api(reviewPath, owner, approval);
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
});

run("RR rejects partial cartons at creation, edit and review", async () => {
  const carton = { ...draft().lines[0], enteredUnit: "BOX", enteredQty: "3.5" };
  const invalid = await api(rr, worker, draft({ lines: [carton] }));
  assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
  assert.match(invalid.body.message, /Số thùng phải là số nguyên/);
  const partialPiece = await api(rr, worker, draft({ lines: [{ ...carton, enteredUnit: "PIECE", enteredQty: "55.5" }] }));
  assert.equal(partialPiece.status, 400, JSON.stringify(partialPiece.body));
  assert.match(partialPiece.body.message, /đơn vị gốc/);
  const document = await create(draft({ lines: [{ ...carton, enteredQty: "4" }] }));
  const path = rr + "/" + document._id;
  const { creationKey, action, ...edit } = draft({ lines: [{ ...carton, id: String(document.items[0]._id) }] });
  const edited = await api(path, worker, { ...edit, ...input(), expectedVersion: document.version }, "PUT");
  assert.equal(edited.status, 400, JSON.stringify(edited.body));
  assert.match(edited.body.message, /Số thùng phải là số nguyên/);
  const submitted = await api(path + "/submit", worker, { ...input(), expectedVersion: document.version });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  const saved = await m.ReplenishmentRequest.findById(document._id);
  const invalidApproval = await api(path + "/review", owner, decision(saved, "14"));
  assert.equal(invalidApproval.status, 400, JSON.stringify(invalidApproval.body));
  assert.match(invalidApproval.body.message, /phải bằng lượng đề nghị/);
  const approved = await api(path + "/review", owner, decision(saved));
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
});

run("creation and cancellation replay their original receipts", async () => {
  const body = draft();
  const document = await create(body);
  const replay = await api(rr, worker, body);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.data.id, String(document._id));
  assert.equal(replay.body.data.replayed, true);

  const cancelPath = rr + "/" + document._id + "/cancel";
  const cancellation = { ...input(), expectedVersion: document.version, reason: "Đã xử lý nhu cầu" };
  const cancelled = await api(cancelPath, worker, cancellation);
  assert.equal(cancelled.body.data.workflowStatus, "CANCELLED");
  const repeated = await api(cancelPath, worker, cancellation);
  assert.equal(repeated.body.data.operationId, cancelled.body.data.operationId);
  assert.equal(repeated.body.data.replayed, true);
});

run("PO draft, edit and issue honor approved quantities with new RR warnings present", async () => {
  const document = await create(draft({ action: "SUBMIT", lines: [{ ...draft().lines[0], enteredQty: "10" }] }));
  const approval = await api(rr + "/" + document._id + "/review", owner, decision(document));
  assert.equal(approval.status, 200, JSON.stringify(approval.body));
  await create(draft({ lines: [{ ...draft().lines[0], ...accepted }] }));
  const form = purchaseForm(document, approval.body.data.decisionId, "11");
  const excessive = await api(po, accountant, form);
  assert.equal(excessive.status, 400, JSON.stringify(excessive.body));
  form.lines[0].enteredQty = "8";
  const created = await api(po, accountant, form);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const { creationKey, ...draftForm } = form;
  const savedOrder = await m.PurchaseOrder.findById(created.body.data.id);
  const poPath = po + "/" + created.body.data.id;
  const updated = await api(poPath, accountant, {
    ...draftForm, ...input(), expectedVersion: created.body.data.version,
    lines: [{ ...form.lines[0], id: String(savedOrder.items[0]._id), uomCode: "M2", enteredQty: "3.5" }],
    evaluations: [{ lineId: String(document.items[0]._id), evaluationKey: "ignored" }],
  }, "PUT");
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  const editedOrder = await m.PurchaseOrder.findById(savedOrder._id);
  assert.equal(String(editedOrder.items[0]._id), String(savedOrder.items[0]._id));
  assert.equal(String(editedOrder.items[0].qtyBase), "10");
  assert.equal(String(editedOrder.items[0].enteredQty), "3.6");
  assert.equal(String(editedOrder.items[0].lineAmount), "100");
  const issued = await api(poPath + "/confirm", accountant, {
    ...input(), expectedVersion: updated.body.data.version,
  });
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  assert.equal(issued.body.data.workflowStatus, "OPEN");
});

run("PO overage is allowed only for whole cartons; area and base units stay within the approval", async () => {
  const document = await create(draft({ action: "SUBMIT", lines: [{ ...draft().lines[0], enteredQty: "30" }] }));
  const approval = await api(rr + "/" + document._id + "/review", owner, decision(document, "30"));
  assert.equal(approval.status, 200, JSON.stringify(approval.body));
  const order = (uomCode, enteredQty) => {
    const form = purchaseForm(document, approval.body.data.decisionId, enteredQty);
    form.lines[0].uomCode = uomCode;
    return api(po, accountant, form);
  };
  const partial = await order("BOX", "7.5");
  assert.equal(partial.status, 400, JSON.stringify(partial.body));
  assert.match(partial.body.message, /Số thùng phải là số nguyên/);
  assert.equal((await order("BOX", "9")).status, 400);
  assert.equal((await order("M2", "11")).status, 400); // 31 pieces > 30
  assert.equal((await order("PIECE", "31")).status, 400);
  const created = await order("BOX", "8"); // 32 pieces: the smallest whole-carton count covering 30
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const [line] = (await m.PurchaseOrder.findById(created.body.data.id)).items;
  assert.equal(String(line.qtyBase), "32");
  assert.equal(String(line.enteredQty), "8");
  assert.equal(String(line.lineAmount), "320");
});

run("PO kept in the RR carton unit reuses the RR lot factor", async () => {
  const batch = await m.ProductBatch.create({
    productId: product._id, manufacturerLot: "LOT-5", identificationStatus: "VERIFIED",
    piecesPerCarton: 5, cartonLengthMm: "620", cartonWidthMm: "620", cartonHeightMm: "50",
  });
  const carton = await m.Uom.findOne({ code: "BOX" });
  await m.Conversion.create({
    productId: product._id, productBatchId: batch._id, uomId: carton._id, basePerUnit: "5",
    validFrom: new Date(0), version: 1, verificationReference: "Lot carton", createdBy: owner._id,
  });
  const document = await create(draft({
    action: "SUBMIT",
    lines: [{ ...draft().lines[0], enteredUnit: "BOX", enteredQty: "3", lotId: String(batch._id) }],
  }));
  assert.equal(String(document.items[0].qtyBase), "15");
  const approval = await api(rr + "/" + document._id + "/review", owner, decision(document, "15"));
  assert.equal(approval.status, 200, JSON.stringify(approval.body));
  const form = purchaseForm(document, approval.body.data.decisionId, "3");
  form.lines[0].uomCode = "BOX";
  const created = await api(po, accountant, form);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const [line] = (await m.PurchaseOrder.findById(created.body.data.id)).items;
  assert.equal(String(line.qtyBase), "15");
  assert.equal(String(line.baseUnitsPerUnit), "5");
});

run("a concurrent PO creation and approved RR cancellation cannot both commit", async () => {
  const document = await create(draft({ action: "SUBMIT" }));
  const path = rr + "/" + document._id;
  const approval = await api(path + "/review", owner, decision(document));
  assert.equal(approval.status, 200, JSON.stringify(approval.body));
  const [created, cancelled] = await Promise.all([
    api(po, accountant, purchaseForm(document, approval.body.data.decisionId, "10")),
    api(path + "/cancel", owner, {
      ...input(), expectedVersion: approval.body.data.version, reason: "Không còn cần mua",
    }),
  ]);
  assert.equal(Number(created.status === 200) + Number(cancelled.status === 200), 1);
  const saved = await m.ReplenishmentRequest.findById(document._id);
  assert.equal(await m.PurchaseOrder.countDocuments({ replenishmentRequestId: document._id }), created.status === 200 ? 1 : 0);
  assert.equal(saved.workflowStatus, cancelled.status === 200 ? "CANCELLED" : "APPROVED");
});

run("list, detail and submission reads enrich the RR with linked users, products, sources and POs", async () => {
  const order = await m.SalesOrder.create({
    documentNo: "SO-" + key(), workflowStatus: "OPEN", version: 2, createdBy: worker._id,
    header: { externalReferenceId: key(), customerId: key(), neededOn: new Date(`${nextYear}-12-01`), deliveryAddressSnapshot: "Test address" },
    items: [{ lineNo: 1, lineKind: "STANDARD", productId: product._id,
      enteredUnit: "PIECE", baseUnitSnapshot: "PIECE", baseUnitsPerUnit: "1",
      enteredQty: "1", qtyBase: "1", productNameSnapshot: product.name, unitSellingPrice: "0", lineAmount: "0" }],
    orderAmount: "0", currencyCode: "VND",
  });
  const source = { triggerType: "SALES_SHORTAGE", documentType: "sales_orders", documentId: String(order._id),
    itemId: String(order.items[0]._id), version: order.version };
  const body = draft({ action: "SUBMIT" });
  const document = await create({ ...body, lines: [{ ...body.lines[0], source }] });
  const approval = await api(rr + "/" + document._id + "/review", owner, decision(document));
  assert.equal(approval.status, 200, JSON.stringify(approval.body));
  const purchase = await api(po, accountant, purchaseForm(document, approval.body.data.decisionId, "10"));
  assert.equal(purchase.status, 200, JSON.stringify(purchase.body));
  const pending = await create(draft({ lines: [{ ...draft().lines[0], ...accepted }] }));

  const list = async (actor, query = "") => {
    const result = await api(rr + query, actor, undefined, "GET");
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.data;
  };
  const ids = (data) => data.items.map((row) => row.id).sort();
  const all = await list(owner, "?warehouseId=" + warehouse._id + "&createdBy=" + worker._id +
    "&createdFrom=2020-01-01&createdTo=2099-12-31");
  assert.deepEqual(ids(all), [String(document._id), String(pending._id)].sort());
  const row = all.items.find((item) => item.id === String(document._id));
  assert.deepEqual(row.warehouse, { id: String(warehouse._id), code: "TEST", name: "Test warehouse" });
  assert.deepEqual(row.createdByUser, { id: String(worker._id), fullName: worker.fullName });
  assert.equal(row.items[0].productSkuSnapshot, "TEST");
  assert.equal(row.items[0].productIsActive, true);
  assert.equal(row.items[0].productImageUrl, null);

  assert.deepEqual(ids(await list(owner, "?hasPurchaseOrder=true")), [String(document._id)]);
  assert.deepEqual(ids(await list(owner, "?poCreated=false")), [String(pending._id)]);
  assert.deepEqual(ids(await list(owner, "?approvalDecision=APPROVE")), [String(document._id)]);
  assert.deepEqual(ids(await list(owner, "?approvalDecision=NONE")), [String(pending._id)]);
  assert.deepEqual(ids(await list(owner, "?status=DRAFT&search=" + encodeURIComponent(pending.documentNo))), [String(pending._id)]);
  assert.equal((await list(owner, "?search=no-such-document")).total, 0);

  const detail = await api(rr + "/" + document._id, owner, undefined, "GET");
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  const data = detail.body.data;
  assert.equal(data.warehouse.code, "TEST");
  assert.equal(data.createdByUser.fullName, worker.fullName);
  assert.equal(data.submittedByUser.id, String(worker._id));
  assert.equal(data.items[0].productSkuSnapshot, "TEST");
  assert.equal(data.items[0].details.source.documentNo, order.documentNo);
  assert.equal(data.items[0].details.source.workflowStatus, "OPEN");
  assert.equal(data.items[0].details.source.version, 2);
  assert.equal(data.approvals.length, 1);
  assert.equal(data.approvals[0].decidedByUser.fullName, owner.fullName);
  assert.equal(data.approvals[0].lines[0].lineId, String(document.items[0]._id));
  assert.equal(data.approvals[0].lines[0].approvedQtyBase, "20");
  assert.deepEqual(data.purchaseOrders.map((row) => row.id), [purchase.body.data.id]);

  const plain = await api(rr + "/" + pending._id, worker, undefined, "GET");
  assert.equal(plain.status, 200, JSON.stringify(plain.body));
  assert.equal(plain.body.data.submittedByUser, undefined);
  assert.deepEqual(plain.body.data.approvals, []);

  const submissions = await api(rr + "/" + document._id + "/submissions?page=1&limit=5", owner, undefined, "GET");
  assert.equal(submissions.status, 200, JSON.stringify(submissions.body));
  assert.equal(submissions.body.data.total, 1);
  const version = submissions.body.data.items[0].documentVersion;
  const one = await api(rr + "/" + document._id + "/submissions/" + version, owner, undefined, "GET");
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.equal(one.body.data.documentVersion, version);
  const missing = await api(rr + "/" + document._id + "/submissions/999", owner, undefined, "GET");
  assert.equal(missing.status, 404, JSON.stringify(missing.body));
});

run("draft PO detail falls back to the approval history and source item when links are missing", async () => {
  const document = await create(draft({ action: "SUBMIT" }));
  const approval = await api(rr + "/" + document._id + "/review", owner, decision(document));
  assert.equal(approval.status, 200, JSON.stringify(approval.body));
  const created = await api(po, accountant, purchaseForm(document, approval.body.data.decisionId, "10"));
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const poId = created.body.data.id;
  const read = async () => {
    const result = await api(po + "/" + poId, accountant, undefined, "GET");
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.data.draftEdit;
  };
  const first = await read();
  assert.equal(first.lines[0].approvalId, approval.body.data.decisionId);
  // The edit form is prefilled with the saved price; Warehouse Staff never receive it.
  assert.equal(first.lines[0].unitPurchasePrice, "10");
  const hidden = await api(po + "/" + poId, worker, undefined, "GET");
  assert.equal(hidden.status, 200, JSON.stringify(hidden.body));
  assert.equal("unitPurchasePrice" in hidden.body.data.draftEdit.lines[0], false);

  // Older records may lack the cached decision and the direct RR item link.
  await m.ReplenishmentRequest.collection.updateOne({ _id: document._id }, { $unset: { "header.latestDecisionId": "" } });
  await m.PurchaseOrder.collection.updateOne({ _id: poId }, {
    $unset: { "items.0.requestItemId": "" },
    $set: { "items.0.sources": [{ _id: new mongoose.Types.ObjectId(), subjectCollection: "replenishment_requests",
      documentId: document._id, itemId: document.items[0]._id }] },
  });
  const fallback = await read();
  assert.equal(fallback.lines[0].approvalId, approval.body.data.decisionId);
  assert.equal(fallback.lines[0].rrLineId, String(document.items[0]._id));

  await m.ApprovalHistory.collection.deleteMany({ subjectId: document._id });
  await m.PurchaseOrder.collection.updateOne({ _id: poId }, { $unset: { "items.0.sources": "" } });
  const bare = await read();
  assert.equal(bare.lines[0].approvalId, null);
  assert.equal(bare.lines[0].rrLineId, bare.lines[0].id);
});
