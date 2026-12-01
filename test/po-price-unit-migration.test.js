import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { checkReceiptAmount, planLine, writePoPriceUnits } from '../src/migrations/po-price-unit.js';

const units = new Map([
  ['PIECE', { code: 'PIECE' }],
  ['BOX', { code: 'BOX', isCarton: true }],
  ['M2', { code: 'M2', areaMm2: '1000000' }],
]);
const product = { baseUnit: 'PIECE', lengthMm: '600', widthMm: '600' };
const line = {
  enteredUnit: 'BOX', baseUnitSnapshot: 'PIECE', baseUnitsPerUnit: '10',
  qtyBase: '10', lineAmount: '500000', unitPurchasePrice: '500000',
};

test('M0-M6 use historical units, including fractional partial receipts and full-amount snapshots', () => {
  assert.equal(planLine({ ...line, priceUnit: 'PIECE', priceUnitsPerBase: '1' }, product, units).rule, 'M0');
  assert.equal(planLine({ ...line, enteredUnit: 'PIECE', baseUnitsPerUnit: '1' }, product, units).rule, 'M1');
  assert.equal(planLine({ ...line, enteredUnit: 'PIECE' }, product, units).rule, 'M6');
  assert.equal(planLine({ ...line, priceUnit: 'PIECE' }, product, units).rule, 'M6');
  assert.equal(planLine({ ...line, baseUnitsPerUnit: 'not a number' }, product, units).rule, 'M6');
  const area = { ...line, enteredUnit: 'M2', baseUnitsPerUnit: '2.777777777778' };
  const geometric = planLine(area, product, units);
  assert.equal(geometric.rule, 'M2');
  assert.equal(String(geometric.after.priceUnitsPerBase), '0.36');
  assert.equal(planLine(area, null, units).rule, 'M5');
  const manual = { ...area, baseUnitsPerUnit: '3', qtyBase: '1', lineAmount: '66666.6', unitPurchasePrice: '200000' };
  const migrated = planLine(manual, product, units);
  assert.equal(String(migrated.after.priceUnitsPerBase), '0.333333333333');
  assert.deepEqual(checkReceiptAmount(manual, migrated.after, migrated.rule, '1'),
    { before: '66666.6', after: '66666.6', delta: '0', ok: true });
  const exactBox = planLine(line, product, units);
  assert.equal(exactBox.rule, 'M3');
  assert.equal(String(exactBox.after.unitPurchasePrice), '50000');
  assert.equal(checkReceiptAmount(line, exactBox.after, exactBox.rule, '2').delta, '0');
  const box = { ...line, baseUnitsPerUnit: '12', qtyBase: '12' };
  const rounded = planLine(box, product, units);
  assert.equal(rounded.rule, 'M4');
  assert.equal(String(rounded.after.unitPurchasePrice), '41666.666667');
  assert.equal(checkReceiptAmount(box, rounded.after, rounded.rule, '3').delta, '0.000001');
  const fractional = { ...line, baseUnitsPerUnit: '3', unitPurchasePrice: '2' };
  const converted = planLine(fractional, product, units);
  assert.deepEqual(checkReceiptAmount(fractional, converted.after, 'M4', '0.5'),
    { before: '0.333333', after: '0.333334', delta: '0.000001', ok: true });
});

test('remote write options require explicit authorization before connecting', async () => {
  const run = promisify(execFile);
  for (const args of [['--apply'], ['--rollback', 'missing.json']]) {
    await assert.rejects(
      run(process.execPath, ['scripts/migrate-po-price-unit.mjs', ...args], {
        env: { ...process.env, MONGODB_URI: 'mongodb://invalid.example/never_connect' },
      }),
      /Remote write requires --allow-remote/,
    );
  }
});

test('local CLI dry-run, apply, idempotency and rollback preserve historical totals', {
  skip: process.env.RUN_NATIVE_API_TESTS !== '1', timeout: 45000,
}, async (t) => {
  const dbName = `wmsd_test_po_pricing_${randomUUID().replaceAll('-', '')}`;
  const uri = `mongodb://127.0.0.1:${Number(process.env.MONGODB_TEST_PORT ?? 27017)}/${dbName}?replicaSet=rs0&directConnection=true`;
  const connection = await mongoose.createConnection(uri, { autoIndex: false, autoCreate: false }).asPromise();
  const reports = [];
  t.after(async () => {
    if (connection.name === dbName) await connection.dropDatabase();
    await connection.close();
    for (const report of reports) await unlink(report);
  });
  const orders = connection.collection('purchase_orders');
  const oid = new mongoose.Types.ObjectId();
  const lineId = new mongoose.Types.ObjectId();
  const receiptId = new mongoose.Types.ObjectId();
  await connection.collection('uoms').insertMany([...units.values()]);
  await connection.collection('goods_receipts').insertOne({ _id: receiptId, documentKind: 'PURCHASE', workflowStatus: 'REVERSED',
    header: { purchaseOrderId: oid }, items: [{ _id: new mongoose.Types.ObjectId(), purchaseOrderItemId: lineId, qtyBase: '2' }] });
  await orders.insertOne({ _id: oid, documentKind: 'PO', documentNo: 'PO-TEST', workflowStatus: 'DRAFT', version: 4,
    totalAmount: '500000', items: [{ _id: lineId, ...line }] });
  const run = promisify(execFile);
  async function cli(...args) {
    const { stdout } = await run(process.execPath, ['scripts/migrate-po-price-unit.mjs', ...args], {
      env: { ...process.env, MONGODB_URI: uri },
    });
    const summary = JSON.parse(stdout);
    reports.push(summary.report);
    return summary;
  }
  const dry = await cli();
  assert.equal(dry.mode, 'DRY_RUN');
  assert.equal(dry.blockers, 0);
  assert.equal((await orders.findOne({ _id: oid })).items[0].priceUnit, undefined);
  const first = await cli('--apply');
  assert.equal(first.groups.M3, 1);
  assert.equal(JSON.parse(await readFile(first.report, 'utf8')).state, 'COMMITTED');
  const applied = await orders.findOne({ _id: oid });
  assert.equal(applied.version, 5);
  assert.equal(applied.items[0].priceUnit, 'PIECE');
  assert.equal(String(applied.items[0].unitPurchasePrice), '50000');
  assert.equal(applied.items[0].lineAmount, '500000');
  assert.equal(applied.totalAmount, '500000');
  assert.equal((await cli('--apply')).plannedOrders, 0);
  await cli('--rollback', first.report);
  const restored = await orders.findOne({ _id: oid });
  assert.equal(restored.version, 6);
  assert.equal(restored.items[0].priceUnit, undefined);
  assert.equal(restored.items[0].unitPurchasePrice, '500000');
  const session = await connection.startSession();
  try {
    await assert.rejects(session.withTransaction(async () => {
      await writePoPriceUnits({ collection: orders }, [
        { poId: oid, poNo: 'PO-TEST', status: 'DRAFT', version: 6, items: [] },
        { poId: new mongoose.Types.ObjectId(), poNo: 'missing', status: 'DRAFT', version: 1, items: [] },
      ], { session });
    }), /PO changed/);
    assert.equal((await orders.findOne({ _id: oid })).version, 6);
  } finally {
    await session.endSession();
  }
});
