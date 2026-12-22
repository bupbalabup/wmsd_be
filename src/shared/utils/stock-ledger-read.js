import { StockTransaction } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { validationError } from './ApiError.js';

// Lần ngược chuỗi reversedTransactionId để lọc ra các bút toán kho gốc vẫn còn hiệu lực (chưa bị đảo hoặc đã đảo ngược lại).
export async function activePostings(documents, session) {
  if (!documents.length) return [];
  const fields = '_id sourceId operation reversedTransactionId movements.sourceLineId movements.quantityBase movements.fromBalanceId movements.toBalanceId';
  const roots=await StockTransaction.find({sourceId:{$in:documents.map(row=>row._id)},reversedTransactionId:{$exists:false}}).select(fields).session(session).lean();
  const all=[...roots];let frontier=roots;
  while(frontier.length){
    const next=await StockTransaction.find({reversedTransactionId:{$in:frontier.map(row=>row._id)}}).select(fields).session(session).lean();
    const seen=new Set(all.map(row=>String(row._id)));
    if(next.some(row=>seen.has(String(row._id))))throw validationError('Lịch sử đảo giao dịch có vòng lặp');
    all.push(...next);frontier=next;
  }
  const byParent=new Map(all.filter(row=>row.reversedTransactionId).map(row=>[String(row.reversedTransactionId),row]));
  const active=row=>{const child=byParent.get(String(row._id));return child?1-active(child):1;};
  return roots.filter(active);
}

// Cộng dồn số lượng thực tế theo từng sourceLineId từ các bút toán còn hiệu lực do activePostings trả về.
export async function effectiveQuantities(documents, session, { direction, excludeOperations = [] } = {}) {
  const roots = await activePostings(documents, session);
  const result = new Map();
  for (const root of roots) {
    if (excludeOperations.includes(root.operation)) continue;
    for (const movement of root.movements) {
      if (direction && !movement[direction]) continue;
      const key = String(movement.sourceLineId);
      result.set(key, (result.get(key) ?? exact('0')).plus(String(movement.quantityBase)));
    }
  }
  return result;
}
