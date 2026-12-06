import mongoose from 'mongoose';
import { WarehouseLocation, StockHoldingPoint, InventoryBalance } from '../src/models/runtime.js';
import { exact } from '../src/models/model-utils.js';

const uri = new URL(process.argv[2] ?? '');
if (uri.protocol !== 'mongodb:' || !['localhost','127.0.0.1'].includes(uri.hostname) || uri.pathname.length<=1)
  throw new Error('Supply a named localhost MongoDB database');
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);
await mongoose.connect(uri.href, {autoIndex:false,autoCreate:false});
try {
  const bins=await WarehouseLocation.find({locationType:'STORAGE'}).sort({warehouseId:1,code:1}).lean();
  const points=await StockHoldingPoint.find({locationId:{$in:bins.map(bin=>bin._id)}}).select('locationId').lean();
  const ids=new Map(points.map(p=>[String(p._id),String(p.locationId)]));
  const byLocation=new Map(), totals=new Map();
  for (const b of await InventoryBalance.find({holdingPointId:{$in:points.map(p=>p._id)},quantityBase:{$gt:0}}).lean()) {
    const id=ids.get(String(b.holdingPointId)), batch=String(b.batchId);
    if (!byLocation.has(id)) byLocation.set(id,new Map());
    const amounts=byLocation.get(id);
    amounts.set(batch,exact(amounts.get(batch)??0).plus(String(b.quantityBase)).toFixed());
  }
  for (const bin of bins) {
    const batches=byLocation.get(String(bin._id))??new Map();
    for (const [batch,qty] of batches) {
      const key=String(bin.warehouseId)+'/'+batch;
      totals.set(key,exact(totals.get(key)??0).plus(qty).toFixed());
    }
    console.log(JSON.stringify({warehouseId:bin.warehouseId,locationId:bin._id,code:bin.code,
      status:bin.rack?'MAPPED':batches.size>1?'SPLIT_BY_BATCH':batches.size?'COUNT_PALLETS':'EMPTY',
      lots:Object.fromEntries(batches)}));
  }
  console.log(JSON.stringify({totalsByWarehouseAndBatch:Object.fromEntries([...totals].sort())}));
} finally {await mongoose.disconnect();}
