import { PERMISSION_CATALOGUE,ROLE_PERMISSIONS } from '../data/permissions.data.js';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { buildHistoricalSource } from './historical-source.js';
import { transformSnapshot } from '../../migrations/rebuild/transform.js';
import { exact } from '../../models/model-utils.js';
import { documentCollections } from '../../models/collections.js';
import { upgradeSupportingData } from './support-data.js';
import { addTransferExamples, addInvoiceExample, addStorageExamples, convertPurchasePutawayExamples } from './workflow-data.js';
import { splitCompletedSale, addOperationalExamples, addHandoverExamples } from './scenarios.js';
import { buildTileShopScenario } from './tile-shop.js';
import { consolidateData } from '../../models/consolidation.js';
import { addTileCategories } from './categories.js';
import { planConversionBackfill } from '../../migrations/conversions.js';

const FIXTURE_ID_NAMESPACE = 'wmsd-tile-shop-20261109-v10';
export const SEED_VERSION = 'wmsd-tile-shop-20261119-v12';
export const hash = value => createHash('sha256').update(value).digest('hex');
export const fixtureId = key => new mongoose.Types.ObjectId(hash(FIXTURE_ID_NAMESPACE + ':' + key).slice(0,24));
export const demoDate = (day, hour = 8) => new Date(Date.UTC(2026,9,day,hour));
export const decimalValue = value => mongoose.Types.Decimal128.fromString(String(value));
// Real local PNG bytes. These are synthetic evidence for exercising file metadata.
export const demoPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aY9sAAAAASUVORK5CYII=', 'base64');

// Human-readable seed text is Vietnamese and carries no "demo"/"test" markers (user decision 25/11/2026).
// Codes and idempotency keys (no spaces, e.g. "demo:posting:gr:p") are left unchanged.
// Reference numbers shown on screens (delivery note, receipt, supplier agreement, required tone).
const DEMO_REFERENCES = { 'DELIVERY-DEMO': 'PGH-NCC-0001', 'RECEIPT-DEMO': 'BN-0001', 'AGREEMENT-DEMO': 'TT-NCC-0001', 'T-NO-SUPPLY-DEMO': 'T-HET-HANG' };
const DEMO_FILE_NAMES = { 'demo-evidence.png': 'anh-chung-tu.png', 'demo-pod.png': 'anh-giao-hang.png' };
const TEXT_FIELD = /^(note|reason|reasonNote|triggerReason|quantityAdjustmentReason|description|title|message|address|deliveryAddress|comment|summary|resolutionNote|decisionNote)$/;
export function vietnameseText(value) {
  return value
    .replace(/s*((demo|thử nghiệm))/gi, '')
    .replace(/(theo kế hoạch|yêu cầu|hàng|hỏng|kiểm kê|giao hàng) demo/gi, '$1')
    .replace(/^Thao tác demo$/i, 'Thao tác mẫu')
    .replace(/demo/gi, '')
    .replace(/ {2,}/g, ' ').replace(/ ([.,;])/g, '$1').trim();
}
function vietnameseDemoText(data) {
  const visit = (value) => {
    if (!value || typeof value !== 'object' || value._bsontype || value instanceof Date || Buffer.isBuffer(value)) return;
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === 'string') {
        if (TEXT_FIELD.test(key) && / /.test(child)) value[key] = vietnameseText(child);
        else if (key === 'originalName' && DEMO_FILE_NAMES[child]) value[key] = DEMO_FILE_NAMES[child];
        else if (DEMO_REFERENCES[child]) value[key] = DEMO_REFERENCES[child];
      } else if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  for (const rows of Object.values(data)) if (Array.isArray(rows)) rows.forEach(visit);
}

export function dataContext(data) {
  const documents = new Map(), items = new Map(), itemParents = new Map();
  const addDocument = (document, collection) => {
    documents.set(String(document._id), { document, collection });
    for (const item of document.items || []) { items.set(String(item._id),item); itemParents.set(String(item._id),document); }
    for (const handover of document.handovers || []) addDocument(handover,collection);
  };
  for (const [collection,rows] of Object.entries(data)) for (const row of rows) if (row.documentKind) addDocument(row,collection);
  function byId(collection,id) {
    const row = data[collection].find(value => String(value._id) === String(id));
    if (!row) throw new Error('Missing demo ' + collection + ' ' + id);
    return row;
  }
  function document(id) {
    const row = documents.get(String(id));
    if (!row) throw new Error('Missing demo document ' + id);
    return row.document;
  }
  function sourceRef(itemId) {
    const parent = itemParents.get(String(itemId));
    if (!parent) throw new Error('Missing demo source item ' + itemId);
    return { documentType: documentCollections[parent.documentKind], documentId:parent._id, itemId, revision:parent.version };
  }
  function ancestor(itemId, kind) {
    const visited = new Set();
    const pending = [itemId];
    while (pending.length) {
      const current = pending.shift();
      if (visited.has(String(current))) continue;
      visited.add(String(current));
      const parent = itemParents.get(String(current));
      if (parent?.documentKind === kind) return { document:parent, item:items.get(String(current)) };
      for (const source of items.get(String(current))?.sources || []) pending.push(source.itemId);
    }
    return null;
  }
  return { data, documents, items, itemParents, byId, document, sourceRef, ancestor };
}

export async function buildReviewedDemo({ consolidate = true } = {}) {
  const source = buildHistoricalSource();
  for (const unit of source.uoms ?? []) if (unit.name === 'Thùng') unit.name = 'Hộp';
  const data = transformSnapshot(source).target;
  for (const rows of Object.values(data)) for (const row of rows) {
    row.createdAt ??= row.occurredAt ?? row.postedAt ?? demoDate(1);
    row.updatedAt ??= row.createdAt;
  }
  for(const permission of PERMISSION_CATALOGUE)if(!data.permissions.some(p=>p.code===permission.code))data.permissions.push({_id:fixtureId('permission:'+permission.code),code:permission.code,name:permission.description,description:permission.description,isActive:true,createdAt:demoDate(1),updatedAt:demoDate(1)});
  for(const role of data.roles)if(ROLE_PERMISSIONS[role.code])for(const permission of data.permissions)if(ROLE_PERMISSIONS[role.code].includes(permission.code)&&!role.permissionIds.some(id=>String(id)===String(permission._id)))role.permissionIds.push(permission._id);
  // The legacy fixtures still grant this permission even though the current Warehouse default omits it.
  const salesOrderRead = data.permissions.find(permission => permission.code === 'sales_order:read');
  const warehouseRole = data.roles.find(role => role.code === 'WAREHOUSE');
  if (salesOrderRead && warehouseRole) {
    warehouseRole.permissionIds = warehouseRole.permissionIds.filter(id => String(id) !== String(salesOrderRead._id));
  }
  const context = dataContext(data);
  const actor = roleCode => {
    const role = data.roles.find(row => row.code === roleCode);
    return data.users.find(row => String(row.roleId) === String(role._id))._id;
  };
  context.actor = actor;
  const owner = actor('OWNER'), warehouse = actor('WAREHOUSE'), accountant = actor('ACCOUNTANT');
  for (const row of data.products) { row.manufacturerCode='NM-TANTHUONG'; row.material='Gạch porcelain'; }
  data.customers.forEach((row,index) => { row.phone='09000000' + String(index+1).padStart(2,'0'); });
  data.warehouses.forEach(row => {
    Object.assign(row,{lengthMm:30000,widthMm:20000,clearHeightMm:6000,description:'Kho gạch có kệ lưu trữ theo dãy'});
  });
  data.warehouse_locations.forEach(row => Object.assign(row,{ usableLengthMm:5000,usableWidthMm:5000,usableHeightMm:3000 }));
  for (const {document} of context.documents.values()) {
    document.header ??= {};
    // No "sample data" note on documents: it showed on every list and detail screen (25/11/2026).
    delete document.note;
    document.createdAt=document.occurredAt ?? demoDate(10);
    document.updatedAt=document.createdAt;
    const transactions=data.stock_transactions.filter(row => String(row.sourceId)===String(document._id));
    if(transactions.length) {
      document.stockTransactionId=transactions[0]._id;
      document.postedBy=transactions[0].performedBy;
      document.postedAt=transactions[0].occurredAt;
    }
    for (const row of document.items || []) {
      row.createdAt=document.createdAt;
      row.updatedAt=document.createdAt;
      row.packagingSnapshot={packageUnit:'Hộp',baseUnitsPerPackage:decimalValue(String(row.productId)===String(data.products[0]._id)?'4':'8'),outerLengthMm:620,outerWidthMm:620,outerHeightMm:50};
    }
  }
  for (const po of data.purchase_orders) {
    delete po.header.supplierConfirmation;
    po.currency='VND';
    po.header.orderDate=demoDate(9);
    po.header.issuedAt=demoDate(9);
    po.header.approvedRequestRevision=1;
    const supplier=context.byId('suppliers',po.header.supplierId);
    po.header.supplierSnapshot={code:supplier.code,name:supplier.name};
    for (const row of po.items) {
      row.priceUnit=row.baseUnitSnapshot;
      row.priceUnitsPerBase=decimalValue(1);
      row.unitPurchasePrice=decimalValue('35000');
      row.lineAmount=decimalValue(exact(row.qtyBase).mul('35000').toDecimalPlaces(6));
      row.requestItemId=row.sources.find(link => link.subjectCollection==='replenishment_requests')?.itemId;
    }
    po.totalAmount=decimalValue(po.items.reduce((sum,row)=>sum.plus(String(row.lineAmount)),exact(0)));
  }
  for (const so of data.sales_orders) {
    so.currencyCode='VND';
    for (const row of so.items) {
      row.unitSellingPrice=decimalValue('50000');
      row.priceRevision=1;
      row.lineAmount=decimalValue(exact(row.enteredQty).mul('50000'));
    }
    so.orderAmount=decimalValue(so.items.reduce((sum,row)=>sum.plus(String(row.lineAmount)),exact(0)));
  }
  for (const issue of data.sales_goods_issues) {
    issue.header.issuedAt=issue.occurredAt;
    issue.header.issuedBy=issue.createdBy;
    for (const row of issue.items) {
      const original=context.ancestor(row._id,'SALES_ORDER');
      row.salesOrderItemId=original.item._id;
      row.salePriceSnapshot={saleUnit:original.item.enteredUnit,baseUnitsPerSaleUnit:original.item.baseUnitsPerUnit,
        unitSellingPrice:original.item.unitSellingPrice,salesOrderRevision:1};
    }
  }
  for (const {document} of context.documents.values()) {
    for (const handover of document.handovers || []) {
      handover.header.vehiclePlate ??= '29A-123.45';
    }
    if(document.documentKind==='OPENING') {
      const movement=data.stock_movements.find(row => String(row.transactionId)===String(document.stockTransactionId));
      const balance=context.byId('inventory_balances',movement.toBalanceId);
      const point=context.byId('stock_holding_points',balance.holdingPointId);
      const location=context.byId('warehouse_locations',point.locationId);
      Object.assign(document.header,{warehouseId:location.warehouseId,cutoverKey:'demo-opening:'+location.warehouseId,
        openingAt:demoDate(2),coveredLocationIds:[location._id],sourceDescription:'Tồn đầu kỳ giả lập',
        preparedBy:document.createdBy,preparedAt:demoDate(1),verifiedBy:owner,verifiedAt:demoDate(2),verifiedVersion:1});
    }
    if(document.documentKind==='DEFECT_CASE') Object.assign(document.header,{
      reportedBy:document.createdBy,recordedAt:document.occurredAt,
    });
  }
  await upgradeSupportingData(context);
  addTransferExamples(context);
  splitCompletedSale(data);
  addOperationalExamples(data);
  addHandoverExamples(data);
  addInvoiceExample(context);
  addStorageExamples(dataContext(data),warehouse);
  buildTileShopScenario(data);
  const categorized=addTileCategories(data);
  const areaCode='Mét vuông';
  const codes=new Set(['Viên','Hộp',areaCode,...categorized.products.map(p=>p.baseUnit)]);
  for(const rows of Object.values(categorized))for(const row of rows)for(const item of row.items||[])if(item.enteredUnit)codes.add(item.enteredUnit);
  categorized.uoms=[...codes].map(code=>({
    // Keep the existing area UOM ID so conversion references stay valid.
    _id:fixtureId('uom:'+(code===areaCode?'M2':code==='Hộp'?'Thùng':code)),code,name:code,
    isActive:true,isCarton:code==='Hộp',areaMm2:code===areaCode?decimalValue('1000000'):null,createdAt:demoDate(1),updatedAt:demoDate(1),
  }));
  for(const supplier of categorized.suppliers){if(supplier.status!=='ACTIVE')supplier.status='SUSPENDED';}
  convertPurchasePutawayExamples(categorized);
  // customer_return:approve_exception: legacy fixture code, no longer in the catalogue or checked anywhere.
  const retiredIds = new Set(categorized.permissions.filter(p => p.code.startsWith('putaway_task:') || p.code === 'customer_return:approve_exception').map(p => String(p._id)));
  categorized.permissions = categorized.permissions.filter(p => !retiredIds.has(String(p._id)));
  for (const role of categorized.roles) role.permissionIds = role.permissionIds.filter(id => !retiredIds.has(String(id)));

  if (!consolidate) return categorized;
  const result = consolidateData(categorized);
  result.delivery_schedules = [];
  const kinds = { purchase_receipts: 'PURCHASE', customer_return_receipts: 'CUSTOMER_RETURN',
    failed_delivery_receipts: 'FAILED_DELIVERY', transfer_receipts: 'TRANSFER' };
  result.goods_receipts = [];
  for (const [collection, kind] of Object.entries(kinds)) {
    for (const receipt of result[collection] ?? []) {
      receipt.documentKind = kind;
      result.goods_receipts.push(receipt);
    }
    delete result[collection];
  }
  // Historical demo receipts predate the source-specific header fields. Resolve
  // their existing document chain rather than creating replacement IDs.
  const same = (a, b) => a != null && b != null && String(a) === String(b);
  const byId = collection => new Map((result[collection] ?? []).map(row => [String(row._id), row]));
  const inspections = byId('goods_inspections');
  const arrivals = byId('goods_arrivals');
  const purchaseOrders = byId('purchase_orders');
  const custody = byId('custody_receipts');
  for (const receipt of result.goods_receipts) {
    const inspection = inspections.get(String(receipt.sources?.[0]?.documentId));
    const source = inspection?.sources?.[0];
    if (receipt.documentKind === 'PURCHASE') {
      const arrival = arrivals.get(String(source?.documentId));
      const po = purchaseOrders.get(String(arrival?.sources?.[0]?.documentId));
      receipt.header.arrivalId = arrival?._id;
      receipt.header.purchaseOrderId = arrival?.sources?.[0]?.documentId;
      receipt.header.supplierId = arrival?.header?.supplierId;
      receipt.header.receivedAt = receipt.postedAt;
      for (const item of receipt.items ?? []) {
        const inspItemId = item.sources?.find(s => s.subjectCollection === 'goods_inspections')?.itemId;
        const inspItem = inspection?.items?.find(row => same(row._id, inspItemId)) ?? inspection?.items?.find(row => same(row.productId, item.productId));
        const arrItemId = inspItem?.sources?.find(s => s.subjectCollection === 'goods_arrivals')?.itemId;
        const arrItem = arrival?.items?.find(row => same(row._id, arrItemId)) ?? arrival?.items?.find(row => same(row.productId, item.productId));
        const poItemId = arrItem?.sources?.find(s => s.subjectCollection === 'purchase_orders')?.itemId;
        const matchedPoItems = po?.items?.filter(row => (poItemId ? same(row._id, poItemId) : same(row.productId, item.productId))) ?? [];
        if (matchedPoItems.length === 1) item.purchaseOrderItemId ??= matchedPoItems[0]._id;
        if (arrItem) item.arrivalItemId ??= arrItem._id;
        if (inspection) item.inspectionId ??= inspection._id;
        if (inspItem) item.inspectionResultId ??= inspItem._id;
      }
    } else if (receipt.documentKind === 'CUSTOMER_RETURN') {
      const custodyReceipt = custody.get(String(source?.documentId));
      receipt.header.returnId = custodyReceipt?.sources?.[0]?.documentId;
      receipt.header.receivedAt = receipt.postedAt;
    } else if (receipt.documentKind === 'FAILED_DELIVERY') {
      receipt.header.failedDeliveryId = source?.documentId;
      receipt.header.receivedAt = receipt.postedAt;
      receipt.header.receivedBy = receipt.postedBy;
    }
  }
  const oldCollections = new Set(Object.keys(kinds));
  const rewrite = value => {
    if (!value || typeof value !== 'object' || value._bsontype || value instanceof Date) return;
    for (const [key, child] of Object.entries(value)) {
      if (['subjectCollection', 'documentType', 'sourceType', 'ownerDocumentType', 'subjectType', 'entityType'].includes(key) && oldCollections.has(child)) value[key] = 'goods_receipts';
      else if (Array.isArray(child)) child.forEach(rewrite);
      else rewrite(child);
    }
  };
  for (const rows of Object.values(result)) rows.forEach(rewrite);
  const conversionPlan = planConversionBackfill({
    products: result.products, batches: result.product_batches, uoms: result.uoms,
  });
  result.conversions = conversionPlan.candidates.map(row => ({
    ...row,
    _id: fixtureId(`conversion:${row.productId}:${row.productBatchId}:${row.uomId}`),
    basePerUnit: mongoose.Types.Decimal128.fromString(row.basePerUnit),
    createdAt: demoDate(1), updatedAt: demoDate(1),
  }));
  // Recurring stocktake plans have no historical source; the collection starts empty (22 Nov 2026).
  result.stocktake_plans = [];
  // System administration collections start empty; the API catalogue is filled by its sync action (23 Nov 2026).
  result.app_settings = [];
  result.api_endpoints = [];
  result.error_logs = [];
  vietnameseDemoText(result);
  return result;
}
