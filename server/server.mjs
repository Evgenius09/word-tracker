import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {createHash,timingSafeEqual} from 'node:crypto';
import {mkdirSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
const token=process.env.TRACKER_TOKEN;
if(!token||token.length<32)throw Error('Set TRACKER_TOKEN to a random secret of at least 32 characters');
const dir=process.env.DATA_DIR||'./data';mkdirSync(dir,{recursive:true});
const db=new DatabaseSync(resolve(dir,'tracker.sqlite'));db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, payload TEXT NOT NULL)');
const digest=s=>createHash('sha256').update(s).digest();
const auth=req=>timingSafeEqual(digest(req.headers.authorization||''),digest('Bearer '+token));
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))};
const server=http.createServer(async(req,res)=>{
try{
const path=new URL(req.url,'http://localhost').pathname;
if(path==='/health'&&req.method==='GET')return json(res,200,{ok:true});
if(path==='/'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache'});return res.end(readFileSync(new URL('../index.html',import.meta.url)))}
if(path!=='/api/snapshot')return json(res,404,{error:'not_found'});
if(!auth(req))return json(res,401,{error:'unauthorized'});
const current=()=>db.prepare('SELECT revision,payload FROM snapshots WHERE id=1').get();
if(req.method==='GET'){const row=current();return json(res,200,row?{revision:row.revision,data:JSON.parse(row.payload)}:{revision:0,data:null})}
if(req.method!=='PUT')return json(res,405,{error:'method_not_allowed'});
let chunks=[],size=0;for await(const chunk of req){size+=chunk.length;if(size>5*1024*1024){json(res,413,{error:'too_large'});return}chunks.push(chunk)}
let body;try{body=JSON.parse(Buffer.concat(chunks).toString())}catch{return json(res,400,{error:'invalid_json'})}
if(!body||!Number.isSafeInteger(body.revision)||body.revision<0||!body.data||body.data.version!==3||!body.data.months||typeof body.data.months!=='object'||Array.isArray(body.data.months))return json(res,400,{error:'invalid_snapshot'});
const payload=JSON.stringify(body.data);
db.exec('BEGIN IMMEDIATE');try{const revision=current()?.revision||0;if(revision!==body.revision){db.exec('ROLLBACK');return json(res,409,{error:'conflict',revision})}db.prepare('INSERT INTO snapshots VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload').run(revision+1,payload);db.exec('COMMIT');return json(res,200,{revision:revision+1})}catch(e){db.exec('ROLLBACK');throw e}
}catch(e){console.error(e.message);if(!res.headersSent)json(res,500,{error:'internal'});else res.end()}
});server.listen(Number(process.env.PORT||3000),process.env.HOST||'127.0.0.1');
