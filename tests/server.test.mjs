import {test} from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';test('authenticated snapshot and conflict',async()=>{const dir=await mkdtemp(join(tmpdir(),'tracker-'));const token='test-secret-'.repeat(4),port=19381;const p=spawn(process.execPath,['server/server.mjs'],{env:{...process.env,TRACKER_TOKEN:token,DATA_DIR:dir,PORT:String(port),HOST:'127.0.0.1'},stdio:'ignore'});try{const url='http://127.0.0.1:'+port;let ready=false;for(let i=0;i<100;i++){try{ready=(await fetch(url+'/health')).ok}catch{}if(ready)break;await new Promise(r=>setTimeout(r,50))}assert.ok(ready);assert.equal((await fetch(url+'/api/snapshot')).status,401);const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};const put=revision=>fetch(url+'/api/snapshot',{method:'PUT',headers,body:JSON.stringify({revision,data:{version:3,months:{},settings:{}}})});assert.equal((await put(0)).status,200);assert.equal((await put(0)).status,409);assert.equal((await (await fetch(url+'/api/snapshot',{headers})).json()).revision,1);assert.equal((await fetch(url+'/')).headers.get('x-frame-options'),'DENY');assert.equal((await fetch(url+'/data/tracker.sqlite')).status,404);assert.equal((await fetch(url+'/api/snapshot',{method:'PUT',headers:{Authorization:'Bearer '+token},body:'{}'})).status,415);assert.equal((await fetch(url+'/api/snapshot',{method:'PUT',headers,body:JSON.stringify({revision:1,data:{version:3,months:{},settings:{unexpected:'x'}}})})).status,400);for(let i=0;i<30;i++)await fetch(url+'/api/snapshot');assert.equal((await fetch(url+'/api/snapshot')).status,429);assert.equal((await fetch(url+'/api/snapshot',{headers})).status,200)}finally{p.kill();await new Promise(r=>p.once('exit',r));await rm(dir,{recursive:true,force:true})}});
test('SQLite backup restores committed snapshot',async()=>{const {DatabaseSync}=await import('node:sqlite');const {readdir}=await import('node:fs/promises');const {execFileSync}=await import('node:child_process');const dir=await mkdtemp(join(tmpdir(),'tracker-backup-'));try{const db=new DatabaseSync(join(dir,'tracker.sqlite'));db.exec("PRAGMA journal_mode=WAL; CREATE TABLE snapshots(id INTEGER PRIMARY KEY,revision INTEGER,payload TEXT); INSERT INTO snapshots VALUES(1,7,'test payload')");execFileSync(process.execPath,['server/backup.mjs'],{env:{...process.env,DATA_DIR:dir}});const files=await readdir(join(dir,'backups'));assert.equal(files.length,1);const restored=new DatabaseSync(join(dir,'backups',files[0]));assert.equal(restored.prepare('SELECT revision FROM snapshots').get().revision,7);assert.equal(restored.prepare('SELECT payload FROM snapshots').get().payload,'test payload');restored.close();db.close()}finally{await rm(dir,{recursive:true,force:true})}});

test('Telegram identity, household isolation and revocation',async()=>{
 const {createHmac}=await import('node:crypto');
 const dir=await mkdtemp(join(tmpdir(),'ferro-family-')),port=19382,bot='test-bot-token';
 const p=spawn(process.execPath,['server/server.mjs'],{env:{...process.env,TRACKER_TOKEN:'test-secret-'.repeat(4),DATA_DIR:dir,PORT:String(port),HOST:'127.0.0.1',TELEGRAM_BOT_TOKEN:bot,TELEGRAM_ALLOWED_IDS:'101,102'},stdio:'ignore'});
 const url='http://127.0.0.1:'+port;
 function signed(id,date=Math.floor(Date.now()/1000)){
 const params=new URLSearchParams({auth_date:String(date),user:JSON.stringify({id})});
 const check=[...params].sort().map(([k,v])=>k+'='+v).join('\n');
 params.set('hash',createHmac('sha256',createHmac('sha256','WebAppData').update(bot).digest()).update(check).digest('hex'));
 return params.toString();
 }
 const req=(id,path,method='GET',body,extra={})=>fetch(url+'/api/'+path,{method,headers:{Authorization:'Telegram '+signed(id),'Content-Type':'application/json',...extra},body:body===undefined?undefined:JSON.stringify(body)});
 try{
 let ready=false;for(let i=0;i<100;i++){try{ready=(await fetch(url+'/health')).ok}catch{}if(ready)break;await new Promise(r=>setTimeout(r,50))}assert.ok(ready);
 assert.equal((await req(103,'family')).status,401);
 assert.equal((await fetch(url+'/telegram/personal')).status,200);
 assert.equal((await fetch(url+'/telegram/personal')).headers.get('x-frame-options'),null);
 assert.equal((await req(101,'me','GET',undefined,{Authorization:'Telegram '+signed(101,1)})).status,401);
 const code=(await (await req(101,'invite','POST')).json()).code;
 assert.equal((await req(103,'join','POST',undefined,{'x-invite-code':code})).status,200);
 assert.equal((await req(104,'join','POST',undefined,{'x-invite-code':code})).status,403);
 assert.equal((await req(103,'invite','POST')).status,403);
 const data={version:3,months:{family:{entries:[{name:'Rent',amount:100,kind:'expense'}]}},settings:{}};
 assert.equal((await req(101,'family','PUT',{revision:0,data})).status,200);
 assert.equal((await (await req(103,'family')).json()).revision,1);
 assert.equal((await (await req(102,'family')).json()).revision,0);
 assert.equal((await req(103,'family','PUT',{revision:0,data})).status,409);
 assert.equal((await req(101,'family','PUT',{revision:1,data:{version:3,months:{private:{}},settings:{}}})).status,400);
 assert.equal((await req(101,'snapshot','PUT',{revision:0,data:{version:3,months:{private:{}},settings:{}}})).status,200);
 assert.equal((await (await req(103,'snapshot')).json()).revision,0);
 const goalData=saved=>({version:3,months:{family:{entries:[{name:'Holiday',amount:100,kind:'goal',saved}]}},settings:{}});
 for(const saved of [-1,101,'50',null])assert.equal((await req(101,'family','PUT',{revision:1,data:goalData(saved)})).status,400);
 assert.equal((await req(103,'family','PUT',{revision:1,data:goalData(45)})).status,200);
 assert.deepEqual((await (await req(101,'family')).json()).data,goalData(45));
 const key=async id=>(await (await req(id,'draft-key')).json());
 const k1=await key(101),k2=await key(103);
 assert.deepEqual(await key(101),k1);
 assert.notDeepEqual(k1,k2);
 const proof='test-secret-'.repeat(4),legacy={version:3,months:{legacy:{}},settings:{}};
 assert.equal((await fetch(url+'/api/snapshot',{method:'PUT',headers:{Authorization:'Bearer '+proof,'Content-Type':'application/json'},body:JSON.stringify({revision:0,data:legacy})})).status,200);
 assert.equal((await req(103,'migrate-legacy','POST',undefined,{'x-legacy-token':proof})).status,403);
 assert.equal((await req(102,'migrate-legacy','POST',undefined,{'x-legacy-token':'wrong'})).status,403);
 assert.equal((await req(101,'migrate-legacy','POST',undefined,{'x-legacy-token':proof})).status,409);
 assert.equal((await req(102,'migrate-legacy','POST',undefined,{'x-legacy-token':proof})).status,200);
 assert.deepEqual((await (await req(102,'snapshot')).json()).data,legacy);
 assert.deepEqual((await (await fetch(url+'/api/snapshot',{headers:{Authorization:'Bearer '+proof}})).json()).data,legacy);
 assert.equal((await req(102,'members','DELETE',undefined,{'x-member-id':'103'})).status,200);
 assert.equal((await req(103,'family')).status,200);
 assert.equal((await req(101,'members','DELETE',undefined,{'x-member-id':'103'})).status,200);
 assert.equal((await req(103,'family')).status,401);
 }finally{p.kill();await new Promise(r=>p.once('exit',r));await rm(dir,{recursive:true,force:true})}
});
