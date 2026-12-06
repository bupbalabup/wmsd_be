// Plan "Đơn vị tính lấy từ danh mục", Phần 4 (06/12/2026): migration of old documents from a unit code
// that left the catalogue ("Thùng") to the current code of the same unit, read from `uoms` by _id ("Hộp").
// Written before the implementation: these cases fail until src/migrations/unit-code-rename.js and
// scripts/rename-unit-code-snapshots.mjs exist.
//
// Run: node --test test/unit-code-rename.test.js
// DB cases: RUN_NATIVE_API_TESTS=1 node --test test/unit-code-rename.test.js (local Mongo replica set rs0).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import mongoose from 'mongoose';

const run = promisify(execFile);
const SCRIPT = 'scripts/rename-unit-code-snapshots.mjs';
const load = () => import('../src/migrations/unit-code-rename.js');

// Codes still in the catalogue; anything else on a snapshot is reported for a manual check, never renamed.
const known = new Set(['Hộp', 'PIECE']);

// Decision 06/12/2026 (option A): purchase flow + stock only; other modules' documents stay as they are.
test('UTC-MIG-001 the migration touches the purchase flow and stock only, never other modules or append-only history', async () => {
  const { MIGRATION_COLLECTIONS, APPEND_ONLY_COLLECTIONS } = await load();
  assert.deepEqual([...MIGRATION_COLLECTIONS].sort(),
    ['goods_inspections', 'goods_receipts', 'inventory_balances', 'purchase_orders', 'replenishment_requests']);
  for (const name of ['sales_orders', 'transfer_orders', 'warehouse_transfer_requests', 'custody_receipts']) {
    assert.ok(!MIGRATION_COLLECTIONS.includes(name), name);
  }
  for (const name of ['stock_transactions', 'audit_logs']) {
    assert.ok(APPEND_ONLY_COLLECTIONS.includes(name), name);
    assert.ok(!MIGRATION_COLLECTIONS.includes(name), name);
  }
});

test('UTC-MIG-002 renames enteredUnit, packageUnit and priceUnit equal to the old code, nothing else', async () => {
  const { renameItemUnits } = await load();
  const items = [
    { _id: 'a', enteredUnit: 'Thùng', baseUnitSnapshot: 'PIECE', priceUnit: 'Thùng', packagingSnapshot: { packageUnit: 'Thùng', baseUnitsPerPackage: '4' } },
    { _id: 'b', enteredUnit: 'Thùng' },                                    // no snapshot (118 such RR/PO lines on Atlas)
    { _id: 'c', enteredUnit: 'PIECE', packagingSnapshot: { packageUnit: 'Thùng', baseUnitsPerPackage: '4' } },
    { _id: 'd', enteredUnit: 'PIECE', priceUnit: 'PIECE', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '4' } },
  ];
  const before = structuredClone(items);
  const result = renameItemUnits(items, 'Thùng', 'Hộp', known);

  assert.deepEqual(items, before, 'input is not mutated');
  assert.equal(result.changedLines, 3);
  assert.deepEqual(result.items[0], { ...before[0], enteredUnit: 'Hộp', priceUnit: 'Hộp', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '4' } });
  assert.deepEqual(result.items[1], { _id: 'b', enteredUnit: 'Hộp' });
  assert.equal(result.items[2].enteredUnit, 'PIECE');
  assert.equal(result.items[2].packagingSnapshot.packageUnit, 'Hộp');
  assert.deepEqual(result.items[3], before[3]);
  assert.equal(result.items[0].baseUnitSnapshot, 'PIECE', 'base unit is untouched');
  assert.deepEqual(result.manualCheck, []);
});

test('UTC-MIG-003 a snapshot code that is neither the old code nor in the catalogue is reported, not renamed', async () => {
  const { renameItemUnits } = await load();
  const items = [{ _id: 'x', enteredUnit: 'PIECE', packagingSnapshot: { packageUnit: 'BOX', baseUnitsPerPackage: '4' } }];
  const result = renameItemUnits(items, 'Thùng', 'Hộp', known);
  assert.equal(result.changedLines, 0);
  assert.equal(result.items[0].packagingSnapshot.packageUnit, 'BOX');
  assert.deepEqual(result.manualCheck, [{ itemId: 'x', packageUnit: 'BOX' }]);
  assert.deepEqual(renameItemUnits(undefined, 'Thùng', 'Hộp', known), { items: [], changedLines: 0, manualCheck: [] });
});

test('UTC-MIG-004 inventory balance portions rename packagingSnapshot.packageUnit only', async () => {
  const { renamePortionUnits } = await load();
  const portions = [
    { _id: 'p1', packagingState: 'SEALED', packagingKey: 'SKU:L1', packagingSnapshot: { packageUnit: 'Thùng', baseUnitsPerPackage: '4' }, quantityBase: '8' },
    { _id: 'p2', packagingState: 'LOOSE', packagingKey: 'LOOSE', quantityBase: '3' },
    { _id: 'p3', packagingState: 'SEALED', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '4' }, quantityBase: '4' },
  ];
  const before = structuredClone(portions);
  const result = renamePortionUnits(portions, 'Thùng', 'Hộp', known);
  assert.deepEqual(portions, before);
  assert.equal(result.changedLines, 1);
  assert.deepEqual(result.items[0], { ...before[0], packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '4' } });
  assert.deepEqual(result.items.slice(1), before.slice(1));
});

test('UTC-MIG-005 CLI rejects bad arguments before connecting to any database', async () => {
  const never = 'mongodb://invalid.example/never_connect';
  const id = new mongoose.Types.ObjectId().toString();
  const cases = [
    [[], {}, /INVALID_ARGUMENTS/],
    [['--local', '--atlas', '--from', 'Thùng', '--uom-id', id], {}, /INVALID_ARGUMENTS/],
    [['--local', '--uom-id', id], {}, /INVALID_ARGUMENTS/],                 // no --from
    [['--local', '--from', 'Thùng'], {}, /INVALID_ARGUMENTS/],              // no --uom-id
    [['--local', '--from', 'Thùng', '--uom-id', id, '--scope', 'all'], {}, /INVALID_ARGUMENTS/],   // no scope option (decision A)
    [['--local', '--from', 'Thùng', '--uom-id', id, '--force'], {}, /INVALID_ARGUMENTS/],
    [['--local', '--from', 'Thùng', '--uom-id', 'not-an-id'], {}, /INVALID_UOM_ID/],
    [['--local', '--from', 'Thùng', '--uom-id', id], { MONGODB_URI: never }, /LOCAL_URI_MUST_BE_LOOPBACK/],
    [['--atlas', '--from', 'Thùng', '--uom-id', id, '--apply'], { MONGODB_TARGET_URI: '' }, /MONGODB_TARGET_URI_REQUIRED/],
  ];
  for (const [args, env, error] of cases) {
    await assert.rejects(
      run(process.execPath, [SCRIPT, ...args], { env: { ...process.env, MONGODB_URI: never, ...env }, timeout: 20000 }),
      (failure) => error.test(String(failure.stderr)),
      `${args.join(' ')} should fail with ${error}`,
    );
  }
});

test('UTC-MIG-006 local preview, apply, idempotent re-run and catalogue guards', {
  skip: process.env.RUN_NATIVE_API_TESTS !== '1', timeout: 60000,
}, async (t) => {
  const dbName = `wmsd_test_unit_rename_${randomUUID().replaceAll('-', '')}`;
  const uri = `mongodb://127.0.0.1:${Number(process.env.MONGODB_TEST_PORT ?? 27017)}/${dbName}?replicaSet=rs0&directConnection=true`;
  const connection = await mongoose.createConnection(uri, { autoIndex: false, autoCreate: false }).asPromise();
  const reports = [];
  t.after(async () => {
    if (connection.name === dbName) await connection.dropDatabase();
    await connection.close();
    for (const report of reports) await unlink(report).catch(() => {});
  });

  const oid = () => new mongoose.Types.ObjectId();
  const boxId = oid();
  const snap = (packageUnit) => ({ packageUnit, baseUnitsPerPackage: '4' });
  const ids = { rr: oid(), po: oid(), gi: oid(), gr: oid(), bal: oid(), so: oid(), st: oid() };
  await connection.collection('uoms').insertMany([
    { _id: boxId, code: 'Hộp', name: 'Hộp', isCarton: true, isActive: true },
    { _id: oid(), code: 'PIECE', name: 'Viên', isActive: true },
  ]);
  await connection.collection('replenishment_requests').insertOne({ _id: ids.rr, version: 3, items: [
    { _id: oid(), enteredUnit: 'Thùng', baseUnitSnapshot: 'PIECE', baseUnitsPerUnit: '4' },
    { _id: oid(), enteredUnit: 'PIECE', packagingSnapshot: snap('Thùng') },
  ] });
  await connection.collection('purchase_orders').insertOne({ _id: ids.po, version: 2, items: [
    { _id: oid(), enteredUnit: 'Thùng', priceUnit: 'Thùng', packagingSnapshot: snap('Thùng') },
    { _id: oid(), enteredUnit: 'PIECE', priceUnit: 'PIECE' },
  ] });
  await connection.collection('goods_inspections').insertOne({ _id: ids.gi, version: 1, items: [{ _id: oid(), enteredUnit: 'PIECE', packagingSnapshot: snap('Thùng') }] });
  const boxLine = oid();
  await connection.collection('goods_receipts').insertOne({ _id: ids.gr, version: 1, items: [
    { _id: oid(), enteredUnit: 'Thùng', packagingSnapshot: snap('Thùng') },
    { _id: boxLine, enteredUnit: 'PIECE', packagingSnapshot: snap('BOX') },
  ] });
  await connection.collection('inventory_balances').insertOne({ _id: ids.bal, version: 7, packagingPortions: [
    { _id: oid(), packagingState: 'SEALED', packagingSnapshot: snap('Thùng'), quantityBase: '8' },
    { _id: oid(), packagingState: 'LOOSE', quantityBase: '1' },
  ] });
  await connection.collection('sales_orders').insertOne({ _id: ids.so, version: 1, items: [{ _id: oid(), enteredUnit: 'Thùng' }] });
  await connection.collection('stock_transactions').insertOne({ _id: ids.st, items: [{ enteredUnit: 'Thùng', packagingSnapshot: snap('Thùng') }] });
  const unchangedDocument = await connection.collection('purchase_orders').insertOne({ version: 5, items: [{ _id: oid(), enteredUnit: 'PIECE' }] });

  async function cli(...args) {
    const { stdout } = await run(process.execPath, [SCRIPT, '--local', '--from', 'Thùng', '--uom-id', String(boxId), ...args], {
      env: { ...process.env, MONGODB_URI: uri }, timeout: 30000,
    });
    const summary = JSON.parse(stdout);
    if (summary.report) reports.push(summary.report);
    return summary;
  }
  const doc = (name, _id) => connection.collection(name).findOne({ _id });
  const snapshotAll = async () => Object.fromEntries(await Promise.all(Object.entries({
    replenishment_requests: ids.rr, purchase_orders: ids.po, goods_inspections: ids.gi, goods_receipts: ids.gr,
    inventory_balances: ids.bal, sales_orders: ids.so, stock_transactions: ids.st,
  }).map(async ([name, _id]) => [name, await doc(name, _id)])));

  // Preview: counts per collection, the new code read from uoms by _id, nothing written.
  const before = await snapshotAll();
  const preview = await cli();
  assert.equal(preview.mode, 'PREVIEW');
  assert.equal(preview.from, 'Thùng');
  assert.equal(preview.to, 'Hộp');
  assert.deepEqual(preview.collections, {
    replenishment_requests: { documents: 1, lines: 2 },
    purchase_orders: { documents: 1, lines: 1 },
    goods_inspections: { documents: 1, lines: 1 },
    goods_receipts: { documents: 1, lines: 1 },
    inventory_balances: { documents: 1, lines: 1 },
  });
  assert.deepEqual(preview.manualCheck, [{ collection: 'goods_receipts', documentId: String(ids.gr), itemId: String(boxLine), packageUnit: 'BOX' }]);
  assert.deepEqual(await snapshotAll(), before, 'preview writes nothing');
  assert.match(preview.report, /git_doc[\\/]outputs[\\/]/);
  assert.equal(JSON.parse(await readFile(preview.report, 'utf8')).mode, 'PREVIEW');

  // Apply: codes renamed in one transaction, versions bumped on changed documents only.
  const applied = await cli('--apply');
  assert.equal(applied.mode, 'APPLIED');
  assert.deepEqual(applied.collections, preview.collections);
  const rr = await doc('replenishment_requests', ids.rr);
  assert.equal(rr.version, 4);
  assert.deepEqual(rr.items.map(item => [item.enteredUnit, item.packagingSnapshot?.packageUnit]), [['Hộp', undefined], ['PIECE', 'Hộp']]);
  const po = await doc('purchase_orders', ids.po);
  assert.equal(po.version, 3);
  assert.deepEqual([po.items[0].enteredUnit, po.items[0].priceUnit, po.items[0].packagingSnapshot.packageUnit], ['Hộp', 'Hộp', 'Hộp']);
  assert.deepEqual([po.items[1].enteredUnit, po.items[1].priceUnit], ['PIECE', 'PIECE']);
  assert.equal((await doc('goods_inspections', ids.gi)).items[0].packagingSnapshot.packageUnit, 'Hộp');
  const gr = await doc('goods_receipts', ids.gr);
  assert.deepEqual(gr.items.map(item => item.packagingSnapshot.packageUnit), ['Hộp', 'BOX'], 'BOX is reported only');
  const balance = await doc('inventory_balances', ids.bal);
  assert.equal(balance.version, 8);
  assert.equal(balance.packagingPortions[0].packagingSnapshot.packageUnit, 'Hộp');
  assert.deepEqual(await doc('sales_orders', ids.so), before.sales_orders, "other modules' documents are out of scope (decision A)");
  assert.deepEqual(await doc('stock_transactions', ids.st), before.stock_transactions, 'append-only history is never rewritten');
  assert.equal((await doc('purchase_orders', unchangedDocument.insertedId)).version, 5);
  assert.equal(JSON.parse(await readFile(applied.report, 'utf8')).mode, 'APPLIED');

  // Re-run finds nothing left in the scope.
  const again = await cli();
  assert.ok(Object.values(again.collections).every(count => count.documents === 0 && count.lines === 0), JSON.stringify(again.collections));

  // Guards that need the catalogue.
  const fail = (args, error) => assert.rejects(
    run(process.execPath, [SCRIPT, '--local', ...args], { env: { ...process.env, MONGODB_URI: uri }, timeout: 30000 }),
    (failure) => error.test(String(failure.stderr)),
  );
  await fail(['--from', 'Thùng', '--uom-id', String(oid())], /UOM_NOT_FOUND/);
  await fail(['--from', 'Hộp', '--uom-id', String(boxId)], /SAME_CODE/);
  await connection.collection('uoms').insertOne({ _id: oid(), code: 'Thùng', name: 'Thùng', isActive: false });
  await fail(['--from', 'Thùng', '--uom-id', String(boxId)], /FROM_CODE_STILL_IN_CATALOGUE/);
});
