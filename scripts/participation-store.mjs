import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {participationCandidate,participationDuplicateKey} from '../participation-core.mjs';
export class ParticipationStore{
  constructor(path){
    if(path!==':memory:')mkdirSync(dirname(path),{recursive:true});this.db=new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS participation_records(id TEXT PRIMARY KEY,dedupe_key TEXT NOT NULL UNIQUE,payload TEXT NOT NULL,added_at TEXT NOT NULL,added_by TEXT NOT NULL,is_read INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS participation_meta(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL); INSERT OR IGNORE INTO participation_meta(id,revision) VALUES(1,0);");
    // Rename and update in place: UUIDs, payloads and linked review/documents stay
    // untouched, and no DELETE trigger is fired. Reopening is idempotent.
    try{this.transaction(()=>{
      if(!this.db.prepare('PRAGMA table_info(participation_records)').all().some(column=>column.name==='title_key'))return;
      const rows=this.db.prepare('SELECT id,title_key,payload FROM participation_records').all(),keys=rows.map(row=>{const record=JSON.parse(row.payload);return {id:row.id,key:participationDuplicateKey(record.source,record.title)};});
      this.db.exec('ALTER TABLE participation_records RENAME COLUMN title_key TO dedupe_key');
      const update=this.db.prepare('UPDATE participation_records SET dedupe_key=? WHERE id=?'),reserved=new Set([...rows.map(row=>row.title_key),...keys.map(row=>row.key)]);
      // Avoid transient UNIQUE collisions with an old title that happens to look
      // like a newly namespaced key. The entire two-phase update is atomic.
      for(const row of keys){let temporary;do{temporary='migration:'+randomUUID();}while(reserved.has(temporary));reserved.add(temporary);update.run(temporary,row.id);}
      for(const row of keys)update.run(row.key,row.id);this.bump();
    });}catch(error){this.db.close();throw error;}
  }
  transaction(work){this.db.exec('BEGIN IMMEDIATE');try{const result=work();this.db.exec('COMMIT');return result;}catch(error){this.db.exec('ROLLBACK');throw error;}}
  revision(){return Number(this.db.prepare('SELECT revision FROM participation_meta WHERE id=1').get().revision);}
  bump(){this.db.prepare('UPDATE participation_meta SET revision=revision+1 WHERE id=1').run();}
  add(source,records,actor){
    if(!Array.isArray(records)||!records.length||records.length>1000)throw new Error('한 번에 1~1,000개 사업을 선택하세요.');
    const candidates=records.map(record=>participationCandidate(record,source)),addedBy=String(actor||'').trim().slice(0,60);if(!addedBy)throw new Error('로그인 이름을 확인하세요.');
    return this.transaction(()=>{const insert=this.db.prepare('INSERT INTO participation_records(id,dedupe_key,payload,added_at,added_by) VALUES(?,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING');let added=0;const duplicates=[];
      for(const record of candidates){const result=insert.run(randomUUID(),participationDuplicateKey(record.source,record.title),JSON.stringify(record),new Date().toISOString(),addedBy);if(result.changes)added++;else duplicates.push(record.title);}
      if(added)this.bump();return {added,duplicates};
    });
  }
  snapshot(since){
    const revision=this.revision();if(since===revision)return {unchanged:true,revision};
    const rows=this.db.prepare('SELECT id,payload,added_at,added_by,is_read FROM participation_records ORDER BY added_at DESC,id DESC').all().map(row=>({...JSON.parse(row.payload),id:row.id,addedAt:row.added_at,addedBy:row.added_by,read:!!row.is_read}));return {rows,revision};
  }
  change(action,ids){
    if(!['read','delete'].includes(action)||!Array.isArray(ids)||!ids.length||ids.length>1000||ids.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/i.test(id)))throw new Error('변경할 참여검토 항목을 확인하세요.');
    return this.transaction(()=>{const statement=this.db.prepare(action==='read'?'UPDATE participation_records SET is_read=1 WHERE id=? AND is_read=0':'DELETE FROM participation_records WHERE id=?');let changed=0;for(const id of new Set(ids))changed+=statement.run(id).changes;if(changed)this.bump();return {changed,revision:this.revision()};});
  }
  close(){this.db.close();}
}
