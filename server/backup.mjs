import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readdirSync,statSync,unlinkSync,chmodSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
process.umask(0o077);
const dir=process.env.DATA_DIR||'./data',source=resolve(dir,'tracker.sqlite'),folder=resolve(dir,'backups');
if(!existsSync(source))throw Error('Source database missing');
mkdirSync(folder,{recursive:true,mode:0o700});
const target=resolve(folder,new Date().toISOString().replaceAll(':','-')+'.sqlite');
const db=new DatabaseSync(source);
try{db.exec("VACUUM INTO '"+target.replaceAll("'","''")+"'")}finally{db.close()}
chmodSync(target,0o600);
const check=new DatabaseSync(target,{readOnly:true});
try{if(check.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Backup integrity check failed')}finally{check.close()}
const cutoff=Date.now()-30*86400000;
for(const name of readdirSync(folder)){
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z\.sqlite$/.test(name))continue;
 const file=resolve(folder,name);if(file!==target&&statSync(file).mtimeMs<cutoff)unlinkSync(file);
}
console.log('Verified backup:',target);
