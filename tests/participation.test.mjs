import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {ParticipationStore} from '../scripts/participation-store.mjs';
import {createParticipationHandler} from '../scripts/participation-server.mjs';
import {participationCandidate,participationTitleKey,participationDuplicateKey,PARTICIPATION_SOURCES} from '../participation-core.mjs';
import {passwordKey,keyVerifier,toBase64,makeSession} from '../portal-core.mjs';
const record=(title='공원 기본계획',number='P1')=>({id:'spec:'+number,title,number,organization:'시험기관',budget:70000000,date:'2026-12-09T09:00:00+09:00',deadline:'2026-12-30T18:00:00+09:00',category:'기술용역'});
const salt=toBase64(crypto.getRandomValues(new Uint8Array(16))),portalKey=await passwordKey('1357',salt),portalConfig={verifier:await keyVerifier(portalKey)};
async function session(name,key=portalKey){return JSON.stringify(await makeSession(name,key));}
async function request(handler,{method='GET',path='/records',session,token,body,bodyChunks}={}){
  const req=Readable.from(bodyChunks??(body===undefined?[]:[JSON.stringify(body)]));req.method=method;req.headers={'x-saman-local':'1','content-type':'application/json',...(session?{'x-saman-session':session}:{}),...(token?{'x-participation-token':token}:{})};
  let status,headers,value;const res={writeHead:(code,fields)=>{status=code;headers=fields;},end:raw=>{value=JSON.parse(raw);}};
  await handler(req,res,new URL('http://127.0.0.1/api/participation'+path));return {status,headers,value};
}

test('participation labels and duplicate keys preserve source and year while normalizing spaces and highlights',()=>{
  assert.deepEqual(Object.values(PARTICIPATION_SOURCES),['사전규격','입찰공고','발주계획']);
  assert.equal(participationTitleKey(' 공원 <b>기본</b>계획 '),participationTitleKey('공원기본계획'));
  assert.notEqual(participationTitleKey('2026 공원 계획'),participationTitleKey('2027 공원 계획'));assert.notEqual(participationDuplicateKey('prespec','공원 계획'),participationDuplicateKey('bids','공원 계획'));assert.equal(participationDuplicateKey('bids','공원 <b>계획</b>'),participationDuplicateKey('bids','공원계획'));
  const projected=participationCandidate({...record(),api_key:'do-not-store',settings:{private:'never'}},'prespec');assert.ok(!JSON.stringify(projected).includes('do-not-store'));assert.ok(projected.link.startsWith('https://www.g2b.go.kr/'));assert.throws(()=>participationCandidate(record(),'contracts'));
});
test('same titles coexist across sources while duplicates within one source are skipped',()=>{
  const store=new ParticipationStore(':memory:');try{
    assert.deepEqual(store.add('prespec',[record()], '최종훈'),{added:1,duplicates:[]});
    const result=store.add('bids',[record('공원기본계획','B2'),record('정원 기본계획','B3'),record('정원 기본계획','B4')],'팀원');assert.equal(result.added,2);assert.equal(result.duplicates.length,1);
    assert.equal(store.add('plans',[{...record('공원 기본계획'),planMonth:'2027-01'}],'팀원').added,1);const rows=store.snapshot().rows;assert.equal(rows.length,4);assert.equal(new Set(rows.filter(row=>participationTitleKey(row.title)==='공원기본계획').map(row=>row.source)).size,3);assert.equal(rows.find(row=>row.source==='prespec').addedBy,'최종훈');assert.equal(store.add('prespec',[record('공원기본계획')],'다른 팀원').added,0);
  }finally{store.close();}
});
test('common participation data persists across server reopening and read/delete changes are shared across connections',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'saman-review-')),path=join(directory,'review.sqlite');let first,second;
  try{
    first=new ParticipationStore(path);first.add('plans',[{...record('공원 발주계획'),planMonth:'2027-03'}],'최종훈');first.close();first=null;
    second=new ParticipationStore(path);first=new ParticipationStore(path);const row=second.snapshot().rows[0];assert.equal(row.source,'plans');assert.equal(row.planMonth,'2027-03');assert.equal(first.add('bids',[record('공원발주계획')],'팀원').added,1);
    const revision=second.revision();first.change('read',[row.id]);assert.equal(second.snapshot().rows.find(item=>item.id===row.id).read,true);assert.ok(second.revision()>revision);assert.equal(second.snapshot(second.revision()).unchanged,true);
    first.change('delete',[row.id]);assert.equal(second.snapshot().rows.length,1);assert.equal(first.add('plans',[record('공원 발주계획')],'팀원').added,1);assert.equal(first.add('bids',[record('공원발주계획')],'팀원').added,0);
  }finally{first?.close();second?.close();await rm(directory,{recursive:true,force:true});}
});
test('invalid batches are not partially written and source payloads never persist API credentials',()=>{
  const store=new ParticipationStore(':memory:');try{
    assert.throws(()=>store.add('prespec',[record('valid'),record('')],'최종훈'));assert.equal(store.snapshot().rows.length,0);
    store.add('prespec',[{...record(),api_key:'do-not-store',notification:{secret:'private'}}],'최종훈');assert.ok(!JSON.stringify(store.snapshot()).includes('do-not-store'));
  }finally{store.close();}
});
test('normal logged-in users can submit but cannot read or modify the restricted list without its separate password',async()=>{
  const store=new ParticipationStore(':memory:'),handler=createParticipationHandler({store,portalConfig}),alice=await session('최종훈');try{
    assert.equal((await request(handler)).status,401);
    const add=await request(handler,{method:'POST',session:alice,body:{source:'prespec',records:[{...record(),addedBy:'spoofed'}]}});assert.equal(add.status,200);assert.equal(add.value.added,1);
    assert.equal((await request(handler,{session:alice})).status,401);
    assert.equal((await request(handler,{method:'PATCH',session:alice,body:{action:'delete',ids:[store.snapshot().rows[0].id]}})).status,401);
    const denied=await request(handler,{method:'POST',path:'/unlock',session:alice,body:{code:'6488'}});assert.equal(denied.status,403);
    const unlock=await request(handler,{method:'POST',path:'/unlock',session:alice,body:{code:'8889'}});assert.equal(unlock.status,200);
    const list=await request(handler,{session:alice,token:unlock.value.token});assert.equal(list.value.rows.length,1);assert.equal(list.value.rows[0].addedBy,'최종훈');assert.equal(list.headers['Cache-Control'],'no-store');
    await request(handler,{method:'DELETE',path:'/unlock',session:alice,token:unlock.value.token});assert.equal((await request(handler,{session:alice,token:unlock.value.token})).status,401);
  }finally{store.close();}
});
test('two independent users share one list; parallel submissions result in one record per source',async()=>{
  const store=new ParticipationStore(':memory:'),handler=createParticipationHandler({store,portalConfig}),alice=await session('최종훈'),bob=await session('팀원');try{
    const additions=await Promise.all(Array.from({length:20},(_,index)=>request(handler,{method:'POST',session:index%2?alice:bob,body:{source:index%2?'prespec':'bids',records:[record('동일 사업명','N'+index)]}})));
    assert.equal(additions.reduce((sum,result)=>sum+result.value.added,0),2);assert.equal(store.snapshot().rows.length,2);
    const a=await request(handler,{method:'POST',path:'/unlock',session:alice,body:{code:'8889'}}),b=await request(handler,{method:'POST',path:'/unlock',session:bob,body:{code:'8889'}});
    assert.equal((await request(handler,{session:bob,token:a.value.token})).status,401);
    const rows=(await request(handler,{session:bob,token:b.value.token})).value.rows;assert.equal(rows.length,2);assert.equal(new Set(rows.map(row=>row.source)).size,2);
    await request(handler,{method:'PATCH',session:alice,token:a.value.token,body:{action:'read',ids:[rows[0].id]}});assert.equal((await request(handler,{session:bob,token:b.value.token})).value.rows[0].read,true);
  }finally{store.close();}
});
test('forged portal proofs and expired review tokens cannot expose shared data',async()=>{
  const store=new ParticipationStore(':memory:');let now=Date.now();const handler=createParticipationHandler({store,portalConfig,now:()=>now}),alice=await session('최종훈'),forged=await session('forged',crypto.getRandomValues(new Uint8Array(32)));try{
    assert.equal((await request(handler,{method:'POST',session:forged,body:{source:'prespec',records:[record()]}})).status,401);
    const unlock=await request(handler,{method:'POST',path:'/unlock',session:alice,body:{code:'8889'}});now+=3600001;assert.equal((await request(handler,{session:alice,token:unlock.value.token})).status,401);
  }finally{store.close();}
});
test('all three source screens have participation selection controls and duplicate alerts',async()=>{
  for(const name of ['prespec','bids','plans']){const html=await readFile(new URL('../'+name+'.html',import.meta.url),'utf8');assert.ok(html.includes('id="participation-add"'));assert.ok(html.includes('참여검토는 공동 검토 서버 연결 후 사용할 수 있습니다.'));assert.ok(html.includes('id="participation-duplicate-dialog"'));}
});
test('Korean business names survive UTF-8 characters split across HTTP data chunks',async()=>{
  const store=new ParticipationStore(':memory:'),handler=createParticipationHandler({store,portalConfig}),alice=await session('최종훈');try{
    const payload={source:'prespec',records:[record('정원 조성 검토')]},bytes=Buffer.from(JSON.stringify(payload)),offset=bytes.indexOf(Buffer.from('정원'))+1;
    const response=await request(handler,{method:'POST',session:alice,bodyChunks:[bytes.subarray(0,offset),bytes.subarray(offset,offset+1),bytes.subarray(offset+1)]});assert.equal(response.status,200);assert.equal(store.snapshot().rows[0].title,'정원 조성 검토');
    const duplicate=await request(handler,{method:'POST',session:alice,body:payload});assert.equal(duplicate.value.added,0);assert.deepEqual(duplicate.value.duplicates,['정원 조성 검토']);
  }finally{store.close();}
});
