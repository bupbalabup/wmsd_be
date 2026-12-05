import test from 'node:test';
import assert from 'node:assert/strict';
import { rackLoadSize, checkBinCapacity } from '../src/models/capacity.js';

test('Warehouse Location | rackLoadSize | eight cartons occupy two layers including the base',()=>{
  const batch={piecesPerCarton:4,stacking:{cartonsPerLayer:4,maxLayers:2,baseHeightMm:150,layerHeightMm:450,lengthMm:1200,widthMm:1200}};
  assert.deepEqual(rackLoadSize(batch,'32'),{lengthMm:'1200',widthMm:'1200',heightMm:'1050'});
});
test('Warehouse Location | rackLoadSize | ninth carton exceeds fixed pallet capacity',()=>{
  const batch={piecesPerCarton:4,stacking:{cartonsPerLayer:4,maxLayers:2}};
  assert.throws(()=>rackLoadSize(batch,'36'),/Số thùng/);
});
for(const [name,height,width,expected] of [['exact fit',1200,1400,true],['one mm short',1199,1400,false],['load too wide',1200,1199,false]]){
  test('Warehouse Location | checkBinCapacity | '+name,()=>{
    const balance={holdingPointId:'p',batchId:'lot',quantityBase:'1',packagingPortions:[{packagingState:'LOOSE',quantityBase:'1',measuredVolumeMm3:'100'}],
      measuredLoad:{lengthMm:'1200',widthMm:'1200',heightMm:'1050'}};
    const data={inventory_balances:[balance],stock_holding_points:[{_id:'p',type:'LOCATION',locationId:'bin'}],
      warehouses:[{_id:'w',clearHeightMm:'5000'}],warehouse_locations:[{_id:'bin',warehouseId:'w',usableLengthMm:1400,usableWidthMm:width,rack:{heightMm:height,liftMm:150}}],
      product_batches:[{_id:'lot'}]};
    if(expected) assert.equal(checkBinCapacity(data).get('bin').toFixed(),'100');
    else assert.throws(()=>checkBinCapacity(data),/khoảng nâng/);
  });
}
