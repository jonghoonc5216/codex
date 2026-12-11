import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative,isAbsolute,resolve} from 'node:path';
import {ParticipationStore} from '../scripts/participation-store.mjs';
import {ReviewStore,documentHash} from '../scripts/review-store.mjs';
import {participationTitleKey,participationDuplicateKey} from '../participation-core.mjs';
const project=(title='공원 기본계획',number='SPEC1')=>({title,number,budget:70000000,organization:'시험기관',date:'2026-12-10T09:00:00+09:00'});
async function cleanup(dir){const rel=relative(resolve(tmpdir()),resolve(dir));assert.ok(!isAbsolute(rel)&&!rel.startsWith('..')&&rel.startsWith('saman-source-migration-'));await rm(dir,{recursive:true,force:true});}
function makeLegacy(store){store.db.exec('ALTER TABLE participation_records RENAME COLUMN dedupe_key TO title_key');const update=store.db.prepare('UPDATE participation_records SET title_key=? WHERE id=?');const rows=store.snapshot().rows;for(const row of rows)update.run('legacy-fixture:'+row.id,row.id);for(const row of rows)update.run(participationTitleKey(row.title),row.id);}
test('existing DB migrates in place, preserves completed reviews and attachment bytes, and permits each other source once',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'saman-source-migration-')),path=join(directory,'participation.sqlite');let store;
 try{
  store=new ParticipationStore(path);store.add('prespec',[project()],'최종훈');let reviews=new ReviewStore(store);const original=store.snapshot().rows[0],content=Buffer.from('원본 공고서의 참가자격과 유사용역 실적 기준을 직접 확인합니다.');
  let value=reviews.addDocument(original.id,0,{name:'원본공고.txt',kind:'notice',mime:'text/plain',content,sha256:documentHash(content),status:'ready',sections:[{id:'text-1',label:'본문',text:content.toString()}]},'최종훈');
  value=reviews.save(original.id,value.version,{overrides:{decision:'eligible',result:'사전규격 원문 기준 직접 검토',jointVenture:'CNC'},confirmation:'면허 및 실적 조건을 확인함'},'최종훈',{complete:true,acknowledge:true});
  const before=reviews.get(original.id),documentId=before.documents[0].id;makeLegacy(store);const revision=store.revision();store.close();
  store=new ParticipationStore(path);reviews=new ReviewStore(store);assert.deepEqual(store.snapshot().rows[0],original);assert.deepEqual(reviews.get(original.id),before);assert.deepEqual(Buffer.from(reviews.document(original.id,documentId).content),content);assert.equal(store.revision(),revision+1);
  assert.equal(store.add('bids',[{...project('공원기본계획','BID1'),budget:100000000}],'팀원').added,1);assert.equal(store.add('plans',[{...project('공원 기본계획','PLAN1'),planMonth:'2027-01'}],'팀원').added,1);assert.equal(store.add('prespec',[project('공원기본계획')],'팀원').added,0);assert.equal(store.add('bids',[project('공원 기본계획')],'팀원').added,0);
  const rows=store.snapshot().rows;assert.equal(rows.length,3);assert.equal(new Set(rows.map(row=>row.id)).size,3);assert.equal(new Set(rows.map(row=>row.source)).size,3);const bid=rows.find(row=>row.source==='bids');assert.equal(reviews.get(bid.id).documents.length,0);assert.equal(reviews.get(bid.id).data.confirmation,'');
  reviews.save(bid.id,0,{overrides:{result:'입찰공고 변경내용 별도 검토'},confirmation:'입찰공고의 변경조건 확인'},'팀원');assert.deepEqual(reviews.get(original.id),before);
  const migratedRevision=store.revision();store.close();store=new ParticipationStore(path);assert.equal(store.revision(),migratedRevision);assert.equal(store.snapshot().rows.length,3);reviews=new ReviewStore(store);assert.deepEqual(reviews.get(original.id),before);
  store.change('delete',[bid.id]);assert.equal(store.snapshot().rows.length,2);assert.deepEqual(reviews.get(original.id),before);assert.deepEqual(Buffer.from(reviews.document(original.id,documentId).content),content);
 }finally{store?.close();await cleanup(directory);}
});
test('migration handles an old literal title equal to another row new key without deleting either record',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'saman-source-migration-')),path=join(directory,'participation.sqlite');let store;
 try{store=new ParticipationStore(path);store.add('prespec',[project('정원계획','A'),project(participationDuplicateKey('prespec','정원계획'),'B')],'최종훈');makeLegacy(store);const before=store.snapshot().rows;store.close();store=new ParticipationStore(path);assert.deepEqual(store.snapshot().rows,before);assert.equal(store.add('bids',[project('정원계획')],'팀원').added,1);}finally{store?.close();await cleanup(directory);}
});
test('invalid legacy data rolls back migration and leaves original columns and records intact',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'saman-source-migration-')),path=join(directory,'participation.sqlite');let db,store;
 try{store=new ParticipationStore(path);store.add('prespec',[project()],'최종훈');makeLegacy(store);store.db.prepare('UPDATE participation_records SET payload=?').run('{invalid JSON');const before=store.db.prepare('SELECT * FROM participation_records').all();store.close();store=null;assert.throws(()=>new ParticipationStore(path));db=new DatabaseSync(path);assert.ok(db.prepare('PRAGMA table_info(participation_records)').all().some(column=>column.name==='title_key'));assert.deepEqual(db.prepare('SELECT * FROM participation_records').all(),before);}finally{store?.close();db?.close();await cleanup(directory);}
});
