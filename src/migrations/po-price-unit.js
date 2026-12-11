import mongoose from 'mongoose';
import { FIXED_UNITS } from '../shared/utils/units.js';
import { exact, ExactDecimal } from '../models/model-utils.js';
import { areaFactorFor } from '../shared/utils/conversions.js';
import { purchaseReceiptAmount } from '../shared/utils/purchase-pricing.js';

const MICRO = exact('0.000001');
const fields = ['priceUnit', 'priceUnitsPerBase', 'unitPurchasePrice'];
const snapshot = (line) => Object.fromEntries(fields.filter(key => Object.hasOwn(line, key)).map(key => [key, line[key]]));
const decimal128 = (value) => mongoose.Types.Decimal128.fromString(value.toFixed());
const usableCode = (value) => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 60;
function decimalFits(value, scale, integerDigits) {
  if (value == null) return false;
  try {
    const decimal = exact(value);
    return decimal.isFinite() && decimal.gte(0) &&
      decimal.lt(`1e${integerDigits}`) && decimal.decimalPlaces() <= scale;
  } catch {
    return false;
  }
}
const validPrice = (line) => usableCode(line.priceUnit) &&
  decimalFits(line.priceUnitsPerBase, 12, 12) && exact(line.priceUnitsPerBase).gt(0) &&
  decimalFits(line.unitPurchasePrice, 6, 14);
const blocked = (reason) => ({ rule: 'M6', reason });

export function planLine(line, product, units) {
  if (!decimalFits(line.qtyBase, 6, 14) || !exact(line.qtyBase).gt(0) || !decimalFits(line.lineAmount, 6, 14)) {
    return blocked('Invalid base quantity or saved line amount');
  }
  if (line.priceUnit != null || line.priceUnitsPerBase != null) {
    return validPrice(line) && units.has(line.priceUnit) ? { rule: 'M0' } : blocked('Invalid or incomplete pricing snapshot');
  }
  if (!decimalFits(line.unitPurchasePrice, 6, 14) || !decimalFits(line.baseUnitsPerUnit, 12, 12) ||
      !exact(line.baseUnitsPerUnit).gt(0)) {
    return blocked('Invalid historical price or conversion factor');
  }
  const base = units.get(line.baseUnitSnapshot);
  const unit = units.get(line.enteredUnit);
  if (!base || !unit) return blocked('Missing historical Uom');
  const f = exact(line.baseUnitsPerUnit);
  const price = exact(line.unitPurchasePrice);
  let rule, priceUnit, priceFactor, nextPrice = price;
  if (base.code === unit.code) {
    if (!f.eq(1)) return blocked('Base unit conversion is different from one');
    rule = 'M1';
    priceUnit = base.code;
    priceFactor = exact('1');
  } else if (unit.areaMm2 != null && !unit.isCarton) {
    const auto = product?.baseUnit === base.code ? areaFactorFor(unit, product, base) : null;
    rule = auto ? 'M2' : 'M5';
    priceUnit = unit.code;
    priceFactor = exact('1').div(f).toDecimalPlaces(12);
    if (auto?.eq(f)) {
      const geometric = exact(product.lengthMm).mul(exact(product.widthMm)).div(exact(unit.areaMm2));
      if (geometric.decimalPlaces() <= 12) priceFactor = geometric;
    }
  } else {
    priceUnit = base.code;
    priceFactor = exact('1');
    const quotient = price.div(f);
    nextPrice = quotient.toDecimalPlaces(6, ExactDecimal.ROUND_UP);
    rule = nextPrice.mul(f).eq(price) ? 'M3' : 'M4';
  }
  const after = { priceUnit, priceUnitsPerBase: decimal128(priceFactor), unitPurchasePrice: decimal128(nextPrice) };
  if (!validPrice(after)) return blocked('Converted pricing snapshot exceeds model precision');
  const rateDelta = nextPrice.mul(priceFactor).minus(price.div(f));
  if (!['M1', 'M3'].includes(rule) && rateDelta.abs().gt(MICRO)) {
    return blocked(`Effective base price changes by ${rateDelta.toFixed()} per unit (${rule})`);
  }
  return { rule, after, rateDelta: rateDelta.toFixed() };
}

export function checkReceiptAmount(line, after, rule, qtyBase) {
  const qty = exact(qtyBase);
  const full = qty.eq(exact(line.qtyBase));
  const before = full ? exact(line.lineAmount) :
    exact(line.unitPurchasePrice).mul(qty.div(exact(line.baseUnitsPerUnit))).toDecimalPlaces(6);
  const next = purchaseReceiptAmount({ ...line, ...after }, qty);
  const delta = next.minus(before);
  const allowed = full || rule === 'M1' || rule === 'M3' ? exact('0') :
    MICRO.mul(rule === 'M4' ? qty : ExactDecimal.max(1, qty)).toDecimalPlaces(6, ExactDecimal.ROUND_UP);
  return {
    before: before.toFixed(), after: next.toFixed(), delta: delta.toFixed(),
    ok: delta.abs().lte(allowed) && (rule !== 'M4' || delta.gte(0)),
  };
}

export async function planPoPriceUnits(models, session) {
  const { PurchaseOrder, PurchaseReceipt, Product } = models;
  const orders = await PurchaseOrder.collection.find({}, { session }).toArray();
  const products = new Map((await Product.collection.find({
    _id: { $in: orders.flatMap(order => (order.items ?? []).map(line => line.productId)) },
  }, { session, projection: { baseUnit: 1, lengthMm: 1, widthMm: 1 } }).toArray())
    .map(product => [String(product._id), product]));
  const units = new Map(FIXED_UNITS.map(unit => [unit.code, unit]));
  const receipts = await PurchaseReceipt.collection.find({ documentKind: 'PURCHASE' }, {
    session, projection: { documentNo: 1, workflowStatus: 1, 'header.purchaseOrderId': 1,
      'items.purchaseOrderItemId': 1, 'items._id': 1, 'items.qtyBase': 1 },
  }).toArray();
  const receiptsByLine = new Map();
  const ordersById = new Map(orders.map(order => [String(order._id), order]));
  const blockers = [];
  for (const receipt of receipts) {
    const poId = receipt.header?.purchaseOrderId;
    const order = ordersById.get(String(poId));
    const lineIds = new Set(order?.items?.map(line => String(line._id)));
    for (const item of receipt.items ?? []) {
      if (!lineIds.has(String(item.purchaseOrderItemId))) {
        blockers.push({ receiptNo: receipt.documentNo, lineId: item._id, reason: 'Receipt line has no resolvable PO line' });
        continue;
      }
      const key = `${poId}:${item.purchaseOrderItemId}`;
      const lines = receiptsByLine.get(key) ?? [];
      lines.push({ receiptNo: receipt.documentNo, status: receipt.workflowStatus, lineId: item._id, qtyBase: item.qtyBase });
      receiptsByLine.set(key, lines);
    }
  }
  const updates = [], differences = [];
  const groups = Object.fromEntries(['M0', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6'].map(rule => [rule, 0]));
  const byStatus = {};
  for (const order of orders) {
    byStatus[order.workflowStatus] = (byStatus[order.workflowStatus] ?? 0) + 1;
    if (!Number.isSafeInteger(order.version) || order.version < 1 || !decimalFits(order.totalAmount, 6, 14) || !order.items?.length) {
      blockers.push({ poNo: order.documentNo, reason: 'Invalid PO version, total, or empty items' });
    }
    const items = [];
    for (const [index, line] of (order.items ?? []).entries()) {
      const result = planLine(line, products.get(String(line.productId)), units);
      groups[result.rule]++;
      if (result.rule === 'M0') continue;
      if (result.rule === 'M6') {
        blockers.push({ poNo: order.documentNo, lineId: line._id, reason: result.reason });
        continue;
      }
      const entry = { index, lineId: line._id, rule: result.rule, before: snapshot(line), after: result.after,
        rateDelta: result.rateDelta };
      items.push(entry);
      const linked = receiptsByLine.get(`${order._id}:${line._id}`) ?? [];
      for (const receipt of [...linked, { qtyBase: line.qtyBase, synthetic: true }]) {
        const identified = { poNo: order.documentNo, poLineId: line._id, ...receipt, rule: result.rule };
        if (!decimalFits(receipt.qtyBase, 6, 14) || !exact(receipt.qtyBase).gt(0)) {
          blockers.push({ ...identified, reason: 'Invalid receipt base quantity' });
          continue;
        }
        const check = checkReceiptAmount(line, entry.after, entry.rule, receipt.qtyBase);
        if (check.delta !== '0') differences.push({ ...identified, ...check });
        if (!check.ok) blockers.push({ ...identified, ...check, reason: 'Receipt amount outside tolerance' });
      }
    }
    if (items.length) updates.push({ poId: order._id, poNo: order.documentNo, status: order.workflowStatus,
      version: order.version, items });
  }
  return { scannedOrders: orders.length, scannedReceipts: receipts.length, byStatus, groups, updates, blockers, differences };
}

function matchSnapshot(filter, prefix, values) {
  for (const name of fields) {
    filter[prefix + name] = Object.hasOwn(values, name)
      ? (values[name] === null ? { $type: 'null' } : values[name])
      : { $exists: false };
  }
}

export async function writePoPriceUnits(PurchaseOrder, updates, { session, rollback = false }) {
  for (const order of updates) {
    const filter = { _id: order.poId, version: order.version + Number(rollback), workflowStatus: order.status };
    const $set = { updatedAt: new Date() }, $unset = {};
    for (const item of order.items) {
      const prefix = `items.${item.index}.`;
      filter[prefix + '_id'] = item.lineId;
      matchSnapshot(filter, prefix, rollback ? item.after : item.before);
      const target = rollback ? item.before : item.after;
      for (const name of fields) {
        if (Object.hasOwn(target, name)) $set[prefix + name] = target[name];
        else $unset[prefix + name] = '';
      }
    }
    const result = await PurchaseOrder.collection.updateOne(filter, {
      $set, $inc: { version: 1 }, ...(Object.keys($unset).length && { $unset }),
    }, { session });
    if (result.matchedCount !== 1) throw new Error(`PO changed since migration planning: ${order.poNo}`);
  }
}
