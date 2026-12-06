import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import * as m from '../../src/models/runtime.js';

// Optional UI evidence from a real login against the same isolated BF03 database.
export async function verifyRackScene({ warehouse, source, destination, password, api }) {
  const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE));
  const frontend = resolve(process.env.WMS_FRONTEND);
  const port = 18476;
  const url = 'http://127.0.0.1:' + port;
  const layout = { points:[{x:0,y:0},{x:7,y:0},{x:7,y:5},{x:0,y:5}], height:3, doors:[],
    functions:[{id:'storage',name:'Lưu trữ'}], zones:[{id:'storage-zone',name:'Kệ gạch',functionId:'storage',color:'#7391ab',
      x:0.5,y:0.5,width:6,length:4,rotation:0,slots:[source,destination].map((loc,i)=>({
        id:'bay-'+i,name:loc.code,x:0.5+i*2,y:1,width:1.4,length:1.4,locationId:loc.id,
      }))}] };
  await m.Warehouse.updateOne({_id:warehouse._id},{$set:{layout3d:layout}});
  await m.WarehouseLocation.create({warehouseId:warehouse.id,code:'K02-T02-O03',name:'Tầng trên',locationType:'STORAGE',
    usableLengthMm:1400,usableWidthMm:1400,rack:{code:destination.rack.code,level:2,bay:destination.rack.bay,heightMm:850,liftMm:100}});
  const vite = spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',String(port),'--strictPort'],{
    cwd:frontend, windowsHide:true, stdio:'inherit',env:{...process.env,VITE_API_URL:'/api',VITE_API_PROXY_TARGET:new URL(api).origin}
  });
  let browser;
  try {
    for(let i=0;i<120;i++){
      if(vite.exitCode!==null) throw new Error('Vite exited before UI verification');
      if(await fetch(url).then(r=>r.ok).catch(()=>false)) break;
      await delay(500);
    }
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    const page=await browser.newPage({viewport:{width:1500,height:950}});
    page.setDefaultTimeout(90000);
    page.on('pageerror',error=>console.error('UI error:',error.message));
    await page.goto(url+'/login',{waitUntil:'commit'});
    await page.getByPlaceholder('Tên đăng nhập hoặc email').fill('sender');
    await page.locator('input[type=password]').fill(password);
    await page.locator('button[type=submit]').click();
    await page.waitForFunction(()=>Boolean(localStorage.getItem('claim_access_token')));
    await page.goto(url+'/warehouses/'+warehouse.id+'/design?view=3d',{waitUntil:'commit'});
    const canvas=page.locator('.warehouse-scene canvas');
    await canvas.waitFor({timeout:60000});
    const box = await canvas.boundingBox();
    assert.ok(box);
    // Select the occupied lower tier using the same raycaster and pointer path as an operator.
    for(let y=0.33;y<0.76;y+=0.025){
      for(let x=0.28;x<0.75;x+=0.025){
        await page.mouse.click(box.x+box.width*x,box.y+box.height*y);
        if(await page.getByText('Lô LOT · 8 thùng nguyên',{exact:true}).count()){
          await page.screenshot({path:process.env.RACK_UI_EVIDENCE});
          return;
        }
      }
    }
    throw new Error('Could not select the occupied rack slot');
  } finally {
    await browser?.close();
    vite.kill();
  }
}
