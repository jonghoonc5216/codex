import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchRecords,initialState,merge,removeSelected,normalize,offsetDay,kstDay} from '../core.mjs';

const now=new Date('2026-12-11T03:00:00Z');
const config={search_keywords:['공원'],exclude_keywords:[],min_budget_amount:50000000,business_categories:['기술용역','일반용역'],retention_weeks:1};
const item=(day,title='공원 설계',id=day)=>({bfSpecRgstNo:id,prdctClsfcNoNm:title,asignBdgtAmt:70000000,rgstDt:day+' 09:00:00'});
const daily=Array.from({length:16},(_,i)=>item(offsetDay(kstDay(now),-i)));
function upstream(raw=daily,{pageSize=2}={}){
  const calls=[];
  return {calls,fetchImpl:async input=>{
    const p=new URL(input).searchParams;calls.push(p);
    const start=p.get('inqryBgnDt').slice(0,8),end=p.get('inqryEndDt').slice(0,8),page=Number(p.get('pageNo'));
    const selected=raw.filter(r=>r.rgstDt.slice(0,10).replaceAll('-','')>=start&&r.rgstDt.slice(0,10).replaceAll('-','')<=end);
    return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:selected.slice((page-1)*pageSize,page*pageSize),totalCount:selected.length}}}));
  }};
}
async function initial(c=config){const source=upstream();return fetchRecords(c,'synthetic-key',initialState(),{now,...source,pauseMs:0});}

test('first lookup fetches all seven calendar days and every actual page',async()=>{
  const source=upstream(),rows=await fetchRecords(config,'synthetic-key',initialState(),{now,...source,pauseMs:0});
  assert.equal(rows.length,7);assert.ok(rows.some(r=>r.number==='2026-12-05'));assert.ok(!rows.some(r=>r.number==='2026-12-04'));
  assert.equal(source.calls[0].get('inqryBgnDt'),'202612050000');assert.equal(source.calls.at(-1).get('inqryEndDt'),'202612112359');assert.equal(source.calls.length,4);
  assert.equal(rows.coverage.full,true);assert.ok(!rows.coverage.signature.includes('synthetic-key'));
});

test('retention expansion backfills the complete period and respects API date chunks',async()=>{
  const c={...config,retention_weeks:3},source=upstream(Array.from({length:23},(_,i)=>item(offsetDay(kstDay(now),-i))),{pageSize:999});
  const rows=await fetchRecords(c,'synthetic-key',initialState(),{now,...source,pauseMs:0});
  assert.equal(rows.length,21);assert.equal(source.calls.length,2);assert.equal(source.calls[0].get('inqryBgnDt'),'202611210000');assert.equal(source.calls[1].get('inqryBgnDt'),'202612060000');
});

test('unchanged successful conditions use recent overlap; display and alarm changes do not trigger backfill',async()=>{
  const first=await initial(),state={...initialState(),initial_sync_pending:false,last_success_at:now.toISOString(),prespec_query:first.coverage.signature};
  const source=upstream(),rows=await fetchRecords({...config,notification:{sound:false}},'different-synthetic-key',state,{now:new Date(+now+3600000),...source,pauseMs:0});
  assert.equal(rows.coverage.full,false);assert.equal(source.calls[0].get('inqryBgnDt'),'202612080000');assert.equal(rows.length,4);
  const saved=merge(initialState(),first,1,now).state,next=merge(saved,rows,1,new Date(+now+3600000));
  assert.equal(Object.keys(next.state.records).length,7);assert.equal(next.added,0);
});

test('keyword changes recover older newly matching notices and all filtering changes backfill',async()=>{
  const first=await initial(),state={...initialState(),initial_sync_pending:false,last_success_at:now.toISOString(),prespec_query:first.coverage.signature};
  for(const change of [{search_keywords:['정원']},{exclude_keywords:['감리']},{min_budget_amount:0},{business_categories:['일반용역']},{retention_weeks:2}]){
    const c={...config,...change},source=upstream([...daily,item('2026-12-05','정원 기본계획','older-new-keyword')]);
    const rows=await fetchRecords(c,'synthetic-key',state,{now,...source,pauseMs:0});
    assert.equal(rows.coverage.full,true);assert.equal(source.calls[0].get('inqryBgnDt'),change.retention_weeks?'202611280000':'202612050000');
    if(change.search_keywords)assert.ok(rows.some(r=>r.number==='older-new-keyword'));
  }
});

test('old saved lists and invalid clocks backfill once while offline gaps stay within retention',async()=>{
  const first=await initial();
  for(const last of [now.toISOString(),'invalid',new Date(+now+86400000).toISOString()]){
    const rows=await fetchRecords(config,'synthetic-key',{...initialState(),initial_sync_pending:false,last_success_at:last},{now,...upstream(),pauseMs:0});assert.equal(rows.coverage.full,true);assert.equal(rows.length,7);
  }
  const source=upstream();await fetchRecords(config,'synthetic-key',{...initialState(),initial_sync_pending:false,last_success_at:'2026-11-01T03:00:00Z',prespec_query:first.coverage.signature},{now,...source,pauseMs:0});
  assert.equal(source.calls[0].get('inqryBgnDt'),'202612050000');
});

test('backfill preserves read/deletion state and alerts only for genuinely newer notices',()=>{
  let state=merge(initialState(),[normalize(item('2026-12-06')),normalize(item('2026-12-10'))],1,new Date(+now-3600000)).state;
  state.events.find(e=>e.key==='spec:2026-12-10').read=false;state=removeSelected(state,['spec:2026-12-06']);const before=structuredClone(state);
  const newer={...item('2026-12-11','공원 신규 설계','new'),rgstDt:'2026-12-11 13:00:00'};
  const result=merge(state,[normalize(item('2026-12-05')),normalize(item('2026-12-06')),normalize(item('2026-12-10')),normalize(newer)],1,new Date(+now+7200000),{backfill:true});
  assert.equal(result.state.records['spec:2026-12-06'],undefined);assert.equal(result.state.events.find(e=>e.key==='spec:2026-12-10').read,false);
  assert.equal(result.state.events.find(e=>e.key==='spec:2026-12-10').detected_at,before.events[0].detected_at);
  assert.equal(result.state.events.find(e=>e.key==='spec:2026-12-05').read,true);assert.deepEqual(result.newKeys,['spec:new']);assert.equal(result.added,1);assert.deepEqual(state,before);
});

test('an incomplete page or cancellation cannot return a successful partial list',async()=>{
  const state=initialState(),before=structuredClone(state);let calls=0;
  await assert.rejects(fetchRecords(config,'synthetic-key',state,{now,pauseMs:0,fetchImpl:async()=>new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:++calls===1?[daily[0]]:[],totalCount:3}}}))}),e=>e.code==='API_INCOMPLETE');
  assert.deepEqual(state,before);const controller=new AbortController();
  await assert.rejects(fetchRecords(config,'synthetic-key',state,{now,pauseMs:0,signal:controller.signal,fetchImpl:async()=>{controller.abort();return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:[daily[0]],totalCount:1}}}));}}),e=>e.code==='CANCELLED');
});
