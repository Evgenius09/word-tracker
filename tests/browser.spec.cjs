const {test,expect}=require('@playwright/test');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
for(const viewport of [{width:390,height:844},{width:1280,height:800}]){
test('tracker persistence and finance navigation '+viewport.width,async({page})=>{
await page.setViewportSize(viewport);
const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto(pathToFileURL(path.resolve('index.html')).href);
await expect(page.locator('#headline')).not.toBeEmpty();
await page.locator('#money').fill('1234');
await page.reload();
await expect(page.locator('#money')).toHaveValue('1234');
await page.locator('#tabFinance').click();
for(const category of ['income','expenses','debts','goals','forecast','family','reserve','history','long'])await page.locator('#financeCategory').selectOption(category);
await page.locator('#financeCategory').selectOption('family');
await page.locator('#familyName').fill('Test');
await page.locator('#familyIncome').fill('500');
await page.locator('#familyAdd').click();
await expect(page.locator('#familyRows')).toContainText('Test');
await page.locator('#financeCategory').selectOption('reserve');
await page.locator('#reserveSaved').fill('3000');
await page.locator('#reserveSaved').blur();
await page.reload();
await page.locator('#tabFinance').click();
await page.locator('#financeCategory').selectOption('reserve');
await expect(page.locator('#reserveSaved')).toHaveValue('3000');
expect(errors).toEqual([]);
});
test('backup round trip '+viewport.width,async({page})=>{
await page.setViewportSize(viewport);
await page.goto(pathToFileURL(path.resolve('index.html')).href);
await page.locator('#money').fill('4321');
await page.locator('#export').evaluate(el=>{for(let p=el.parentElement;p;p=p.parentElement)if(p.tagName==='DETAILS')p.open=true});
const pending=page.waitForEvent('download');await page.locator('#export').click();const download=await pending;const file=await download.path();
await page.locator('#money').fill('99');
page.on('dialog',d=>d.accept());
await page.locator('#file').setInputFiles(file);
await expect(page.locator('#money')).toHaveValue('4321');
});
}
test('server sync across independent sessions',async({browser})=>{
const {spawn}=require('node:child_process'),fs=require('node:fs/promises'),os=require('node:os');
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tracker-sync-')),token='sync-test-'.repeat(4),url='http://127.0.0.1:19382';
const proc=spawn(process.execPath,['server/server.mjs'],{env:{...process.env,TRACKER_TOKEN:token,DATA_DIR:dir,PORT:'19382'},stdio:'ignore'});
let a,b;
try{
let ready=false;for(let i=0;i<100;i++){try{ready=(await fetch(url+'/health')).ok}catch{}if(ready)break;await new Promise(r=>setTimeout(r,50))}expect(ready).toBeTruthy();
a=await browser.newContext();b=await browser.newContext();const p=await a.newPage(),q=await b.newPage();
const connect=async page=>{await page.goto(url);await page.locator('#syncToken').evaluate(el=>el.closest('details').open=true);await page.locator('#syncToken').fill(token);await page.locator('#syncConnect').click();await expect(page.locator('#syncPush')).toBeEnabled();page.on('dialog',d=>d.accept())};
await connect(p);await p.locator('#money').fill('7654');await p.locator('#syncPush').click();await expect(p.locator('#syncStatus')).toHaveText('Сохранено на сервере');
await connect(q);await q.locator('#syncPull').click();await expect(q.locator('#money')).toHaveValue('7654');
await p.locator('#money').fill('8765');await expect.poll(async()=>{const r=await fetch(url+'/api/snapshot',{headers:{Authorization:'Bearer '+token}});return (await r.json()).revision},{timeout:12000}).toBe(2);
}finally{await a?.close();await b?.close();if(proc.exitCode===null){proc.kill();await new Promise(r=>proc.once('exit',r))}await fs.rm(dir,{recursive:true,force:true})}
});
