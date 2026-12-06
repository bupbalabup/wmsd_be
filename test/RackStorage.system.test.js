import assert from 'node:assert/strict';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import * as m from '../src/models/runtime.js';
import { openTestDatabase, createActors } from './helpers/integration-db.js';
import { startSystemApi } from './helpers/system-api.js';

test('BF03 rack slot exceptions through HTTP', {skip:process.env.RUN_WAREHOUSE_SYSTEM_TESTS !== '1'}, async t=>{
  await openTestDatabase(t,27326,'wireframe');
  const warehouse=await m.Warehouse.create({code:'W',name:'Kho',lengthMm:10000,widthMm:10000,clearHeightMm:4000});
  const password=randomUUID(), passwordHash=await bcrypt.hash(password,4);
  const [actor]=await createActors([{username:'worker',role:'WAREHOUSE',warehouse,passwordHash}]);
  await m.Uom.create({code:'PIECE',name:'Viên'});
  const category=await m.Category.create({code:'T',name:'Gạch'});
  const product=await m.Product.create({sku:'T1',name:'Gạch',manufacturerCode:'G',categoryId:category.id,color:'Đỏ',baseUnit:'PIECE',wholeBaseUnits:true,lengthMm:'600',widthMm:'600',heightMm:'10'});
  const bin=(code,type='STORAGE')=>m.WarehouseLocation.create({warehouseId:warehouse.id,code,name:code,locationType:type,isPickable:type==='STORAGE',usableLengthMm:1400,usableWidthMm:1400,
    ...(type==='STORAGE'&&{rack:{code,level:1,bay:1,heightMm:1200,liftMm:150}})});
  const dest=await bin('DST'), other=await bin('EMPTY');
  const lots=[];
  for(const code of ['LOT-A','LOT-B'])lots.push(await m.ProductBatch.create({productId:product.id,manufacturerLot:code,identificationStatus:'VERIFIED',piecesPerCarton:4,cartonLengthMm:'600',cartonWidthMm:'600',cartonHeightMm:'50'}));
  const login=await startSystemApi(t), user=await login('worker',password);
  const actual={lengthMm:'1200',widthMm:'1200',heightMm:'1050'};
  async function order(code,lot,to){
    const from=await bin(code,'RECEIVING'), point=await m.StockHoldingPoint.create({type:'LOCATION',locationId:from.id});
    const balance=await m.InventoryBalance.create({holdingPointId:point.id,batchId:lot.id,qualityStatus:'GOOD',ownerType:'STORE',quantityBase:'4',version:0,packagingPortions:[
      {packagingState:'SEALED',sealedPackCount:1,quantityBase:'4',createdBy:actor.id,packagingSnapshot:{packageUnit:'BOX',baseUnitsPerPackage:'4',outerLengthMm:'600',outerWidthMm:'600',outerHeightMm:'50'}}]});
    const result=await user.post('/location-movements',{warehouseId:warehouse.id,reason:'Cất hàng',lines:[{sourceBalanceId:balance.id,sourceBalanceVersion:0,toLocationId:to.id,enteredUnit:'PIECE',enteredQty:'4'}]});
    const path='/location-movements/'+encodeURIComponent(result.id), doc=await user.get(path);
    return {from,path,confirm:(size=actual,key=randomUUID(),acceptedRackFit)=>user.post(path+'/confirm',{idempotencyKey:key,acceptedRackFit,expectedVersion:doc.version,lines:[{lineId:doc.items[0]._id,actualQtyBase:'4',measuredLoad:size}]})};
  }
  await t.test('concurrent same-lot loads: exactly one wins and retry preserves the posting',async()=>{
    const a=await order('A',lots[0],dest), b=await order('B',lots[0],dest);
    const key=randomUUID(), results=await Promise.allSettled([a.confirm(actual,key),b.confirm(actual,key+'b')]);
    assert.equal(results.filter(row=>row.status==='fulfilled').length,1);
    assert.match(results.find(row=>row.status==='rejected').reason.message,/Ô đã chứa/);
    const winner=results[0].status==='fulfilled'?a:b, loser=winner===a?b:a;
    assert.deepEqual((await user.get('/warehouse-locations/'+winner.from.id)).stock,[]);
    assert.equal((await user.get('/warehouse-locations/'+loser.from.id)).stock[0].quantityBase,'4');
    await winner.confirm(actual,winner===a?key:key+'b');
    assert.equal((await user.get(winner.path)).transactions.length,1);
  });
  await t.test('other lot cannot displace the first load',async()=>{
    const action=await order('C',lots[1],dest);
    await assert.rejects(action.confirm(),/Ô đã chứa/);
    assert.equal((await user.get('/warehouse-locations/'+dest.id)).stock[0].batch,'LOT-A');
  });
  await t.test('one mm above clearance rolls back and corrected measurement succeeds',async()=>{
    const action=await order('D',lots[1],other);
    await assert.rejects(action.confirm({...actual,heightMm:'1051'}),/khoảng nâng/);
    assert.deepEqual((await user.get('/warehouse-locations/'+other.id)).stock,[]);
    await action.confirm();
    assert.equal((await user.get('/warehouse-locations/'+other.id)).stock[0].quantityBase,'4');
  });
  await t.test('worker reviews oversized pallet then confirms once for this slot', async () => {
    const slot = await bin('SMALL');
    const action = await order('E', lots[0], slot);
    const load = {...actual, widthMm:'1450'};
    let token;
    await assert.rejects(action.confirm(load), error => {
      assert.equal(error.data.code, 'RACK_FIT_WARNING');
      token = error.data.details.token;
      return true;
    });
    assert.deepEqual((await user.get('/warehouse-locations/'+slot.id)).stock, []);
    await assert.rejects(action.confirm({...load,widthMm:'1500'},randomUUID(),token), /1500/);
    const key = randomUUID();
    await action.confirm(load,key,token);
    await action.confirm(load,key,token);
    assert.equal((await user.get(action.path)).transactions.length,1);
    assert.equal((await user.get('/warehouse-locations/'+slot.id)).stock[0].quantityBase,'4');
  });

});
