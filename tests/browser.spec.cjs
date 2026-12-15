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