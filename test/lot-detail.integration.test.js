import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import * as m from '../src/models/runtime.js';
import {
  closeDatabase, createDraft, createFixture, createPurchaseOrder, enabled, key,
  openDatabase, receive, startApi,
} from './helpers/phase4-fixture.js';

const carton = { piecesPerCarton: 10, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50' };
const id = (row) => String(row._id);
const lotPath = (lot) => '/lots/' + id(lot);
const historyPath = (lot, page = 1) => lotPath(lot) + '/movements?' + new URLSearchParams({ page, limit: 10 });
const eventAt = '2026-12-10T02:30:00.000Z';

function expectStatus(response, status = 200) {
  assert.equal(response.status, status, JSON.stringify(response.body));
  return response.body?.data;
}

async function createBalance(lot, location, quantityBase, fields = {}) {
  const point = await m.StockHoldingPoint.findOneAndUpdate(
    { locationId: location._id },
    { $setOnInsert: { type: 'LOCATION' } },
    { upsert: true, returnDocument: 'after' },
  );
  return m.InventoryBalance.create({
    batchId: lot._id, holdingPointId: point._id, ownerType: 'STORE',
    qualityStatus: 'GOOD', quantityBase, version: 1, ...fields,
  });
}

function transactionRow(actor, operation, sourceType, sourceId, movement) {
  const _id = new m.StockTransaction()._id;
  return {
    _id, occurredAt: new Date(eventAt), recordedAt: new Date(eventAt), performedBy: actor._id,
    operation, sourceType, sourceId, eventKey: key(), requestKey: key(), requestHash: 'a'.repeat(64),
    movements: [{ transactionId: _id, sourceLineId: key(), lineNo: 1, ...movement }],
  };
}

describe('Lot details and history via HTTP', {
  skip: !enabled && 'Set RUN_NATIVE_API_TESTS=1 to use the isolated localhost replica set',
}, () => {
  let api;
  let closeApi;
  const get = (path, actor) => api('GET', path, undefined, actor);

  before(async () => {
    await openDatabase();
    ({ api, close: closeApi } = await startApi());
  });

  after(async () => {
    try {
      await closeApi?.();
    } finally {
      await closeDatabase();
    }
  });

  test('LOT-API-01 · Posted purchase retains the received lot, quantity and identity lock', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    expectStatus(await receive(api, draft, fx.worker));
    const [lot, history] = await Promise.all([
      get(lotPath(fx.lot), fx.worker).then(expectStatus),
      get(historyPath(fx.lot), fx.worker).then(expectStatus),
    ]);
    assert.equal(lot.identityLocked, true);
    assert.equal(lot.identificationStatus, 'VERIFIED');
    assert.equal(lot.uomName, 'Viên');
    for (const [field, value] of Object.entries(carton)) assert.equal(lot[field], value, field);
    assert.equal(lot.stock[0].quantityBase, '20');
    assert.equal(history.total, 1);
    assert.equal(history.items[0].sourceType, 'goods_receipts');
    assert.equal(history.items[0].quantityBase, '20');
    assert.equal(history.items[0].toAfter, '20');
    assert.ok(Number.isFinite(Date.parse(history.items[0].occurredAt)));
    const warehouseHistory = expectStatus(await get('/stock-movements?batchId=' + id(fx.lot), fx.worker));
    assert.equal(warehouseHistory.total, 1);
    assert.equal(warehouseHistory.items[0].id, history.items[0].id);
    assert.deepEqual(warehouseHistory.items[0].displayQuantities, [{ quantity: '2', unit: 'Hộp' }]);
    const { source } = warehouseHistory.items[0];
    assert.equal(source.type, 'goods_receipts');
    assert.equal(source.documentKind, 'PURCHASE');
    assert.equal(source.id, history.items[0].document.id);
    assert.equal(source.documentNo, history.items[0].document.documentNo);
    const detail = expectStatus(await get('/stock-movements/' + warehouseHistory.items[0].id, fx.worker));
    assert.deepEqual(detail.source, source);
    assert.deepEqual(detail.displayQuantities, warehouseHistory.items[0].displayQuantities);
    assert.equal(detail.quantityBase, '20');
    const options = expectStatus(await get('/stock-movements/options?view=summary', fx.worker));
    assert.ok(options.operations.includes('PURCHASE_RECEIPT'));
    assert.equal(options.products, undefined);
  });

  test('LOT-API-02 · New VERIFIED and UNKNOWN lots keep their own identification and optional fields', async () => {
    const fx = await createFixture();
    for (const identificationStatus of ['VERIFIED', 'UNKNOWN']) {
      const verified = identificationStatus === 'VERIFIED';
      const created = expectStatus(await api('POST', '/lots', {
        productId: id(fx.product), manufacturerLot: 'FRESH-' + identificationStatus, identificationStatus, ...carton,
        ...(verified && { tone: 'T08', manufacturedOn: '2026-11-20', verificationReference: 'Carton label', notes: 'Verified sample' }),
      }, fx.worker), 201);
      const path = '/lots/' + created.id;
      const lot = expectStatus(await get(path, fx.worker));
      assert.equal(lot.identificationStatus, identificationStatus);
      assert.equal(lot.identityLocked, false);
      assert.deepEqual(lot.stock, []);
      assert.deepEqual(expectStatus(await get(path + '/movements', fx.worker)).items, []);
      if (verified) {
        assert.equal(lot.tone, 'T08');
        assert.equal(lot.verifiedBy.id, id(fx.worker));
        assert.ok(Number.isFinite(Date.parse(lot.verifiedAt)));
        assert.equal(lot.manufacturedOn.slice(0, 10), '2026-11-20');
        assert.equal(lot.verificationReference, 'Carton label');
        assert.equal(lot.notes, 'Verified sample');
      } else {
        assert.equal(lot.tone ?? null, null);
        assert.equal(lot.verifiedBy ?? null, null);
        assert.equal(lot.verifiedAt ?? null, null);
      }
      assert.ok([400, 422].includes((await api('PUT', path, {
        expectedUpdatedAt: lot.updatedAt, piecesPerCarton: 11,
      }, fx.owner)).status));
    }
  });

  test('LOT-API-03 · A draft reference locks identity, with metadata edits and stale version checks', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    await createDraft(api, fx, po);
    const path = lotPath(fx.lot);
    const lot = expectStatus(await get(path, fx.owner));
    assert.equal(lot.identityLocked, true);
    assert.deepEqual(lot.stock, []);
    assert.equal(expectStatus(await get(historyPath(fx.lot), fx.owner)).total, 0);
    for (const edit of [{ manufacturerLot: 'CHANGED' }, { tone: 'T09' }, { cartonWidthMm: '610' }]) {
      const result = await api('PUT', path, { expectedUpdatedAt: lot.updatedAt, ...edit }, fx.owner);
      assert.ok([400, 422].includes(result.status), JSON.stringify(result.body));
    }
    expectStatus(await api('PUT', path, { expectedUpdatedAt: lot.updatedAt, notes: 'Checked again' }, fx.owner));
    expectStatus(await api('PUT', path, { expectedUpdatedAt: lot.updatedAt, notes: 'Stale' }, fx.owner), 409);
    const saved = expectStatus(await get(path, fx.owner));
    assert.equal(saved.notes, 'Checked again');
    assert.equal(saved.manufacturerLot, lot.manufacturerLot);
    assert.equal(saved.cartonWidthMm, lot.cartonWidthMm);
  });

  test('LOT-API-04 · Zero stock keeps its history and a lot stocked in another warehouse keeps its lock', async () => {
    const fx = await createFixture();
    const other = await createFixture();
    const emptyBalance = await createBalance(fx.lot, fx.locations[0], '0');
    await createBalance(fx.lot, other.locations[0], '9');
    await m.StockTransaction.create(transactionRow(fx.worker, 'PGI', 'sales_goods_issues', key(), {
      fromBalanceId: emptyBalance._id, fromBefore: '8', fromAfter: '0', quantityBase: '8',
    }));
    const workerLot = expectStatus(await get(lotPath(fx.lot), fx.worker));
    assert.equal(workerLot.identityLocked, true);
    assert.deepEqual(workerLot.stock, []);
    const ownerLot = expectStatus(await get(lotPath(fx.lot), fx.owner));
    assert.equal(ownerLot.stock[0].warehouse.id, id(other.warehouse));
    const history = expectStatus(await get(historyPath(fx.lot), fx.worker));
    assert.equal(history.total, 1);
    assert.equal(history.items[0].fromAfter, '0');
    assert.equal(history.items[0].quantityBase, '8');
    assert.equal(expectStatus(await get(historyPath(fx.lot), other.worker)).total, 0);
  });

  test('LOT-API-05 · Permission errors and missing lots return different statuses', async () => {
    const fx = await createFixture();
    expectStatus(await get(lotPath(fx.lot), fx.accountant), 403);
    expectStatus(await get(historyPath(fx.lot), fx.accountant), 403);
    expectStatus(await get('/lots/' + key(), fx.worker), 404);
    expectStatus(await get('/lots/' + key() + '/movements', fx.worker), 404);
  });

  test('LOT-API-06 · All 51 movements across six pages, including tied timestamps', async () => {
    const fx = await createFixture();
    const other = await createFixture();
    const balance = await createBalance(fx.lot, fx.locations[0], '51');
    const unrelated = await createBalance(other.lot, fx.locations[0], '1');
    const transactions = Array.from({ length: 51 }, (_, index) =>
      transactionRow(fx.worker, 'PURCHASE_RECEIPT', 'goods_receipts', key(), {
        toBalanceId: balance._id, toBefore: String(index), toAfter: String(index + 1), quantityBase: '1',
      }));
    transactions[0].movements.push({
      transactionId: transactions[0]._id, lineNo: 2, sourceLineId: key(),
      toBalanceId: unrelated._id, toBefore: '0', toAfter: '1', quantityBase: '1',
    });
    const rows = await m.StockTransaction.insertMany(transactions);
    async function readPages() {
      const result = [];
      for (let page = 1; page <= 6; page++) {
        const data = expectStatus(await get(historyPath(fx.lot, page), fx.worker));
        assert.equal(data.total, 51);
        assert.equal(data.page, page);
        assert.equal(data.limit, 10);
        assert.equal(data.items.length, page === 6 ? 1 : 10);
        assert.ok(data.items.every((row) => row.occurredAt === eventAt));
        result.push(...data.items.map((row) => row.id));
      }
      return result;
    }
    const actual = await readPages();
    assert.equal(actual.length, new Set(actual).size);
    assert.deepEqual(new Set(actual), new Set(rows.map((row) => id(row.movements[0]))));
    assert.deepEqual(await readPages(), actual);
    assert.deepEqual(expectStatus(await get(historyPath(fx.lot, 7), fx.worker)), {
      items: [], total: 51, page: 7, limit: 10,
    });
  });

  test('LOT-API-07 · One movement shows both sides with recorded quantities and preserves zero', async () => {
    const fx = await createFixture({ locationCodes: ['STAGE-A', 'BIN-A'] });
    const [stage, bin, quarantine] = await Promise.all([
      createBalance(fx.lot, fx.locations[0], '0'),
      createBalance(fx.lot, fx.locations[1], '0'),
      createBalance(fx.lot, fx.locations[0], '0', { qualityStatus: 'DAMAGED' }),
    ]);
    const missingSource = 'PN - UNRESOLVED - 261210 - 000001';
    const cases = [
      ['PURCHASE_RECEIPT', null, stage, '12', null, ['0', '12']],
      ['PURCHASE_PUTAWAY', stage, bin, '8', ['12', '4'], ['0', '8']],
      ['PGI', bin, null, '8', ['8', '0'], null],
      ['RECLASS', stage, quarantine, '4', ['4', '0'], ['0', '4']],
      ['REVERSE', quarantine, null, '1.25', ['1.25', '0'], null],
    ];
    const rows = await m.StockTransaction.insertMany(cases.map(([op, from, to, quantityBase, source, target]) =>
      transactionRow(fx.worker, op, 'goods_receipts', missingSource, {
        quantityBase,
        ...(from && { fromBalanceId: from._id, fromBefore: source[0], fromAfter: source[1] }),
        ...(to && { toBalanceId: to._id, toBefore: target[0], toAfter: target[1] }),
      })));
    // Older rows can lack one of the recorded quantities.
    const incomplete = transactionRow(fx.worker, 'LEGACY', 'goods_receipts', missingSource, {
      fromBalanceId: bin._id, fromAfter: 0, quantityBase: 8,
    });
    incomplete.movements[0]._id = new m.StockTransaction()._id;
    await m.StockTransaction.collection.insertOne(incomplete);
    const data = expectStatus(await get(historyPath(fx.lot), fx.worker));
    assert.equal(data.total, cases.length + 1);
    const legacy = data.items.find((item) => item.id === id(incomplete.movements[0]));
    assert.deepEqual([legacy.from.before, legacy.from.after, legacy.fromBefore], [null, '0', null]);
    for (const [index, [operation, from, to, quantity, source, target]] of cases.entries()) {
      const row = data.items.find((item) => item.id === id(rows[index].movements[0]));
      assert.ok(row, operation);
      assert.equal(row.operation, operation);
      assert.equal(row.quantityBase, quantity);
      assert.equal(row.document, null);
      assert.equal(row.sourceId, null);
      for (const [side, balance, amounts] of [['from', from, source], ['to', to, target]]) {
        if (!balance) assert.equal(row[side], null);
        else {
          const endpoint = row[side];
          const location = fx.locations[balance === bin ? 1 : 0];
          assert.equal(endpoint.warehouse.id, id(fx.warehouse));
          assert.equal(endpoint.location.code, location.code);
          assert.equal(endpoint.balanceId, id(balance));
          assert.equal(endpoint.quality, balance.qualityStatus);
          assert.deepEqual([endpoint.before, endpoint.after], amounts);
        }
      }
    }
  });

  test('LOT-API-08 · Resolves persisted document codes for new and historical IDs', async () => {
    const fx = await createFixture();
    const draft = await createDraft(api, fx, await createPurchaseOrder(fx));
    const posted = expectStatus(await receive(api, draft, fx.worker));
    const ref = posted.resultRefs.find((row) => row.documentType === 'goods_receipts');
    const receipt = await m.PurchaseReceipt.findById(ref.documentId)
      .select('documentNo documentKind workflowStatus header').lean().orFail();
    const legacyId = new m.StockTransaction()._id;
    const legacyCode = 'PN - LEGACY - 261210 - 000001';
    await m.GoodsReceipt.collection.insertOne({ ...receipt, _id: legacyId, documentNo: legacyCode });
    const balance = await m.InventoryBalance.findOne({ batchId: fx.lot._id }).orFail();
    await m.StockTransaction.insertMany([legacyId, legacyCode].map((source, index) =>
      transactionRow(fx.worker, 'PURCHASE_RECEIPT', 'goods_receipts', source, {
        toBalanceId: balance._id, toBefore: String(20 + index * 10), toAfter: String(30 + index * 10), quantityBase: '10',
      })));
    const data = expectStatus(await get(historyPath(fx.lot), fx.worker));
    const historical = { id: String(legacyId), documentNo: legacyCode, documentKind: 'PURCHASE' };
    assert.equal(data.total, 3);
    assert.deepEqual(new Map(data.items.map((row) => [row.sourceId, row.document])), new Map([
      [id(receipt), { id: id(receipt), documentNo: receipt.documentNo, documentKind: 'PURCHASE' }],
      [String(legacyId), historical], [legacyCode, historical],
    ]));
  });

  test('UC-152 · Each movement uses its own source line, including loose pieces and mixed cartons', async () => {
    const fx = await createFixture();
    const balance = await createBalance(fx.lot, fx.locations[0], '60');
    const documentNo = 'PN - UNITS - 261210 - 000001';
    const packagingSnapshot = { packageUnit: 'Hộp', baseUnitsPerPackage: '5' };
    const items = [
      { enteredUnit: 'Viên', baseUnitsPerUnit: '1' },
      { enteredUnit: 'Hộp', baseUnitsPerUnit: '5' },
      { enteredUnit: 'Viên', cartonQtyBase: '5' },
    ].map(fields => ({ _id: key(), lotId: fx.lot._id, baseUnitSnapshot: 'Viên', qtyBase: '20', packagingSnapshot, ...fields }));
    await m.GoodsReceipt.collection.insertOne({
      _id: documentNo, documentNo, documentKind: 'PURCHASE', header: { warehouseId: fx.warehouse._id }, items,
    });
    const tx = transactionRow(fx.worker, 'PURCHASE_RECEIPT', 'goods_receipts', documentNo, {});
    tx.movements = items.map((item, index) => ({
      transactionId: tx._id, sourceLineId: item._id, lineNo: index + 1, toBalanceId: balance._id,
      quantityBase: '20', toBefore: String(index * 20), toAfter: String((index + 1) * 20),
    }));
    const saved = await m.StockTransaction.create(tx);
    const log = expectStatus(await get('/stock-movements?batchId=' + id(fx.lot), fx.worker));
    const rows = new Map(log.items.map(row => [row.id, row]));
    assert.deepEqual(saved.movements.map(move => rows.get(id(move)).displayQuantities), [
      [{ quantity: '20', unit: 'Viên' }],
      [{ quantity: '4', unit: 'Hộp' }],
      [{ quantity: '1', unit: 'Hộp' }, { quantity: '15', unit: 'Viên' }],
    ]);
    assert.ok(log.items.every(row => row.quantityBase === '20' && !('lines' in row.source)));
  });

  test('LOT-API-09 · A visible side cannot reveal the other warehouse or its document', async () => {
    const fx = await createFixture();
    const other = await createFixture({ locationCodes: ['PRIVATE-DOCK'] });
    const from = await createBalance(fx.lot, fx.locations[0], '0');
    const to = await createBalance(fx.lot, other.locations[0], '2');
    const receiptId = 'PN - PRIVATE - 261210 - 000001';
    const sourceLineId = key();
    await m.GoodsReceipt.collection.insertOne({
      _id: receiptId, documentNo: receiptId, documentKind: 'PURCHASE',
      items: [{ _id: sourceLineId, enteredUnit: 'Hộp', baseUnitsPerUnit: '2', baseUnitSnapshot: 'Viên' }],
      workflowStatus: 'POSTED', header: { warehouseId: other.warehouse._id },
    });
    const portionId = key();
    await m.StockTransaction.create(transactionRow(fx.worker, 'CONFIRM', 'goods_receipts', receiptId, {
      fromBalanceId: from._id, fromBefore: '2', fromAfter: '0',
      toBalanceId: to._id, toBefore: '0', toAfter: '2', quantityBase: '2',
      sourceLineId, packagingPortionIds: [portionId],
    }));
    const owner = expectStatus(await get(historyPath(fx.lot), fx.owner)).items[0];
    assert.equal(owner.document?.documentNo, receiptId);
    assert.equal(owner.to?.location.code, 'PRIVATE-DOCK');
    assert.deepEqual(owner.packagingPortionIds, [portionId]);
    const worker = expectStatus(await get(historyPath(fx.lot), fx.worker)).items[0];
    assert.equal(worker.from?.warehouse.id, id(fx.warehouse));
    assert.equal(worker.to, null);
    assert.equal(worker.toBalanceId, null);
    assert.equal(worker.toBefore, null);
    assert.equal(worker.toAfter, null);
    assert.equal(worker.document, null);
    const log = expectStatus(await get('/stock-movements?batchId=' + id(fx.lot), fx.worker));
    assert.equal(log.items[0].from.locationId, id(fx.locations[0]));
    assert.equal(log.items[0].to, null);
    assert.equal(log.items[0].source, null);
    assert.deepEqual(log.items[0].displayQuantities, [{ quantity: '2', unit: 'Viên' }]);
    assert.doesNotMatch(JSON.stringify(log.items), /PRIVATE/);
    assert.equal(worker.sourceId, null);
    assert.equal(worker.packagingPortionIds, undefined);
    assert.doesNotMatch(JSON.stringify(worker), /PRIVATE/);
    const targetWorker = expectStatus(await get(historyPath(fx.lot), other.worker)).items[0];
    assert.equal(targetWorker.to?.balanceId, id(to));
    assert.deepEqual([targetWorker.from, targetWorker.fromBalanceId, targetWorker.fromBefore, targetWorker.fromAfter],
      [null, null, null, null]);
    assert.equal(targetWorker.document?.documentNo, receiptId);
  });

  test('LOT-API-10 · Physical stock includes a distinct balance ID for each owner', async () => {
    const fx = await createFixture();
    const owned = await createBalance(fx.lot, fx.locations[0], '10');
    const custody = await createBalance(fx.lot, fx.locations[0], '3', { ownerType: 'SUPPLIER', ownerId: fx.supplier._id });
    const lot = expectStatus(await get(lotPath(fx.lot), fx.worker));
    assert.equal(lot.stock.length, 2);
    assert.deepEqual(new Map(lot.stock.map((row) => [row.balanceId, row.quantityBase])),
      new Map([[id(owned), '10'], [id(custody), '3']]));
    assert.deepEqual(new Map(lot.stock.map((row) => [row.ownerType, row.ownerId])),
      new Map([['STORE', null], ['SUPPLIER', id(fx.supplier)]]));
    await m.StockTransaction.create(transactionRow(fx.worker, 'CUSTODY_RELEASE', 'custody_releases', key(), {
      fromBalanceId: custody._id, fromBefore: '4', fromAfter: '3',
      toBalanceId: owned._id, toBefore: '9', toAfter: '10', quantityBase: '1',
    }));
    const { from, to } = expectStatus(await get(historyPath(fx.lot), fx.worker)).items[0];
    assert.equal(from.location.id, to.location.id);
    assert.deepEqual([from.balanceId, from.ownerType, from.ownerId], [id(custody), 'SUPPLIER', id(fx.supplier)]);
    assert.deepEqual([to.balanceId, to.ownerType, to.ownerId], [id(owned), 'STORE', null]);
  });

  test('LOT-API-11 · Movement access does not grant access to an opening-stock document', async () => {
    const fx = await createFixture();
    const balance = await createBalance(fx.lot, fx.locations[0], '4');
    const documentNo = 'TDK - PRIVATE - 261210 - 000001';
    await m.OpeningStock.collection.insertOne({
      _id: documentNo, documentNo, documentKind: 'OPENING', workflowStatus: 'POSTED',
      header: { warehouseId: fx.warehouse._id },
    });
    await m.StockTransaction.create(transactionRow(fx.owner, 'OPENING', 'opening_stocks', documentNo, {
      toBalanceId: balance._id, toBefore: '0', toAfter: '4', quantityBase: '4',
    }));
    const history = expectStatus(await get(historyPath(fx.lot), fx.worker));
    assert.equal(history.total, 1);
    assert.equal(history.items[0].quantityBase, '4');
    assert.doesNotMatch(JSON.stringify(history.items[0]), /PRIVATE/);
    assert.equal(history.items[0].document, null);
    assert.equal(history.items[0].sourceId, null);
    const ownerHistory = expectStatus(await get(historyPath(fx.lot), fx.owner));
    assert.equal(ownerHistory.items[0].document?.documentNo, documentNo);
    const path = '/stock-movements?batchId=' + id(fx.lot);
    assert.equal(expectStatus(await get(path, fx.worker)).items[0].source, null);
    assert.equal(expectStatus(await get(path, fx.owner)).items[0].source.documentNo, documentNo);
  });
});
