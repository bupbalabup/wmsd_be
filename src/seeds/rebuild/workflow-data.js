import { exact } from '../../models/model-utils.js';
import { documentCollections } from '../../models/collections.js';
import { fixtureId, demoDate, decimalValue, hash } from './data.js';

export function createDocument(data,key,kind,actor,header,status='DRAFT',day=28) {
  const document={_id:fixtureId('doc:'+key),documentNo:'DEMO2-'+key,documentKind:kind,workflowStatus:status,
    version:1,createdBy:actor,occurredAt:demoDate(day),createdAt:demoDate(day),updatedAt:demoDate(day),
    note:'Kịch bản mẫu tổng hợp, không phải giao dịch của cửa hàng.',header,items:[],sources:[]};
  data[documentCollections[kind]].push(document);
  return document;
}
export function addItem(document,key,product,batch,qty,lineKind='STANDARD',details) {
  const item={_id:fixtureId('item:'+key),lineNo:document.items.length+1,lineKind,productId:product._id,lotId:batch._id,
    enteredUnit:product.baseUnit,baseUnitSnapshot:product.baseUnit,baseUnitsPerUnit:decimalValue(1),
    enteredQty:decimalValue(qty),qtyBase:decimalValue(qty),productNameSnapshot:product.name,
    ...(details?{details}:{}),sources:[]};
  document.items.push(item);
  return item;
}
export function link(parent,source,child,target) {
  child.sources.push({_id:fixtureId('doc-link:'+parent._id+':'+child._id),documentId:parent._id,
    subjectCollection:documentCollections[parent.documentKind],relationCode:'SOURCE'});
  target.sources.push({_id:fixtureId('item-link:'+source._id+':'+target._id),documentId:parent._id,
    subjectCollection:documentCollections[parent.documentKind],itemId:source._id,relationCode:'SOURCE',linkedQty:target.qtyBase});
}
export function convertPurchasePutawayExamples(data) {
  for (const task of data.transfer_orders) {
    if (task.header.taskKind === 'PUTAWAY' && !task.header.requirementId &&
      task.sources.some(source => source.subjectCollection === 'purchase_receipts')) {
      task.header.taskKind = 'RELOCATE';
      if (task.workflowStatus === 'CONFIRMED') {
        task.header.confirmedBy ??= task.createdBy;
        task.header.confirmedAt ??= task.postedAt ?? task.occurredAt;
      }
    }
  }
}

function locationBalance(data,location,batch) {
  let point=data.stock_holding_points.find(row=>String(row.locationId)===String(location._id));
  if(!point) {
    point={_id:fixtureId('point:'+location._id),type:'LOCATION',locationId:location._id};
    data.stock_holding_points.push(point);
  }
  return pointBalance(data,point,batch);
}
function pointBalance(data,point,batch) {
  let balance=data.inventory_balances.find(row=>String(row.holdingPointId)===String(point._id)&&String(row.batchId)===String(batch._id)&&row.qualityStatus==='GOOD'&&row.ownerType==='STORE');
  if(!balance) {
    balance={_id:fixtureId('balance:'+point._id+':'+batch._id),holdingPointId:point._id,batchId:batch._id,
      qualityStatus:'GOOD',ownerType:'STORE',ownerId:null,quantityBase:decimalValue(0),version:0};
    data.inventory_balances.push(balance);
  }
  return balance;
}
function post(data,key,document,item,from,to,transaction) {
  if(!transaction) {
    transaction={_id:fixtureId('transaction:'+key),sourceType:documentCollections[document.documentKind],sourceId:document._id,
      operation:'CONFIRM',eventKey:key,requestKey:'demo2:'+key,requestHash:hash(key),performedBy:document.createdBy,
      occurredAt:document.occurredAt,recordedAt:document.occurredAt,createdAt:document.occurredAt};
    data.stock_transactions.push(transaction);
  }
  const movement={_id:fixtureId('movement:'+key+':'+item._id),transactionId:transaction._id,
    lineNo:data.stock_movements.filter(row=>String(row.transactionId)===String(transaction._id)).length+1,
    sourceLineId:item._id,quantityBase:item.qtyBase,createdAt:document.occurredAt};
  for(const [side,balance,sign] of [['from',from,-1],['to',to,1]]) {
    if(!balance) continue;
    const next=exact(balance.quantityBase).plus(exact(item.qtyBase).mul(sign));
    if(next.lt(0)) throw new Error('Negative demo stock at '+key);
    movement[side+'BalanceId']=balance._id;
    movement[side+'Before']=balance.quantityBase;
    movement[side+'After']=decimalValue(next);
    balance.quantityBase=decimalValue(next);
    balance.version++;
  }
  data.stock_movements.push(movement);
  document.stockTransactionId=transaction._id;
  document.postedBy=document.createdBy;
  document.postedAt=document.occurredAt;
  return transaction;
}
function approve(data,document,owner,permissionCode,scope) {
  const decision={_id:fixtureId('approval:'+document._id),decisionKey:'demo2-approval:'+document._id,
    subjectType:documentCollections[document.documentKind],subjectId:document._id,subjectRevision:document.version,decisionScope:scope,
    reviewedContent:{documentNo:document.documentNo,items:document.items.map(row=>({_id:row._id,quantityBase:row.qtyBase}))},
    decision:'APPROVE',reason:'Duyệt nhu cầu mẫu',itemDecisions:document.items.map(row=>({itemId:row._id,approvedQtyBase:row.qtyBase,outcome:'APPROVE'})),
    requestedBy:document.createdBy,decidedBy:owner,decidedAt:document.occurredAt,recordedAt:document.occurredAt,
    authoritySnapshot:{roleCode:'OWNER',permissionCode,warehouseIds:[]},basisRefs:[],evidenceIds:[]};
  data.approval_history.push(decision);
  return decision;
}
function requirement(data,key,source,sourceItem,task,warehouseId,purpose,actor) {
  const req=createDocument(data,'ITR-'+key,'INTERNAL_TRANSFER_REQUIREMENT',actor,
    {warehouseId,sourceDocumentId:source._id,sourceType:documentCollections[source.documentKind],taskKind:purpose},'COMPLETED');
  req.occurredAt=source.occurredAt;
  req.createdAt=source.occurredAt;
  req.updatedAt=task.occurredAt;
  const reqItem={...sourceItem,_id:fixtureId('item:ITR-'+key),lineNo:1,sources:[],lineKind:'STANDARD'};
  delete reqItem.details;
  req.items.push(reqItem);
  link(source,sourceItem,req,reqItem);
  link(req,reqItem,task,task.items[0]);
  task.header.requirementId=req._id;
  task.header.confirmedBy=actor;
  task.header.confirmedAt=task.occurredAt;
  return req;
}

// 12/12/2026: the inter-warehouse transfer examples were removed with BF04; only the BF03 same-warehouse relocation remains.
export function addRelocationExample(context) {
  const {data,actor}=context;
  const sourceActor=actor('WAREHOUSE');
  const sourceWarehouse=data.warehouses.find(row=>row.code==='WH01');
  const sourceLocation=data.warehouse_locations.find(row=>String(row.warehouseId)===String(sourceWarehouse._id)&&row.locationType==='STORAGE');
  const product=data.products[0],batch=data.product_batches.find(row=>String(row.productId)===String(product._id)&&row.identificationStatus==='VERIFIED');
  const sourceBalance=locationBalance(data,sourceLocation,batch);
  // BF03 has only a creator-owned TO and its confirmation, between two bins in WH01.
  const otherLocation={...sourceLocation,_id:fixtureId('location:relocate'),code:'WH01-STORAGE-B',name:'Ô lưu trữ B (mẫu)'};
  data.warehouse_locations.push(otherLocation);
  const otherBalance=locationBalance(data,otherLocation,batch);
  const relocation=createDocument(data,'RELOCATE','TO',sourceActor,
    {warehouseId:sourceWarehouse._id,taskKind:'RELOCATE',assignedTo:sourceActor,confirmedBy:sourceActor,confirmedAt:demoDate(30)},'CONFIRMED',30);
  const moved=addItem(relocation,'relocate',product,batch,'8','WAREHOUSE_TASK',
    {fromLocationId:sourceLocation._id,toLocationId:otherLocation._id,qualityCode:'GOOD',sourceBalanceId:sourceBalance._id});
  post(data,'relocate',relocation,moved,sourceBalance,otherBalance);
}

export function addStorageExamples(context,actor) {
  const {data,byId}=context;
  for(const balance of data.inventory_balances) {
    if(exact(balance.quantityBase).isZero()) continue;
    const point=byId('stock_holding_points',balance.holdingPointId);
    if(point.type!=='LOCATION') continue;
    const warehouseId=byId('warehouse_locations',point.locationId).warehouseId;
    const staff=data.users.find(user=>user.warehouseIds.some(id=>String(id)===String(warehouseId))&&byId('roles',user.roleId).code==='WAREHOUSE');
    actor=staff._id;
    const stack={_id:fixtureId('stack:'+balance._id),locationId:point.locationId,code:'DEMO-STACK-'+(data.storage_stacks.length+1),
      occupiedLengthMm:700,occupiedWidthMm:700,occupiedHeightMm:1200,volumeMethod:'MEASURED',isCleared:false,
      measurementNote:'Kích thước giả lập của cụm hàng lẻ',createdBy:actor,version:1};
    data.storage_stacks.push(stack);
    data.storage_stack_items.push({_id:fixtureId('stack-item:'+balance._id),stackId:stack._id,balanceId:balance._id,
      packagingState:'LOOSE',packagingKey:'LOOSE',quantityBase:balance.quantityBase,createdBy:actor,version:1});
  }
}
