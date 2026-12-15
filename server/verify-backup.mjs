import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
const file=process.argv[2];
if(!file||!existsSync(file))throw Error('Usage: node server/verify-backup.mjs BACKUP.sqlite');
const db=new DatabaseSync(file,{readOnly:true});
try{
 if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Integrity check failed');
 const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name);
 if(!tables.includes('snapshots'))throw Error('Not a tracker database');
 console.log('Backup verified; tables:',tables.join(', '));
}finally{db.close()}
