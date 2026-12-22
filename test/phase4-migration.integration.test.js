// Phase 4 — script dọn phiếu cũ 1.1b (PLAN_doi_luong_mua_nhap_hang_2026-12-07.md, bản 15, D17/D20/D26/D27).
// Black-box: legacy rows are built in a throwaway database, then the script is run as a CLI
// (`MONGODB_URI=<test db> node test/helpers/purchase-flow-2026-12-07.js --dry-run|--apply|--check`).
// Run: RUN_NATIVE_API_TESTS=1 node --test test/phase4-migration.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { sourceLink } from '../src/shared/utils/document-copy.js';
import {
  enabled, key, openDatabase, closeDatabase, createFixture, createPurchaseOrder, startApi,
  createDraft, receive, line, stockAt, okStatus,
} from './helpers/phase4-fixture.js';

const SCRIPT = 'test/helpers/purchase-flow-2026-12-07.js';
const REASON = 'Đổi quy trình 07/12/2026';
const backendRoot = fileURLToPath(new URL('../', import.meta.url));

function runScript(uri, args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], {
      cwd: backendRoot, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, MONGODB_URI: uri },
    }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr }));
  });
}

// Raw writes stand in for documents saved by the retired workflow.
const raw = (Model, id, update) => Model.collection.updateOne({ _id: id }, update);
async function confirmLegacy(inspection, details = {}) {
  const set = { workflowStatus: 'CONFIRMED', 'header.confirmedAt': new Date() };
  for (const [field, value] of Object.entries(details)) set[`items.$[].details.${field}`] = value;
  await raw(m.GoodsInspection, inspection._id, { $set: set });
  await raw(m.GoodsArrival, inspection.header.arrivalId, { $set: { workflowStatus: 'RECORDED', 'header.recordedAt': new Date() } });
  return m.GoodsInspection.findById(inspection._id).orFail();
}
const itemFields = (item) => {
  const { productId, lotId, enteredUnit, baseUnitSnapshot, baseUnitsPerUnit, packagingSnapshot, enteredQty, qtyBase, productNameSnapshot } = item.toObject();
  return { productId, lotId, enteredUnit, baseUnitSnapshot, baseUnitsPerUnit, packagingSnapshot, enteredQty, qtyBase, productNameSnapshot };
};

describe('Phase 4 — script dọn phiếu cũ (1.1b)', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB rs0)' }, () => {
  let db;
  let api;
  let stopApi;
  const c = {}; // cases
  const versions = new Map();

  const remember = async (Model, id) => { versions.set(`${Model.modelName}:${id}`, { Model, id, version: (await Model.findById(id).orFail()).version }); };
  const versionBefore = (Model, id) => versions.get(`${Model.modelName}:${id}`).version;
  const current = (Model, id) => Model.findById(id).orFail();

  before(async () => {
    db = await openDatabase();
    ({ api, close: stopApi } = await startApi());
    const fx = await createFixture();
    c.fx = fx;
    const rr = (actor, workflowStatus) => m.ReplenishmentRequest.create({
      documentNo: `RR-LEGACY-${key()}`, workflowStatus, version: 1, createdBy: actor._id, occurredAt: new Date(),
      header: { warehouseId: fx.warehouse._id, neededOn: new Date(), triggerReason: 'Legacy', creationKey: key() }, items: [],
    });
    // Bước 1: RR của Thủ kho (nháp, chờ duyệt) bị hủy; RR của Sales giữ nguyên.
    c.rrWorkerDraft = await rr(fx.worker, 'DRAFT');
    c.rrWorkerSubmitted = await rr(fx.worker, 'SUBMITTED');
    c.rrSales = await rr(fx.sales, 'DRAFT');

    // Bước 4: nháp có dòng hỏng / giữ hộ.
    c.poA = await createPurchaseOrder(fx);
    c.insA = await createDraft(api, fx, c.poA);
    await raw(m.GoodsInspection, c.insA._id, { $set: { 'items.$[].details.qualityCode': 'DAMAGED', 'items.$[].details.ownershipDecision': 'CUSTODY' } });

    // Bước 5: nháp hợp lệ nhưng PO đã đóng.
    c.poB = await createPurchaseOrder(fx);
    c.insB = await createDraft(api, fx, c.poB);
    await raw(m.PurchaseOrder, c.poB._id, { $set: { workflowStatus: 'CLOSED' } });

    // Bước 6: nháp hợp lệ, bao bì và vị trí theo quy trình cũ → chuẩn hóa.
    c.poC = await createPurchaseOrder(fx);
    c.insC = await createDraft(api, fx, c.poC, {
      lines: [line(c.poC, fx, { enteredUnit: 'Hộp', enteredQty: '1' }), line(c.poC, fx, { enteredUnit: 'Viên', enteredQty: '5' })],
    });
    await raw(m.GoodsInspection, c.insC._id, { $set: {
      'items.$[].details.packagingCondition': 'UNKNOWN', 'items.$[].details.receivingLocationId': fx.locations[0]._id,
    } });
    await raw(m.GoodsArrival, c.insC.header.arrivalId, { $set: { 'items.$[].packagingCondition': 'UNKNOWN' } });

    // Bước 2 + 7: "Chờ ghi tồn" — INS đã chốt, GR nháp sinh từ Chốt kiểm.
    c.poD = await createPurchaseOrder(fx);
    c.insD = await confirmLegacy(await createDraft(api, fx, c.poD), { qualityCode: 'GOOD', ownershipDecision: 'ACCEPT' });
    c.grD = await m.PurchaseReceipt.create({
      documentNo: `GR-LEGACY-${key()}`, workflowStatus: 'DRAFT', version: 1, createdBy: fx.worker._id, occurredAt: new Date(),
      header: { warehouseId: fx.warehouse._id, purchaseOrderId: c.poD._id, arrivalId: c.insD.header.arrivalId, supplierId: fx.supplier._id },
      items: c.insD.items.map((item, i) => ({
        ...itemFields(item), lineNo: i + 1, lineKind: 'STANDARD', purchaseOrderItemId: c.poD.items[0]._id,
        inspectionId: c.insD._id, inspectionResultId: item._id, destinationLocationId: fx.locations[0]._id,
        sources: [sourceLink(c.insD, item, item.qtyBase)],
      })),
      sources: [sourceLink(c.poD), sourceLink(c.insD)],
    });

    // Bước 2 (không đụng): GR nháp của module tạm giữ.
    c.poE = await createPurchaseOrder(fx);
    c.grE = await m.PurchaseReceipt.create({
      documentNo: `GR-CUSTODY-${key()}`, workflowStatus: 'DRAFT', version: 1, createdBy: fx.owner._id, occurredAt: new Date(),
      custodyDecisionId: new mongoose.Types.ObjectId(),
      header: { warehouseId: fx.warehouse._id, purchaseOrderId: c.poE._id, supplierId: fx.supplier._id },
      items: [{
        lineNo: 1, lineKind: 'STANDARD', productId: fx.product._id, lotId: fx.lot._id, enteredUnit: 'Viên', baseUnitSnapshot: 'Viên',
        baseUnitsPerUnit: '1', enteredQty: '5', qtyBase: '5', productNameSnapshot: fx.product.name, purchaseOrderItemId: c.poE.items[0]._id,
      }],
    });

    // Bước 7: INS đã chốt, toàn dòng từ chối, không có chứng từ con.
    c.poF = await createPurchaseOrder(fx);
    c.insF = await confirmLegacy(await createDraft(api, fx, c.poF), { qualityCode: 'DAMAGED', ownershipDecision: 'REJECT' });

    // Bước 3 + 7: INS đã chốt giữ hộ, CRCV còn nháp.
    c.poG = await createPurchaseOrder(fx);
    c.insG = await confirmLegacy(await createDraft(api, fx, c.poG), { qualityCode: 'DAMAGED', ownershipDecision: 'CUSTODY' });
    const custody = (ins, workflowStatus) => m.CustodyReceipt.create({
      documentNo: `CRCV-LEGACY-${key()}`, workflowStatus, version: 1, createdBy: fx.worker._id, occurredAt: new Date(),
      header: { warehouseId: fx.warehouse._id, ownerType: 'SUPPLIER', ownerId: fx.supplier._id },
      items: ins.items.map((item, i) => ({ ...itemFields(item), lineNo: i + 1, lineKind: 'STANDARD', sources: [sourceLink(ins, item, item.qtyBase)] })),
      sources: [sourceLink(ins)],
    });
    c.crcvG = await custody(c.insG, 'DRAFT');

    // Bước 8 (không đụng): INS đã ghi tồn bằng GR POSTED.
    c.poH = await createPurchaseOrder(fx);
    c.insH = await createDraft(api, fx, c.poH);
    const received = await receive(api, c.insH, fx.worker);
    assert.ok(okStatus(received), JSON.stringify(received.body));
    c.grH = received.body.data.resultRefs.find((ref) => ref.documentType === 'goods_receipts').documentId;

    // Bước 8 (không đụng): INS cũ có CRCV đã ghi.
    c.poI = await createPurchaseOrder(fx);
    c.insI = await confirmLegacy(await createDraft(api, fx, c.poI), { qualityCode: 'DAMAGED', ownershipDecision: 'CUSTODY' });
    c.crcvI = await custody(c.insI, 'POSTED');

    for (const ref of [c.rrWorkerDraft, c.rrWorkerSubmitted, c.rrSales]) await remember(m.ReplenishmentRequest, ref._id);
    for (const ins of [c.insA, c.insB, c.insC, c.insD, c.insF, c.insG, c.insH, c.insI]) {
      await remember(m.GoodsInspection, ins._id);
      await remember(m.GoodsArrival, ins.header.arrivalId);
    }
    for (const po of [c.poA, c.poB, c.poC, c.poD, c.poE, c.poF, c.poG, c.poH, c.poI]) await remember(m.PurchaseOrder, po._id);
    for (const id of [c.grD._id, c.grE._id, c.grH]) await remember(m.PurchaseReceipt, id);
    for (const doc of [c.crcvG, c.crcvI]) await remember(m.CustodyReceipt, doc._id);
    c.stockTransactions = await m.StockTransaction.countDocuments();
  });

  after(async () => {
    try { await stopApi?.(); } finally { await closeDatabase(); }
  });

  const snapshotUnchanged = async () => {
    for (const [name, { Model, id, version }] of versions) {
      assert.equal((await Model.findById(id).orFail()).version, version, `${name} không được đổi`);
    }
  };

  test('--check trước khi dọn → thoát mã 1, không ghi', async () => {
    const res = await runScript(db.uri, ['--check']);
    assert.equal(res.code, 1, res.stdout + res.stderr);
    assert.equal(res.stderr, '', res.stderr);
    await snapshotUnchanged();
  });

  test('--dry-run → thoát 0, không ghi gì', async () => {
    const res = await runScript(db.uri, ['--dry-run']);
    assert.equal(res.code, 0, res.stdout + res.stderr);
    await snapshotUnchanged();
  });

  test('--apply → xử lý đúng 8 bước', async () => {
    const res = await runScript(db.uri, ['--apply', '--actor-id', String(c.fx.owner._id)]);
    assert.equal(res.code, 0, res.stdout + res.stderr);

    const cancelled = async (Model, id, label) => {
      const doc = await current(Model, id);
      assert.equal(doc.workflowStatus, 'CANCELLED', `${label}: phải CANCELLED`);
      assert.equal(doc.cancelReason, REASON, `${label}: lý do hủy`);
      assert.equal(doc.version, versionBefore(Model, id) + 1, `${label}: version +1`);
    };
    const untouched = async (Model, id, label) => {
      assert.equal((await current(Model, id)).version, versionBefore(Model, id), `${label}: không được đổi`);
    };

    // Bước 1
    await cancelled(m.ReplenishmentRequest, c.rrWorkerDraft._id, 'RR nháp Thủ kho');
    await cancelled(m.ReplenishmentRequest, c.rrWorkerSubmitted._id, 'RR chờ duyệt Thủ kho');
    await untouched(m.ReplenishmentRequest, c.rrSales._id, 'RR Sales');
    // Bước 2
    await cancelled(m.PurchaseReceipt, c.grD._id, 'GR nháp từ Chốt kiểm');
    await untouched(m.PurchaseReceipt, c.grE._id, 'GR nháp tạm giữ');
    // Bước 3
    await cancelled(m.CustodyReceipt, c.crcvG._id, 'CRCV nháp');
    // Bước 4, 5, 7
    for (const [ins, label] of [[c.insA, 'nháp hỏng'], [c.insB, 'nháp PO đóng'], [c.insD, 'chờ ghi tồn'], [c.insF, 'toàn từ chối'], [c.insG, 'giữ hộ chưa ghi']]) {
      await cancelled(m.GoodsInspection, ins._id, `INS ${label}`);
      await cancelled(m.GoodsArrival, ins.header.arrivalId, `ARR ${label}`);
    }
    // Bước 6
    const insC = await current(m.GoodsInspection, c.insC._id);
    assert.equal(insC.workflowStatus, 'DRAFT');
    assert.equal(insC.version, versionBefore(m.GoodsInspection, c.insC._id) + 1);
    assert.deepEqual(insC.items.map((item) => item.details.packagingCondition), ['SEALED', 'LOOSE']);
    assert.ok(insC.items.every((item) => item.details.receivingLocationId == null), 'xóa receivingLocationId');
    const arrC = await current(m.GoodsArrival, c.insC.header.arrivalId);
    assert.deepEqual(arrC.items.map((item) => item.packagingCondition), ['SEALED', 'LOOSE']);
    // Bước 8
    for (const ins of [c.insH, c.insI]) {
      await untouched(m.GoodsInspection, ins._id, 'INS đã ảnh hưởng tồn');
      await untouched(m.GoodsArrival, ins.header.arrivalId, 'ARR đã ảnh hưởng tồn');
    }
    await untouched(m.PurchaseReceipt, c.grH, 'GR POSTED');
    await untouched(m.CustodyReceipt, c.crcvI._id, 'CRCV POSTED');
    // PO có chứng từ con bị đổi tăng version đúng một lần; PO khác giữ nguyên.
    for (const po of [c.poA, c.poB, c.poC, c.poD, c.poF, c.poG]) {
      assert.equal((await current(m.PurchaseOrder, po._id)).version, versionBefore(m.PurchaseOrder, po._id) + 1, `PO ${po.documentNo} +1`);
    }
    for (const po of [c.poE, c.poH, c.poI]) await untouched(m.PurchaseOrder, po._id, `PO ${po.documentNo}`);
    // Không có hiệu ứng tồn.
    assert.equal(await m.StockTransaction.countDocuments(), c.stockTransactions);
  });

  test('chạy lại --apply không đổi gì; --check sau khi dọn → thoát 0', async () => {
    versions.clear();
    for (const Model of [m.ReplenishmentRequest, m.GoodsInspection, m.GoodsArrival, m.PurchaseOrder, m.PurchaseReceipt, m.CustodyReceipt]) {
      for (const doc of await Model.find({}, '_id version')) versions.set(`${Model.modelName}:${doc._id}`, { Model, id: doc._id, version: doc.version });
    }
    const again = await runScript(db.uri, ['--apply', '--actor-id', String(c.fx.owner._id)]);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    await snapshotUnchanged();
    const check = await runScript(db.uri, ['--check']);
    assert.equal(check.code, 0, check.stdout + check.stderr);
  });

  test('nháp đã chuẩn hóa (bước 6) Nhập kho được theo luồng mới: Hộp → SEALED, Viên → LOOSE', async () => {
    const insC = await current(m.GoodsInspection, c.insC._id);
    const res = await receive(api, insC, c.fx.worker);
    assert.ok(okStatus(res), JSON.stringify(res.body));
    const states = (await stockAt(c.fx.locations[0], c.fx.lot)).portions
      .map((p) => `${p.packagingState}:${Number(p.quantityBase)}`).sort();
    // Vị trí đầu cũng chứa 20 viên SEALED của phiếu H (bước 8).
    assert.ok(states.includes('LOOSE:5'), states.join(','));
    assert.ok(states.filter((s) => s.startsWith('SEALED')).length >= 1, states.join(','));
  });
});
