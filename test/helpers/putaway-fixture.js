// Shared helpers for the putaway and capacity integration tests (phase 5, 09/12/2026).
// Starting stock comes from a purchase receipt into RECEIVING, which opens an empty PUTAWAY TO.
import assert from 'node:assert/strict';
import * as m from '../../src/models/runtime.js';
import { key, createPurchaseOrder, createLot, createDraft, receive, line, okStatus } from './phase4-fixture.js';

export const enc = (id) => encodeURIComponent(String(id));
const grOf = (res) => res.body?.data?.resultRefs?.find((ref) => ref.documentType === 'goods_receipts');
/** Product 600 x 600 x 10 mm = 3,600,000 mm³ per piece; warehouse clear height 4000 mm. BIG holds 400 pieces. */
export const PIECE_MM3 = 3_600_000;
export const BIN = { SMALL: ['600', '45'], MID: ['600', '90'], BIG: ['600', '600'] }; // 30, 60, 400 pieces

export async function storage(fx, code, [usableLengthMm, usableWidthMm], fields = {}) {
  return m.WarehouseLocation.create({ warehouseId: fx.warehouse._id, code: `${code}-${key().slice(-4)}`, locationType: 'STORAGE', usableLengthMm, usableWidthMm, ...fields });
}

/** Purchase receipt of `boxes` cartons (10 pieces each) into RECEIVING; returns the PUTAWAY TO and the receipt line. */
export async function receiveForPutaway(api, fx, { boxes = 10 } = {}) {
  const po = await createPurchaseOrder(fx, { pieces: [boxes * 10] });
  const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredQty: String(boxes) })] });
  const res = await receive(api, draft, fx.worker);
  assert.ok(okStatus(res), JSON.stringify(res.body));
  const receipt = await m.GoodsReceipt.findById(grOf(res).documentId).orFail();
  const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': receipt._id, 'header.taskKind': 'PUTAWAY' }).orFail();
  const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail();
  return { task, requirement, receipt, lineId: String(receipt.items[0]._id) };
}

export const version = async (taskId) => (await m.TransferOrder.findById(taskId).orFail()).version;
export async function confirm(api, fx, taskId, destinations, fields = {}) {
  return api('POST', `/warehouse-transfers/tasks/${enc(taskId)}/confirm`,
    { idempotencyKey: key(), expectedVersion: await version(taskId), destinations, ...fields }, fx.worker);
}
/** Receives `boxes` and puts all of them into `bin`. */
export async function stockInto(api, fx, bin, boxes) {
  const t = await receiveForPutaway(api, fx, { boxes });
  const res = await confirm(api, fx, t.task._id, [{ receiptLineId: t.lineId, locationId: String(bin._id) }]);
  assert.ok(okStatus(res), JSON.stringify(res.body));
  return t;
}

/** A second product (same size unless overridden) with its own lot, sharing the fixture's warehouse and users. */
export async function otherProduct(fx, fields = {}) {
  const product = await m.Product.create({
    sku: `SKU-${key()}`, name: 'Gạch thử B', manufacturerCode: 'TEST', categoryId: fx.product.categoryId, color: 'Grey',
    baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10', ...fields,
  });
  return { ...fx, product, lot: await createLot({ product, owner: fx.owner, piecesPerCarton: 10 }) };
}
export const otherLot = async (fx) => ({ ...fx, lot: await createLot({ product: fx.product, owner: fx.owner, piecesPerCarton: 10 }) });

export async function balancesAt(location) {
  const point = await m.StockHoldingPoint.findOne({ type: 'LOCATION', locationId: location._id });
  return point ? m.InventoryBalance.find({ holdingPointId: point._id, quantityBase: { $gt: 0 } }).lean() : [];
}
