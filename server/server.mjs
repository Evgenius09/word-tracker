import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {createHash,createHmac,timingSafeEqual,randomBytes} from 'node:crypto';
import {mkdirSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
const token=process.env.TRACKER_TOKEN;
if(!token||token.length<32)throw Error('Set TRACKER_TOKEN to a random secret of at least 32 characters');
const dir=process.env.DATA_DIR||'./data';mkdirSync(dir,{recursive:true});
const db=new DatabaseSync(resolve(dir,'tracker.sqlite'));db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, payload TEXT NOT NULL)');
db.exec('CREATE TABLE IF NOT EXISTS scoped_snapshots (scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL)');
db.exec("CREATE TABLE IF NOT EXISTS members (uid TEXT PRIMARY KEY, role TEXT NOT NULL); CREATE TABLE IF NOT EXISTS invites (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL)");
db.exec("CREATE TABLE IF NOT EXISTS household_members (uid TEXT PRIMARY KEY, household TEXT NOT NULL); CREATE TABLE IF NOT EXISTS household_invites (hash TEXT PRIMARY KEY, household TEXT NOT NULL, expires INTEGER NOT NULL)");
db.exec('CREATE TABLE IF NOT EXISTS notification_log (uid TEXT NOT NULL, event TEXT NOT NULL, PRIMARY KEY(uid,event))');
const digest=s=>createHash('sha256').update(s).digest();
const botToken=process.env.TELEGRAM_BOT_TOKEN||'';
const allowedIds=new Set((process.env.TELEGRAM_ALLOWED_IDS||'').split(',').map(s=>s.trim()).filter(s=>/^\d+$/.test(s)));
function telegramAuth(raw){
 if(!botToken||!raw||raw.length>12000)return false;
 try{
 const params=new URLSearchParams(raw);
 if(new Set(params.keys()).size!==[...params.keys()].length)return false;
 const hash=params.get('hash');
 if(!hash||!/^[a-f0-9]{64}$/.test(hash))return false;
 params.delete('hash');
 const check=[...params.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+'='+v).join('\n');
 const secret=createHmac('sha256','WebAppData').update(botToken).digest();
 const expected=createHmac('sha256',secret).update(check).digest();
 if(!timingSafeEqual(Buffer.from(hash,'hex'),expected))return false;
 const date=Number(params.get('auth_date')),now=Math.floor(Date.now()/1000);
 if(!Number.isSafeInteger(date)||date>now+30||now-date>3600)return false;
 const user=JSON.parse(params.get('user'));
 return Number.isSafeInteger(user?.id)?String(user.id):false;
 }catch{return false}
}
const auth=req=>{
 const value=req.headers.authorization||'';
 if(timingSafeEqual(digest(value),digest('Bearer '+token)))return 'legacy';
 const id=value.startsWith('Telegram ')&&telegramAuth(value.slice(9));
 return id&&(allowedIds.has(id)||db.prepare('SELECT uid FROM household_members WHERE uid=?').get(id))?'personal:'+id:false;
};
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))};
// Global limits deliberately do not trust proxy-supplied IP headers.
const windows=new Map();
function limited(key,max,ms){
 const now=Date.now();let w=windows.get(key);
 if(!w||now>=w.until){w={count:0,until:now+ms};windows.set(key,w)}
 return ++w.count>max;
}
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const server=http.createServer({requestTimeout:30000,headersTimeout:10000,maxHeaderSize:16384},async(req,res)=>{
res.setHeader('X-Content-Type-Options','nosniff');
res.setHeader('Referrer-Policy','no-referrer');
res.setHeader('X-Frame-Options','DENY');
res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
res.setHeader('Content-Security-Policy',"object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
if(limited('all',600,60000)){res.setHeader('Retry-After','60');return json(res,429,{error:'rate_limited'})}

try{
const path=new URL(req.url,'http://localhost').pathname;
if(path==='/health'&&req.method==='GET')return json(res,200,{ok:true});
if((path==='/telegram'||path==='/telegram/personal')&&req.method==='GET'){
 res.removeHeader('X-Frame-Options');
 res.setHeader('Content-Security-Policy',"object-src 'none'; base-uri 'none'; frame-ancestors https://web.telegram.org https://*.telegram.org");
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
 return res.end(readFileSync(new URL(path==='/telegram/personal'?'../index.html':'../telegram.html',import.meta.url)));
}
if(path==='/'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache'});return res.end(readFileSync(new URL('../index.html',import.meta.url)))}
const raw=req.headers.authorization||'';
const uid=raw.startsWith('Telegram ')&&telegramAuth(raw.slice(9));
const owner=uid&&allowedIds.has(uid);
const household=uid&&(owner?uid:db.prepare('SELECT household FROM household_members WHERE uid=?').get(uid)?.household);
if(path==='/api/invite'&&req.method==='POST'){
 if(!owner)return json(res,403,{error:'forbidden'});
 const code=randomBytes(24).toString('hex');
 db.prepare('DELETE FROM household_invites WHERE expires<?').run(Date.now());
 db.prepare('INSERT INTO household_invites VALUES(?,?,?)').run(digest(code).toString('hex'),uid,Date.now()+86400000);
 return json(res,200,{code});
}
if(path==='/api/join'&&req.method==='POST'){
 if(!uid)return json(res,401,{error:'unauthorized'});
 const code=req.headers['x-invite-code'];
 if(typeof code!=='string'||!/^[a-f0-9]{48}$/.test(code))return json(res,400,{error:'invalid_invite'});
 db.exec('BEGIN IMMEDIATE');
 try{
 const hash=digest(code).toString('hex');
 const invitation=db.prepare('SELECT household FROM household_invites WHERE hash=? AND expires>=?').get(hash,Date.now());
 if(owner||household||!invitation){db.exec('ROLLBACK');return json(res,403,{error:'invalid_invite'})}
 const result=db.prepare('DELETE FROM household_invites WHERE hash=?').run(hash);
 if(!result.changes){db.exec('ROLLBACK');return json(res,403,{error:'invalid_invite'})}
 db.prepare('INSERT INTO household_members VALUES(?,?)').run(uid,invitation.household);
 db.exec('COMMIT');return json(res,200,{ok:true});
 }catch(e){db.exec('ROLLBACK');throw e}
}
if(path==='/api/members'&&req.method==='GET'){
 if(!owner)return json(res,403,{error:'forbidden'});
 return json(res,200,{members:db.prepare('SELECT uid FROM household_members WHERE household=?').all(uid)});
}
if(path==='/api/members'&&req.method==='DELETE'){
 if(!owner)return json(res,403,{error:'forbidden'});
 const target=req.headers['x-member-id'];
 if(typeof target!=='string'||!/^\d+$/.test(target))return json(res,400,{error:'invalid_member'});
 db.prepare('DELETE FROM household_members WHERE uid=? AND household=?').run(target,uid);
 return json(res,200,{ok:true});
}
if(path==='/api/draft-key'&&req.method==='GET'){
 if(!uid||!auth(req))return json(res,401,{error:'unauthorized'});
 db.exec('CREATE TABLE IF NOT EXISTS draft_keys (uid TEXT PRIMARY KEY, secret TEXT NOT NULL)');
 db.prepare('INSERT OR IGNORE INTO draft_keys VALUES(?,?)').run(uid,randomBytes(32).toString('hex'));
 return json(res,200,{key:db.prepare('SELECT secret FROM draft_keys WHERE uid=?').get(uid).secret});
}
if(path==='/api/me'&&req.method==='GET'){
 if(!uid||!auth(req))return json(res,401,{error:'unauthorized'});
 return json(res,200,{id:uid,role:owner?'owner':'partner'});
}
if(path==='/api/migrate-legacy'&&req.method==='POST'){
 if(!owner)return json(res,403,{error:'forbidden'});
 const proof=req.headers['x-legacy-token'];
 if(typeof proof!=='string'||!timingSafeEqual(digest(proof),digest(token)))return json(res,403,{error:'forbidden'});
 db.exec('BEGIN IMMEDIATE');
 try{
 const source=db.prepare('SELECT payload FROM snapshots WHERE id=1').get();
 if(!source){db.exec('ROLLBACK');return json(res,404,{error:'no_legacy_data'})}
 if(db.prepare('SELECT 1 FROM scoped_snapshots WHERE scope=?').get('personal:'+uid)){db.exec('ROLLBACK');return json(res,409,{error:'personal_data_exists'})}
 db.prepare('INSERT INTO scoped_snapshots VALUES(?,?,?)').run('personal:'+uid,1,source.payload);
 db.exec('COMMIT');return json(res,200,{ok:true,revision:1});
 }catch(e){db.exec('ROLLBACK');throw e}
}
if(path!=='/api/snapshot'&&path!=='/api/family')return json(res,404,{error:'not_found'});
let scope=auth(req);
if(!scope){if(limited('failed_auth',30,60000)){res.setHeader('Retry-After','60');return json(res,429,{error:'rate_limited'})}return json(res,401,{error:'unauthorized'})}
if(path==='/api/family'){if(!uid||scope==='legacy')return json(res,403,{error:'forbidden'});if(!household)return json(res,403,{error:'forbidden'});scope='family:'+household}
const current=()=>scope==='legacy'?db.prepare('SELECT revision,payload FROM snapshots WHERE id=1').get():db.prepare('SELECT revision,payload FROM scoped_snapshots WHERE scope=?').get(scope);
if(req.method==='GET'){const row=current();return json(res,200,row?{revision:row.revision,data:JSON.parse(row.payload)}:{revision:0,data:null})}
if(req.method!=='PUT')return json(res,405,{error:'method_not_allowed'});
if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))return json(res,415,{error:'unsupported_media_type'});
let chunks=[],size=0;for await(const chunk of req){size+=chunk.length;if(size>5*1024*1024){json(res,413,{error:'too_large'});return}chunks.push(chunk)}
let body;try{body=JSON.parse(Buffer.concat(chunks).toString())}catch{return json(res,400,{error:'invalid_json'})}
if(!body||!Number.isSafeInteger(body.revision)||body.revision<0||!body.data||body.data.version!==3||!body.data.months||typeof body.data.months!=='object'||Array.isArray(body.data.months)||!record(body.data.settings)||Object.keys(body.data.settings).some(k=>!k.startsWith('tracker-')))return json(res,400,{error:'invalid_snapshot'});
if(path==='/api/family'){
 const d=body.data, f=d.months.family;
 if(Object.keys(d).some(k=>!['version','months','settings'].includes(k))||Object.keys(d.months).length!==1||Object.keys(d.settings).length||!record(f)||Object.keys(f).length!==1||!Array.isArray(f.entries)||f.entries.length>10000||f.entries.some(e=>!record(e)||Object.keys(e).some(k=>!['name','amount','kind','saved'].includes(k))||('saved' in e&&(e.kind!=='goal'||!Number.isFinite(e.saved)||e.saved<0||e.saved>e.amount))||typeof e.name!=='string'||!e.name.trim()||e.name.length>100||!Number.isFinite(e.amount)||e.amount<=0||e.amount>1e9||!['income','expense','goal'].includes(e.kind)))return json(res,400,{error:'invalid_family'});
}
const payload=JSON.stringify(body.data);
db.exec('BEGIN IMMEDIATE');try{if(uid&&(!auth(req)||(path==='/api/family'&&!owner&&db.prepare('SELECT household FROM household_members WHERE uid=?').get(uid)?.household!==household))){db.exec('ROLLBACK');return json(res,403,{error:'forbidden'})}const revision=current()?.revision||0;if(revision!==body.revision){db.exec('ROLLBACK');return json(res,409,{error:'conflict',revision})}if(scope==='legacy')db.prepare('INSERT INTO snapshots VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload').run(revision+1,payload);else db.prepare('INSERT INTO scoped_snapshots VALUES(?,?,?) ON CONFLICT(scope) DO UPDATE SET revision=excluded.revision,payload=excluded.payload').run(scope,revision+1,payload);db.exec('COMMIT');return json(res,200,{revision:revision+1})}catch(e){db.exec('ROLLBACK');throw e}
}catch(e){console.error(e.message);if(!res.headersSent)json(res,500,{error:'internal'});else res.end()}
});server.listen(Number(process.env.PORT||3000),process.env.HOST||'127.0.0.1');

let notifying=false;
async function notify(){
 if(notifying||!botToken)return;notifying=true;
 try{
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 for(const row of db.prepare("SELECT scope,payload FROM scoped_snapshots WHERE scope LIKE 'personal:%'").all()){
 const uid=row.scope.slice(9);
 if(!allowedIds.has(uid)&&!db.prepare('SELECT uid FROM household_members WHERE uid=?').get(uid))continue;
 const data=JSON.parse(row.payload);
 if(data.settings?.['tracker-notifications']!=='1')continue;
 const month=data.months?.[today.slice(0,7)];if(!month)continue;
 const events=[];
 if(Array.isArray(month.expenses)&&month.expenses.some(e=>e&&e.date===today&&Number(e.amount)>Number(e.paid)&&e.type!=='goal'&&e.type!=='limit'))events.push(['payment','Сегодня есть запланированные платежи. Проверь личные финансы в Ferro.']);
 if(Array.isArray(month.expenses)&&month.expenses.some(e=>e&&e.type==='limit'&&Number(e.paid)>=Number(e.amount)&&Number(e.amount)>0))events.push(['limit','Достигнут месячный лимит расходов. Проверь личные финансы в Ferro.']);
 if(Array.isArray(month.expenses)&&month.expenses.some(e=>e&&e.type==='goal'&&Number(e.amount)>0&&Number(e.paid)>=Number(e.amount)))events.push(['goal','Одна из личных финансовых целей достигнута. Проверь Ferro.']);
 for(const [kind,message] of events){
 const event=(['limit','goal'].includes(kind)?today.slice(0,7):today)+':'+kind;
 if(db.prepare('SELECT 1 FROM notification_log WHERE uid=? AND event=?').get(uid,event))continue;
 try{const response=await fetch('https://api.telegram.org/bot'+botToken+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:uid,text:message}),signal:AbortSignal.timeout(10000)});if(response.ok&&(await response.json()).ok)db.prepare('INSERT OR IGNORE INTO notification_log VALUES(?,?)').run(uid,event)}catch{console.error('Telegram notification delivery failed')}
 }
 }
 }catch{console.error('Notification scan failed')}finally{notifying=false}
}
if(botToken&&process.env.TELEGRAM_NOTIFICATIONS==='1'){setInterval(notify,300000).unref();notify()}
