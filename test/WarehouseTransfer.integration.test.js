import test from 'node:test';
import assert from "node:assert/strict";
import * as m from "../src/models/runtime.js";
import * as transfers from "../src/modules/transfers/transfer.service.js";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { openTestDatabase, createActors } from './helpers/integration-db.js';

test("WarehouseTransfer integration", { skip: process.env.RUN_HIEUDT_ITER1 !== '1' }, async t => {
  await openTestDatabase(t, 27326, 'wireframe');

  const size = { lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' };
  const [wa, wb] = await m.Warehouse.create([{ code: 'A', name: 'Kho A', ...size }, { code: 'B', name: 'Kho B', ...size }]);
  const [owner, a, b, sales] = await createActors([
    { username: 'owner', role: 'OWNER', warehouse: wa },
    { username: 'source', role: 'WAREHOUSE', warehouse: wa },
    { username: 'destination', role: 'WAREHOUSE', warehouse: wb },
    { username: 'sales', role: 'SALES', warehouse: wa },
  ]);
  const location = (warehouse, code, locationType) => m.WarehouseLocation.create({
    warehouseId: warehouse._id, code, name: code, locationType, isPickable: locationType === 'STORAGE',
    usableLengthMm: '5000', usableWidthMm: '5000',
  });
  const source = await location(wa, 'SRC', 'STORAGE');
  const stage = await location(wa, 'STAGE', 'STAGING');
  const receiving = await location(wb, 'IN', 'RECEIVING');
  const storage = await location(wb, 'STORE', 'STORAGE');
  const quarantine = await location(wb, 'Q', 'QUARANTINE');
  await m.Uom.create({ code: 'PIECE', name: 'Viên' });
  const category = await m.Category.create({ code: 'TEST', name: 'Test' });
  const product = await m.Product.create({
    sku: 'TILE', name: 'Gạch thử', manufacturerCode: 'TEST', categoryId: category._id, color: 'White',
    baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10',
  });
  const batch = await m.ProductBatch.create({
    productId: product._id, manufacturerLot: 'LOT', identificationStatus: 'VERIFIED', piecesPerCarton: 4,
    cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
  });
  const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: source._id });
  const balance = await m.InventoryBalance.create({
    holdingPointId: point._id, batchId: batch._id, qualityStatus: 'GOOD', ownerType: 'STORE', quantityBase: '40', version: 0,
    packagingPortions: [{ packagingState: 'SEALED', sealedPackCount: 10, quantityBase: '40', createdBy: a._id,
      packagingSnapshot: { packageUnit: 'BOX', baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' } }],
  });

  const key=()=>new mongoose.Types.ObjectId().toString();

  const page={page:1,limit:20};

  const bin=()=>({idempotencyKey:key(),warehouseId:wa.id,code:'NEW',name:'New bin',areaCode:'A',locationType:'STORAGE',isActive:true,isPickable:true,usableLengthMm:'2000',usableWidthMm:'2000'});

  const denied = operation => assert.rejects(operation, { statusCode: 403 });

  const missing = operation => assert.rejects(operation, { statusCode: 404 });

  const invalid = operation => assert.rejects(operation, { statusCode: 400 });

  const noRead = () => ({ ...a.toObject(), roleId: { code: 'CUSTOM', isActive: true, permissionIds: [] } });

  let server;

  async function readApi(path) {
    if (!server) {
      process.env.JWT_SECRET = 'isolated-round1-test-secret'; // gitleaks:allow (test fixture, not a real secret)
      const { default: app } = await import('../src/app.js');
      server = app.listen(0, '127.0.0.1');
      await new Promise(resolve => server.once('listening', resolve));
    }
    const token = jwt.sign({ userId: a.id }, process.env.JWT_SECRET);
    return fetch('http://127.0.0.1:' + server.address().port + '/api' + path, {
      headers: { authorization: 'Bearer ' + token },
    });
  }
  t.after(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

  let transferId;

  const transferRequest = () => ({
    idempotencyKey: key(), sourceWarehouseId: wa.id, destinationWarehouseId: wb.id, reason: 'Round 1 transfer',
    lines: [{ productId: product.id, lotId: batch.id, enteredUnit: 'PIECE', enteredQty: '8', sourceLocations: [{ sourceBalanceId: balance.id, qtyBase: '8' }] }],
  });

  await t.test('BF04 main workflow: request, approve, dispatch, pick, receive and put away', async workflow => {
    const result=await transfers.createRequest(a,{idempotencyKey:key(),sourceWarehouseId:wa.id,destinationWarehouseId:wb.id,reason:'Round 1 transfer',lines:[{productId:product.id,lotId:batch.id,enteredUnit:'PIECE',enteredQty:'8',sourceLocations:[{sourceBalanceId:balance.id,qtyBase:'8'}]}]});
    transferId=result.id;
    const r=await m.WarehouseTransferRequest.findById(transferId);
    assert.equal(String(r.header.destinationWarehouseId),wb.id);
    assert.equal(String(r.items[0].qtyBase),'8');

    for(const actor of [a,b])assert.equal((await transfers.listTransfers(actor,page)).items[0].id,transferId);
    assert.equal((await transfers.listTransfers(sales,page)).items.length,0);

    const row=await transfers.getTransfer(a,transferId);
    assert.equal(row.items[0].sourceLocations[0].locationCode,'SRC');
    assert.equal(row.items[0].sourceLocations[0].qtyBase,'8');

    const pending = await transfers.getTransfer(owner, transferId);
    await workflow.test('UC-79 ALT Filter pending requests by completed status', async () => {
      assert.equal(pending.workflowStatus, 'PENDING_APPROVAL');
      const completedOnly = await transfers.listTransfers(a, { ...page, status: 'COMPLETED' });
      assert.equal(completedOnly.total, 0);
      assert.deepEqual(completedOnly.items, []);
    });
    await transfers.reviewRequest(owner, transferId, {
      idempotencyKey: key(), expectedVersion: pending.version, decision: 'APPROVE', reason: 'Stock available',
    });
    const approved = await transfers.getTransfer(a, transferId);
    const dispatch = await transfers.createDispatch(a, transferId, {
      idempotencyKey: key(), expectedVersion: approved.version,
      lines: [{ requestLineId: approved.items[0]._id, sourceBalanceId: balance.id, stagingLocationId: stage.id, qtyBase: '8' }],
    });
    const pick = await transfers.createRequirement(a, dispatch.id, {
      idempotencyKey: key(), expectedVersion: (await m.TransferDispatch.findById(dispatch.id)).version,
    });
    await transfers.confirmTask(a, pick.id, { idempotencyKey: key(), expectedVersion: pick.version, recipientName: 'Driver' });
    const shipped = await m.TransferDispatch.findById(dispatch.id);
    const inTransit = await transfers.getTransfer(a, transferId);
    assert.equal(inTransit.lineProgress[0].transitQtyBase, '8');
    const receipt = await transfers.receiveTransfer(b, dispatch.id, {
      idempotencyKey: key(), expectedVersion: shipped.version,
      lines: [{ dispatchLineId: String(shipped.items[0]._id), locationId: receiving.id, qtyBase: '8', qualityCode: 'GOOD' }],
    });
    const received = await m.TransferReceipt.findById(receipt.id);
    const putaway = await transfers.createRequirement(b, receipt.id, { idempotencyKey: key(), expectedVersion: received.version });
    await transfers.confirmTask(b, putaway.id, { idempotencyKey: key(), expectedVersion: putaway.version,
      destinations: [{ receiptLineId: String(received.items[0]._id), locationId: storage.id }] });
    const completed = await transfers.getTransfer(b, transferId);
    assert.equal(completed.workflowStatus, 'COMPLETED');
    assert.equal(completed.lineProgress[0].receivedGoodQtyBase, '8');
    assert.equal(completed.lineProgress[0].transitQtyBase, '0');
    const destinationPoint = await m.StockHoldingPoint.findOne({ type: 'LOCATION', locationId: storage.id }).orFail();
    const destination = await m.InventoryBalance.findOne({
      holdingPointId: destinationPoint.id, batchId: batch.id, qualityStatus: 'GOOD',
    }).orFail();
    assert.equal(String(destination.quantityBase), '8');
    assert.equal(String((await m.InventoryBalance.findById(balance.id)).quantityBase), '32');
  });

  await t.test('UC-79 AUTH List transfer requests without transfer read permission', async () => {
    await denied(transfers.listTransfers(noRead(), page));
  });

  await t.test('UC-80 ERR Open a nonexistent transfer request', async () => {
    await missing(transfers.getTransfer(a, key()));
  });

  await t.test('UC-80 AUTH Open an existing request as Sales without linked demand', async () => {
    await missing(transfers.getTransfer(sales, transferId));
  });

  await t.test('UC-81 ERR Request a transfer from A back to A', async () => {
    const before = await m.WarehouseTransferRequest.countDocuments();
    await invalid(transfers.createRequest(a, { ...transferRequest(), destinationWarehouseId: wa.id }));
    assert.equal(await m.WarehouseTransferRequest.countDocuments(), before);
  });

  await t.test('UC-81 AUTH Create a warehouse transfer request as Sales', async () => {
    const before = await m.WarehouseTransferRequest.countDocuments();
    await denied(transfers.createRequest(sales, transferRequest()));
    assert.equal(await m.WarehouseTransferRequest.countDocuments(), before);
  });

  await t.test('UC-81 ALLOC Allocate more than the requested quantity', async () => {
    const before = await m.WarehouseTransferRequest.countDocuments();
    const input = transferRequest();
    input.lines[0].sourceLocations[0].qtyBase = '12';
    await invalid(transfers.createRequest(a, input));
    assert.equal(await m.WarehouseTransferRequest.countDocuments(), before);
  });

  await t.test('UC-79 HTTP Reject invalid pagination on the transfer list', async () => {
    const response = await readApi('/warehouse-transfers?page=0');
    assert.equal(response.status, 400);
  });
});
