import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { PNG } from 'pngjs';

const database = process.argv[2] ?? 'wmsd_test_minhtd_v2';
const port = Number(process.env.MONGODB_TEST_PORT ?? 27017);
const replicaSet = process.env.MONGODB_TEST_REPLICA_SET ?? 'rs0';
const password = 'MinhTDTest123!';
const reason = 'Dữ liệu kiểm thử MinhTD';
const id = (doc) => String(doc._id);
const key = () => String(new mongoose.Types.ObjectId());
const pathId = (doc) => encodeURIComponent(id(doc));
const command = (doc, fields = {}) => ({ expectedVersion: doc.version, operationKey: key(), ...fields });

if (process.argv.length > 3 || !/^wmsd_test_minhtd_[a-z0-9_]{1,32}$/.test(database)) {
  throw new Error('Tên database phải có dạng wmsd_test_minhtd_<tên_lượt_chạy>');
}
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('MONGODB_TEST_PORT không hợp lệ');
const uri = `mongodb://127.0.0.1:${port}/${database}?replicaSet=${encodeURIComponent(replicaSet)}&directConnection=true`;
const outputDir = fileURLToPath(new URL(`../.local/minhtd-test/${database}/`, import.meta.url));
const evidenceDir = join(outputDir, 'evidence');
process.env.EVIDENCE_STORAGE_PROVIDER = 'local';
process.env.EVIDENCE_LOCAL_DIR = evidenceDir;
const m = await import('../src/models/runtime.js');
const { createApp } = await import('../src/app.js');

async function createCatalogue() {
  const warehouses = {};
  for (const [suffix, label] of [['A', 'Kho A'], ['B', 'Kho B'], ['NO-STAGE', 'Kho thiếu tập kết'], ['LOCK', 'Kho khóa tập kết']]) {
    warehouses[suffix] = await m.Warehouse.create({
      code: `MTD-${suffix}`, name: label, lengthMm: '30000', widthMm: '30000', clearHeightMm: '4000',
    });
  }
  const location = (warehouse, code, locationType) => m.WarehouseLocation.create({
    warehouseId: warehouse._id, code, locationType, usableLengthMm: '10000', usableWidthMm: '10000',
  });
  const stagingA = await location(warehouses.A, 'STAGING-A', 'STAGING');
  const storageA = await location(warehouses.A, 'STORAGE-A', 'STORAGE');
  const lockedA = await location(warehouses.A, 'STORAGE-LOCK-A', 'STORAGE');
  await location(warehouses.B, 'STAGING-B', 'STAGING');
  const storageB = await location(warehouses.B, 'STORAGE-B', 'STORAGE');
  await location(warehouses['NO-STAGE'], 'RECEIVING-N', 'RECEIVING');
  const stagingLock = await location(warehouses.LOCK, 'STAGING-LOCK', 'STAGING');

  const roles = {};
  for (const code of ['OWNER', 'ACCOUNTANT', 'SALES', 'WAREHOUSE']) {
    roles[code] = await m.Role.create({ code, name: code, isSystemRole: true });
  }
  const passwordHash = await bcrypt.hash(password, 10);
  const accounts = {};
  for (const [actor, role, username, scope] of [
    ['owner', 'OWNER', 'qa_chu', ['A', 'B', 'NO-STAGE', 'LOCK']],
    ['accountant', 'ACCOUNTANT', 'qa_ketoan_a', ['A']],
    ['accountantB', 'ACCOUNTANT', 'qa_ketoan_b', ['B']],
    ['sales', 'SALES', 'qa_sales_a', ['A']],
    ['salesB', 'SALES', 'qa_sales_b', ['B']],
    ['warehouse', 'WAREHOUSE', 'qa_kho_a', ['A']],
    ['warehouseB', 'WAREHOUSE', 'qa_kho_b', ['B']],
    ['edge', 'WAREHOUSE', 'qa_kho_edge', ['NO-STAGE', 'LOCK']],
  ]) {
    accounts[actor] = await m.User.create({
      username, fullName: `QA ${username}`, roleId: roles[role]._id, passwordHash,
      warehouseIds: scope.map((name) => warehouses[name]._id),
    });
  }
  const [piece, box] = await m.Uom.create([
    { code: 'PIECE', name: 'Viên' }, { code: 'BOX', name: 'Hộp', isCarton: true },
  ]);
  const category = await m.Category.create({ code: 'MTD-GACH', name: 'Gạch kiểm thử MinhTD' });
  const supplier = await m.Supplier.create({ code: 'MTD-NCC', name: 'NCC MinhTD kiểm thử', status: 'ACTIVE' });
  const suspended = await m.Supplier.create({ code: 'MTD-NCC-TAMNGUNG', name: 'NCC MinhTD tạm ngừng', status: 'SUSPENDED' });
  const fixtures = {};
  for (const suffix of ['P', 'RR-DRAFT', 'RR-SUBMIT', 'RR', 'PARTIAL', 'CLOSE', 'DRAFT', 'CARTON-10', 'CARTON-11', 'RACE', 'RETRY',
    'REV', 'MOVED', 'FULL', 'NO-STAGE', 'LOCK', 'OTHER', 'OTHER-LOCK', 'OTHER-B', 'HISTORY', 'SR']) {
    const product = await m.Product.create({
      sku: `MTD-${suffix}`, name: `Gạch MinhTD ${suffix}`, manufacturerCode: 'MTD-DEMO', categoryId: category._id,
      color: 'Trắng', baseUnit: piece.code, wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10',
    });
    const [l4, l6] = await m.ProductBatch.create([4, 6].map((factor) => ({
      productId: product._id, manufacturerLot: `${product.sku}-L${factor}`, identificationStatus: 'VERIFIED',
      piecesPerCarton: factor, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
    })));
    for (const [lot, factor] of [[null, 4], [l4, 4], [l6, 6]]) {
      await m.Conversion.create({
        productId: product._id, ...(lot && { productBatchId: lot._id }), uomId: box._id, basePerUnit: String(factor),
        validFrom: new Date(0), version: 1, verificationReference: reason, createdBy: accounts.owner._id,
      });
    }
    fixtures[suffix] = { product, l4, l6 };
  }
  return { warehouses, stagingA, storageA, lockedA, storageB, stagingLock, accounts, supplier, suspended, fixtures };
}

async function startHttp() {
  const server = createApp({ logRequests: false }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const tokens = {};
  async function request(actor, method, path, body, expectedStatus) {
    const multipart = body instanceof FormData;
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(actor && { authorization: 'Bearer ' + tokens[actor] }),
        ...(!multipart && body && { 'content-type': 'application/json' }),
      },
      body: multipart ? body : body && JSON.stringify(body),
    });
    const payload = await response.json();
    const ok = expectedStatus === undefined ? response.ok : response.status === expectedStatus;
    assert.ok(ok, `${actor ?? 'login'} ${method} ${path} → ${response.status} ${payload.message ?? ''}`);
    return payload.data;
  }
  return {
    request,
    async login(actor, username) {
      const session = await request(null, 'POST', '/auth/login', { username, password });
      assert.ok(session.accessToken, username);
      tokens[actor] = session.accessToken;
    },
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function createScenarios(request, catalogue, bytes) {
  const { accounts, warehouses: w, fixtures: f, supplier, stagingA, stagingLock, lockedA, storageA, storageB } = catalogue;
  const documents = {};
  const remember = (label, ...docs) => { documents[label] = docs.map((doc) => doc.documentNo ?? doc.referenceNo); };
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const post = (actor, path, body, status) => request(actor, 'POST', path, body, status);
  const evidenceForm = () => {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'image/png' }), 'minhtd-bien-ban.png');
    return form;
  };
  const purchase = async (fixture, { qty = '10', unit = 'PIECE', warehouse = w.A, actor = 'accountant', rr, open = true } = {}) => {
    const line = rr ? { rrLineId: id(rr.items[0]), approvalId: String(rr.header.latestDecisionId) } : { productId: id(fixture.product) };
    const saved = await post(actor, '/purchase-orders', {
      creationKey: key(), warehouseId: id(warehouse), supplierId: id(supplier), expectedOn: date, currency: 'VND',
      lines: [{ ...line, enteredQty: qty, uomCode: unit, priceUnit: 'PIECE', unitPurchasePrice: '10000' }],
    });
    const po = await m.PurchaseOrder.findById(saved.id).orFail();
    if (!open) return po;
    await post(actor, `/purchase-orders/${pathId(po)}/confirm`, command(po));
    return m.PurchaseOrder.findById(po._id).orFail();
  };
  const draft = async (po, fixture, qty, { unit = 'PIECE', actor = 'warehouse', deliveryReference } = {}) => {
    const current = await m.PurchaseOrder.findById(po._id).orFail();
    const saved = await post(actor, `/purchase-orders/${pathId(po)}/inspections`, {
      creationKey: key(), expectedPoVersion: current.version, arrivedAt: new Date(Date.now() - 60_000).toISOString(),
      ...(deliveryReference && { deliveryReference }),
      lines: [{ poLineId: id(current.items[0]), lotId: id(fixture.l6), enteredUnit: unit, enteredQty: qty }],
    });
    return m.GoodsInspection.findById(saved.id).orFail();
  };
  const receive = async (po, inspection, actor = 'warehouse', status) => {
    const current = await m.PurchaseOrder.findById(po._id).orFail();
    await post(actor, `/goods-inspections/${pathId(inspection)}/receive`, command(inspection, { expectedPoVersion: current.version }), status);
    if (status === undefined) return m.PurchaseReceipt.findOne({ 'header.purchaseOrderId': po._id }).orFail();
  };
  const rrDraft = async (fixture, qty, actor = 'sales', warehouse = w.A) => {
    const initial = await post(actor, '/replenishments', {
      creationKey: key(), action: 'SAVE_DRAFT', warehouseId: id(warehouse), neededOn: date.slice(0, 10), triggerReason: reason,
      lines: [{ productId: id(fixture.product), enteredUnit: 'PIECE', enteredQty: qty, reasonNote: reason }],
    });
    return m.ReplenishmentRequest.findById(initial.id).orFail();
  };
  const submit = async (rr) => {
    await post('sales', `/replenishments/${pathId(rr)}/submit`, command(rr));
    return m.ReplenishmentRequest.findById(rr._id).orFail();
  };

  remember('RR_DRAFT', await rrDraft(f['RR-DRAFT'], '10'));
  remember('RR_SUBMITTED', await submit(await rrDraft(f['RR-SUBMIT'], '10')));
  const rr = await submit(await rrDraft(f.RR, '10'));
  await post('owner', `/replenishments/${pathId(rr)}/review`, command(rr, {
    decision: 'APPROVE', reason, lines: [{ lineId: id(rr.items[0]), approvedQtyBase: '10' }],
  }));
  const approved = await m.ReplenishmentRequest.findById(rr._id).orFail();
  const linked = await purchase(f.RR, { rr: approved, qty: '6', open: false });
  remember('RR_APPROVED_6_OF_10_ORDERED', approved, linked);

  const partial = await purchase(f.PARTIAL);
  remember('PO_PARTIAL_6_OF_10', partial, await receive(partial, await draft(partial, f.PARTIAL, '6')));
  const close = await purchase(f.CLOSE);
  await receive(close, await draft(close, f.CLOSE, '6'));
  remember('PO_PARTIAL_WITH_DRAFT', close, await draft(close, f.CLOSE, '2'));
  const editable = await purchase(f.DRAFT);
  remember('INS_DRAFT_4', editable, await draft(editable, f.DRAFT, '4', { deliveryReference: 'GIAO-01' }));
  remember('PO_CARTON_BOUNDARY_10', await purchase(f['CARTON-10'], { unit: 'BOX' }));
  remember('PO_CARTON_BOUNDARY_11', await purchase(f['CARTON-11'], { unit: 'BOX' }));
  const race = await purchase(f.RACE, { qty: '4' });
  remember('INS_COMPETING_DRAFTS', race, await draft(race, f.RACE, '4'), await draft(race, f.RACE, '4'));
  const retry = await purchase(f.RETRY);
  remember('INS_RETRY_DRAFT', retry, await draft(retry, f.RETRY, '6'));
  const rev = await purchase(f.REV);
  const reversible = await receive(rev, await draft(rev, f.REV, '6'));
  remember('GR_REVERSIBLE', rev, reversible);
  await request('warehouseB', 'GET', `/goods-receipts/purchase/${pathId(reversible)}`, undefined, 403);
  const reversalCheck = (receipt) => request('warehouse', 'GET', `/goods-receipts/purchase/${pathId(receipt)}/reversal-preflight`);
  assert.equal((await reversalCheck(reversible)).eligible, true);

  const moved = await purchase(f.MOVED);
  const moveReceipt = await receive(moved, await draft(moved, f.MOVED, '6'));
  const requirement = await m.InternalTransferRequirement.findOne({
    'header.sourceDocumentId': moveReceipt._id, 'header.taskKind': 'PUTAWAY',
  }).orFail();
  const order = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail();
  await post('warehouse', `/warehouse-transfers/tasks/${pathId(order)}/confirm`, {
    idempotencyKey: key(), expectedVersion: order.version,
    destinations: [{ receiptLineId: id(moveReceipt.items[0]), locationId: id(storageA) }],
  });
  assert.equal((await reversalCheck(moveReceipt)).eligible, false);
  remember('GR_MOVED_TO_STORAGE', moved, moveReceipt, order);

  const full = await purchase(f.FULL);
  remember('PO_COMPLETED', full, await receive(full, await draft(full, f.FULL, '10')));
  const closed = await purchase(f.FULL);
  await post('accountant', `/purchase-orders/${pathId(closed)}/close-remainder`, command(closed, {
    reason, lines: [{ poLineId: id(closed.items[0]), qty: '10', unit: 'PIECE' }],
  }));
  remember('PO_CLOSED', closed);
  const noStage = await purchase(f['NO-STAGE'], { actor: 'owner', warehouse: w['NO-STAGE'] });
  const noStageDraft = await draft(noStage, f['NO-STAGE'], '6', { actor: 'edge' });
  await receive(noStage, noStageDraft, 'edge', 400);
  remember('INS_NO_STAGING', noStage, noStageDraft);
  const locked = await purchase(f.LOCK, { actor: 'owner', warehouse: w.LOCK });
  const lockedDraft = await draft(locked, f.LOCK, '6', { actor: 'edge' });
  remember('INS_LOCKED_STAGING', locked, lockedDraft);

  const otherLine = (fixture, destination, qty) => ({
    productId: id(fixture.product), lotId: id(fixture.l6), enteredUnit: 'PIECE',
    enteredQty: qty, destinationLocationId: id(destination), qualityCode: 'GOOD',
  });
  const other = async ({ lines, actor = 'warehouse', warehouse = w.A, state = 'DRAFT' }) => {
    const saved = await post(actor, '/goods-receipts/other', { operationKey: key(), warehouseId: id(warehouse), reason, lines });
    const get = () => m.OtherGoodsReceipt.findById(saved.id).orFail();
    if (state === 'DRAFT') return get();
    const receipt = await get();
    const upload = await post(actor, `/purchase-documents/${pathId(receipt)}/evidence/uploads`, evidenceForm());
    await post(actor, `/purchase-documents/${pathId(receipt)}/evidence/attach`, command(await get(), { attachmentId: upload.attachmentId }));
    await post(actor, `/goods-receipts/other/${pathId(receipt)}/submit`, command(await get()));
    if (state === 'PENDING_APPROVAL') return get();
    await post('owner', `/goods-receipts/other/${pathId(receipt)}/approve`, command(await get(), { decision: 'APPROVE', reason }));
    if (state === 'APPROVED') return get();
    await post(actor, `/goods-receipts/other/${pathId(receipt)}/post`, command(await get()));
    return get();
  };
  remember('OTHER_NO_EVIDENCE', await other({ lines: [otherLine(f.OTHER, stagingA, '4')] }));
  remember('OTHER_PENDING', await other({ lines: [otherLine(f.OTHER, stagingA, '6')], state: 'PENDING_APPROVAL' }));
  remember('OTHER_APPROVED', await other({ lines: [otherLine(f.OTHER, stagingA, '6')], state: 'APPROVED' }));
  const blockedOther = await other({
    lines: [otherLine(f['OTHER-LOCK'], storageA, '2'), otherLine(f['OTHER-LOCK'], lockedA, '4')], state: 'APPROVED',
  });
  remember('OTHER_APPROVED_ONE_LOCATION_LOCKED', blockedOther);
  const otherB = await other({ actor: 'warehouseB', warehouse: w.B, lines: [otherLine(f['OTHER-B'], storageB, '4')], state: 'POSTED' });
  remember('OTHER_POSTED_IN_B', otherB);

  // These cases start from historical customer evidence and store-owned supplier stock.
  const historicInput = (referenceNo) => ({
    idempotencyKey: key(), sourceSystem: 'MTD-PAPER', referenceNo,
    referenceDate: new Date(Date.now() - 14 * 86_400_000).toISOString(), correlationId: key(),
    customerName: 'Khách kiểm thử MinhTD', warehouseId: id(w.A), note: reason,
    lines: [{ lineKey: '1', productId: id(f.HISTORY.product), lotId: id(f.HISTORY.l6), qtyBase: '4', enteredUnit: 'PIECE', baseUnitsPerUnit: '1' }],
  });
  async function history(referenceNo) {
    const form = evidenceForm();
    form.append('payload', JSON.stringify(historicInput(referenceNo)));
    await post('accountant', '/external-references/historical', form);
    return m.ExternalReference.findOne({ referenceNo }).orFail();
  }
  async function customerReturn(referenceNo, inspectNow = false) {
    const source = await history(referenceNo);
    const result = await post('sales', '/customer-returns', {
      warehouseId: id(w.A), idempotencyKey: key(),
      lines: [{ historicalExternalLineId: id(source.items[0]), qtyBase: '4', reason }],
    });
    const get = () => m.CustomerReturn.findById(result.id).orFail();
    const current = await get();
    await post('owner', `/customer-returns/${pathId(current)}/review`, {
      idempotencyKey: key(), expectedVersion: current.version, decision: 'APPROVE',
    });
    if (inspectNow) {
      const doc = await get();
      await post('warehouse', `/customer-returns/${pathId(doc)}/inspect`, {
        idempotencyKey: key(), expectedVersion: doc.version, note: reason,
        lines: [{ returnLineId: id(doc.items[0]), qtyReceived: '4', qualityCode: 'GOOD', packagingCondition: 'LOOSE' }],
      });
    }
    return get();
  }
  remember('CR_READY_TO_INSPECT', await customerReturn('MTD-HIST-CR-01'));
  const inspected = await customerReturn('MTD-HIST-CR-02', true);
  const returnDraft = await m.CustomerReturnReceipt.findOne({ 'header.returnId': inspected._id, workflowStatus: 'DRAFT' }).orFail();
  remember('CR_READY_TO_POST', inspected, returnDraft);
  const refParent = await customerReturn('MTD-HIST-REF');
  const refEvidence = await post('warehouse', `/return-workflows/${pathId(refParent)}/evidence`, evidenceForm());
  const freshRefParent = await m.CustomerReturn.findById(refParent._id).orFail();
  const resultReferenceInput = {
    idempotencyKey: key(), expectedVersion: freshRefParent.version, documentId: id(freshRefParent), sourceSystem: 'MTD-PAPER',
    referenceKind: 'RECONCILIATION', referenceNo: 'MTD-RECON-01', referenceDate: new Date().toISOString(), correlationId: key(),
    evidenceId: String(refEvidence.id ?? refEvidence._id), status: 'RECORDED', note: reason,
    lines: [{ lineId: id(freshRefParent.items[0]), qtyBase: '4', lotId: id(f.HISTORY.l6) }],
  };
  assert.ok(mongoose.isValidObjectId(resultReferenceInput.evidenceId));
  remember('CR_WITH_EVIDENCE_FOR_EXTERNAL_REFERENCE', freshRefParent);
  const ambiguous = await m.ExternalReference.create({
    sourceSystem: 'MTD-PAPER', referenceKind: 'HISTORICAL_DELIVERY', referenceNo: 'MTD-HIST-MO-HO', correlationId: key(),
    warehouseId: w.A._id, customerName: 'Khách kiểm thử MinhTD', status: 'RECORDED', note: 'Thiếu chứng từ làm rõ lô',
  });
  remember('HISTORY_RECORDED_NO_EVIDENCE', ambiguous);

  const supplierReturn = async (warehouse, actor, poActor, location) => {
    const po = await purchase(f.SR, { warehouse, actor: poActor });
    const gr = await receive(po, await draft(po, f.SR, '6', { actor }), actor);
    const holding = await m.StockHoldingPoint.findOne({ locationId: location._id, type: 'LOCATION' }).orFail();
    const stock = await m.InventoryBalance.findOne({ holdingPointId: holding._id, batchId: f.SR.l6._id }).orFail();
    const saved = await post(actor, '/supplier-returns', {
      idempotencyKey: key(), saveDraft: true, inspectionRequired: true, warehouseId: id(warehouse), supplierId: id(supplier),
      note: reason, lines: [{ originLineId: id(gr.items[0]), balanceId: id(stock), qtyBase: '4' }],
    });
    return m.SupplierReturn.findById(saved.id).orFail();
  };
  const stagingB = await m.WarehouseLocation.findOne({ warehouseId: w.B._id, code: 'STAGING-B' }).orFail();
  remember('SEARCH_RR_SAME_SKU', await rrDraft(f.SR, '10'), await rrDraft(f.SR, '10', 'salesB', w.B));
  remember('SUPPLIER_RETURN_A', await supplierReturn(w.A, 'warehouse', 'accountant', stagingA));
  remember('SUPPLIER_RETURN_B', await supplierReturn(w.B, 'warehouseB', 'accountantB', stagingB));

  // The two test-only locks are installed after setup. Other receiving fixtures keep a usable STAGING.
  for (const location of [stagingLock, lockedA]) {
    await m.StocktakeLocationLock.create({
      stocktakeId: new mongoose.Types.ObjectId(), locationId: location._id, scopeVersion: 1,
      lockedAt: new Date(), lockedBy: accounts.owner._id, status: 'LOCKED', version: 1,
    });
  }
  await receive(locked, lockedDraft, 'edge', 400);
  await post('warehouse', `/goods-receipts/other/${pathId(blockedOther)}/post`, command(blockedOther), 400);
  for (const entry of [lockedDraft, noStageDraft]) {
    assert.equal((await m.GoodsInspection.findById(entry._id).orFail()).workflowStatus, 'DRAFT');
  }
  assert.equal((await m.OtherGoodsReceipt.findById(blockedOther._id).orFail()).workflowStatus, 'APPROVED');
  assert.equal(await m.InventoryBalance.countDocuments({ batchId: { $in: [f.P.l4._id, f.P.l6._id, f['OTHER-LOCK'].l6._id] } }), 0);
  return { documents, historyVerificationInput: historicInput('MTD-HIST-VERIFY'), resultReferenceInput };
}

let http;
try {
  await mongoose.connect(uri, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;
  const hello = await db.admin().command({ hello: 1 });
  assert.equal(hello.setName, replicaSet);
  assert.equal(hello.isWritablePrimary, true);
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  if (collections.length) throw new Error(`Database ${database} đã có dữ liệu hoặc cấu trúc. Dùng tên mới cho lượt chạy độc lập.`);
  const manifest = await db.createCollection('minhtd_seed_manifest');
  await manifest.insertOne({ _id: 'seed', status: 'PREPARING', createdAt: new Date() });
  const models = [...m.models.values()];
  for (let i = 0; i < models.length; i += 6) {
    await Promise.all(models.slice(i, i + 6).map(async (Model) => {
      await Model.createCollection();
      await Model.createIndexes();
    }));
  }

  const catalog = await createCatalogue();
  await mkdir(outputDir, { recursive: true });
  const bytes = PNG.sync.write(new PNG({ width: 10, height: 10, fill: true }));
  await writeFile(join(outputDir, 'minhtd-bien-ban.png'), bytes);
  http = await startHttp();
  for (const [actor, account] of Object.entries(catalog.accounts)) await http.login(actor, account.username);

  const scenarios = await createScenarios(http.request, catalog, bytes);
  const report = {
    database, uri, evidenceDir, sampleFile: join(outputDir, 'minhtd-bien-ban.png'),
    accounts: Object.values(catalog.accounts).map((account) => account.username),
    warehouses: Object.values(catalog.warehouses).map((warehouse) => ({ code: warehouse.code, id: id(warehouse) })),
    suppliers: [catalog.supplier.code, catalog.suspended.code],
    products: Object.values(catalog.fixtures).map(({ product, l4, l6 }) => ({
      sku: product.sku, id: id(product), lot4: id(l4), lot6: id(l6),
    })),
    ...scenarios,
  };
  await writeFile(join(outputDir, 'manifest.json'), JSON.stringify(report, null, 2) + '\n');
  await manifest.updateOne({ _id: 'seed' }, { $set: { status: 'READY', documents: report.documents } });
  console.log(JSON.stringify({ database, products: report.products.length, scenarios: Object.keys(report.documents).length,
    accounts: report.accounts, manifest: join(outputDir, 'manifest.json') }, null, 2));
} finally {
  try {
    await http?.close();
  } finally {
    await mongoose.disconnect();
  }
}
