import { InventoryBalance, StockTransaction, PurchaseOrder, ReplenishmentRequest, PurchaseReceipt, Uom } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { withinApproved } from '../../shared/utils/conversions.js';
import { purchaseOrderQuantities } from '../purchase-orders/purchase-order.service.js';
// Read-only diagnostics use the same native records as the application.
export async function reconcilePurchasing(session=null){
  const issues=[],balances=await InventoryBalance.find().session(session),transactions=await StockTransaction.find().session(session);
  const ledger=new Map(balances.map(b=>[String(b._id),exact('0')]));let movements=0;
  for(const transaction of transactions)for(const movement of transaction.movements){movements++;for(const [key,sign]of [['fromBalanceId',-1],['toBalanceId',1]]){if(!movement[key])continue;const id=String(movement[key]);if(!ledger.has(id)){issues.push({code:'MISSING_BALANCE',balanceId:id});continue;}ledger.set(id,ledger.get(id).plus(exact(movement.quantityBase).mul(sign)));}}
  for(const balance of balances){if(!ledger.get(String(balance._id)).eq(String(balance.quantityBase)))issues.push({code:'LEDGER_BALANCE',balanceId:String(balance._id)});if(!balance.packagingPortions.reduce((n,p)=>n.plus(String(p.quantityBase)),exact('0')).eq(String(balance.quantityBase)))issues.push({code:'PACKAGING_BALANCE',balanceId:String(balance._id)});}
  const orders=await PurchaseOrder.find().session(session);
  const cartonUnits = new Set(await Uom.distinct('code', { isCarton: true }).session(session));
  const rrCache = new Map();
  const lineGroups = new Map();
  for(const po of orders){
    if(po.workflowStatus==='CANCELLED')continue;
    const rrKey = String(po.replenishmentRequestId ?? '');
    let request = rrCache.get(rrKey);
    if(request===undefined){request=po.replenishmentRequestId?await ReplenishmentRequest.findById(po.replenishmentRequestId).session(session):null;rrCache.set(rrKey,request);}
    for (const item of po.items) {
      const rrLineId = item.requestItemId ?? item.sources?.find(link => link.subjectCollection === 'replenishment_requests')?.itemId;
      const id = String(rrLineId ?? '');
      const source = request?.items.id(id);
      if (!source) {
        issues.push({ code: 'RR_ALLOWANCE', poId: String(po._id), lineId: id });
        continue;
      }
      const groupKey = `${rrKey}:${id}`;
      const entries = lineGroups.get(groupKey) ?? { source, entries: [] };
      entries.entries.push({ po, item });
      lineGroups.set(groupKey, entries);
    }
    for(const q of await purchaseOrderQuantities(po,session))if(exact(q.outstandingQtyBase).lt(0)||exact(q.acceptanceHeadroomQtyBase).lt(0))issues.push({code:'PO_ALLOWANCE',poId:String(po._id),lineId:q.lineId});
  }
  for (const { source, entries } of lineGroups.values()) {
    const approved = exact(source.approvedQtyBase ?? '0');
    const total = entries.reduce((sum, { item }) => sum.plus(String(item.qtyBase)), exact('0'));
    if (total.lte(approved)) continue;
    const maxCartonRounding = entries.reduce((best, { item }) => {
      if (!cartonUnits.has(item.enteredUnit) || !exact(item.enteredQty).isInteger()) return best;
      const factor = exact(String(item.baseUnitsPerUnit ?? '0'));
      return factor.gt(best) ? factor : best;
    }, exact('0'));
    if (maxCartonRounding.lte(0) || !total.minus(maxCartonRounding).lt(approved)) {
      for (const { po, item } of entries) {
        const rrLineId = item.requestItemId ?? item.sources?.find(link => link.subjectCollection === 'replenishment_requests')?.itemId;
        issues.push({ code: 'RR_ALLOWANCE', poId: String(po._id), lineId: String(rrLineId ?? '') });
      }
    }
  }
  const receipts = await PurchaseReceipt.countDocuments({ workflowStatus: 'POSTED' }).session(session);
  return {ok:!issues.length,checked:{balances:balances.length,movements,purchaseOrders:orders.length,receipts},issues};
}
