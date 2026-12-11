import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,merge} from '../core.mjs';
import {futurePlanRange,planPostedRange,planFetchWindow,planQuerySignature,normalizePlan,visiblePlanRecords,fetchPlanRecords,prunePlans,mergePlans,removePlanSelected} from '../plans.mjs';
const now=new Date('2026-12-09T03:00:00Z');
const config={search_keywords:['공원'],exclude_keywords:['환경영향'],business_categories:['기술용역','일반용역'],min_budget_amount:50000000,plan_months:3};
const raw=(id,month='2027-01',date='2026-01-02 09:00:00')=>({orderPlanUntyNo:id,orderYear:month.slice(0,4),orderMnth:month.slice(5),bizNm:'공원 조성 기본계획',orderInsttNm:'시험시청',bsnsDivNm:'기술용역',sumOrderAmt:'70000000',nticeDt:date,ntceNticeYn:'N'});
const row=(...args)=>normalizePlan(raw(...args));
const response=(items,total=items.length)=>new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items,totalCount:total}}}));
test('future horizons include this calendar month and cross the year without a fixed-year selector',()=>{
  for(const [months,end]of [[1,'2026-12'],[3,'2027-02'],[6,'2027-05'],[12,'2027-11']])assert.deepEqual(futurePlanRange({plan_months:months},now),{start:'2026-12',end,months});
  assert.equal(futurePlanRange({plan_months:3},new Date('2026-12-31T15:00:00Z')).start,'2027-01');
  assert.equal(futurePlanRange({plan_months:1},new Date('2024-02-29T14:59:00Z')).end,'2024-02');
  assert.throws(()=>futurePlanRange({plan_months:2},now));
});
test('visible plans use descending scheduled months instead of publication recency',()=>{
  const items=[row('later','2027-02'),row('old-posting','2026-12','2024-12-15 09:00:00'),row('past','2026-11'),row('beyond','2027-03')];
  assert.deepEqual(visiblePlanRecords(items,config,{now}).map(r=>r.number),['later','old-posting']);
  assert.equal(visiblePlanRecords(items,config,{now,months:12}).length,3);
});
test('future list still enforces shared title exclusions and minimum budget',()=>{
  const excluded={...row('excluded'),title:'공원 환경 영향평가'},cheap={...row('cheap'),budget:1000000},other={...row('other'),title:'도로 설계'};
  assert.deepEqual(visiblePlanRecords([row('yes'),excluded,cheap,other],config,{now}).map(r=>r.number),['yes']);
});
test('initial discovery looks back 24 posting months and incremental checks remain small',()=>{
  assert.deepEqual(planPostedRange(config,now),{start:'2024-12-10',end:'2026-12-09'});
  assert.equal(planPostedRange(config,new Date('2024-02-29T01:00:00Z')).start,'2022-03-01');
  const state={...initialState(),plan_query:planQuerySignature(config,now),plan_full_refresh_at:'2026-12-08T03:00:00Z',last_success_at:'2026-12-08T03:00:00Z'};
  assert.equal(planFetchWindow(config,state,now).start,'2026-12-05');assert.equal(planFetchWindow(config,state,now).full,false);
  for(const changed of [{...state,plan_full_refresh_at:'2026-12-02T03:00:00Z'},{...state,plan_query:'legacy'},{...state,last_success_at:'invalid'}])assert.equal(planFetchWindow(config,changed,now).full,true);
  assert.equal(planFetchWindow({...config,plan_months:6},state,now).full,true);
  assert.equal(planFetchWindow(config,state,now,true).full,true);
  assert.equal(planFetchWindow(config,state,new Date('2027-01-01T00:00:00Z')).full,true);
});
test('old posted future plans are fetched with API month limits and all actual pages',async()=>{
  let calls=0;const seen=[];
  const rows=await fetchPlanRecords(config,'synthetic-key',{...initialState(),plan_query_mode:'posted-required'},{now,pauseMs:0,fetchImpl:async input=>{
    const url=new URL(input),p=url.searchParams;calls++;assert.equal(p.get('orderBgnYm'),'202612');assert.equal(p.get('orderEndYm'),'202702');
    const start=p.get('inqryBgnDt').slice(0,8),end=p.get('inqryEndDt').slice(0,8),page=Number(p.get('pageNo'));seen.push([start,end]);
    const match=start<='20260102'&&end>='20260102';
    return response(match?[raw(page===1?'one':'two'),...(page===1?[{...raw('excluded'),bizNm:'공원 환경영향평가'}]:[])]:[],match?3:0);
  }});
  assert.equal(calls,28);assert.deepEqual(rows.map(r=>r.number),['one','two']);assert.equal(rows.coverage.full,true);
  assert.equal(seen[0][0],'20241210');assert.equal(seen.at(-1)[1],'20261209');
  for(const [a,b]of seen){const parse=v=>Date.parse(v.slice(0,4)+'-'+v.slice(4,6)+'-'+v.slice(6));assert.ok((parse(b)-parse(a))/86400000<=27);}
});
test('a cancelled or failed long lookup never produces a successful partial snapshot',async()=>{
  const controller=new AbortController();let calls=0;
  await assert.rejects(fetchPlanRecords(config,'synthetic',{...initialState(),plan_query_mode:'posted-required'},{now,pauseMs:0,signal:controller.signal,fetchImpl:async()=>{if(++calls===2)controller.abort();return response([raw('partial')]);}}),e=>e.code==='CANCELLED');
  calls=0;await assert.rejects(fetchPlanRecords(config,'synthetic',{...initialState(),plan_query_mode:'posted-required'},{now,pauseMs:0,fetchImpl:async()=>{if(++calls===2)throw new Error('network');return response([raw('partial')]);}}),e=>e.code==='API_CONNECTION');
});
test('plans survive a week and expire only after the forecast month ends in Korea',()=>{
  const old=merge(initialState(),[row('future','2027-01'),row('current','2026-12'),row('past','2026-11')],520,new Date('2026-01-01T03:00:00Z')).state;
  const retained=prunePlans(old,now);assert.deepEqual(Object.keys(retained.records).sort(),['plan:current','plan:future']);
  assert.equal(retained.events.find(e=>e.key==='plan:current').detected_at,'2026-01-01T03:00:00.000Z');
  assert.ok(prunePlans(retained,new Date('2026-12-31T14:59:59Z')).records['plan:current']);
  assert.equal(prunePlans(retained,new Date('2026-12-31T15:00:00Z')).records['plan:current'],undefined);
});
test('explicit deletion survives normal refresh while deliberate restoration is silent',()=>{
  let state=mergePlans(initialState(),[row('one')],now).state;state=removePlanSelected(state,['plan:one'],now);
  const normal=mergePlans(state,[row('one')],now);assert.equal(normal.state.events.length,0);
  const restored=mergePlans(normal.state,[row('one')],now,{includeExisting:true});assert.equal(restored.state.events.length,1);assert.equal(restored.added,0);assert.equal(restored.state.events[0].read,true);assert.deepEqual(restored.state.plan_deleted_keys,[]);
});
test('upgrade preserves ambiguous legacy hidden IDs until explicit restoration',()=>{
  const old={...initialState(),initial_sync_pending:false,known_keys:['plan:hidden']};
  const next=mergePlans(old,[row('hidden'),row('new')],now);assert.equal(next.state.records['plan:hidden'],undefined);assert.ok(next.state.records['plan:new']);
});
test('weekly complete snapshots reconcile removed plans but retain records outside the queried scope',()=>{
  let state=mergePlans(initialState(),[row('missing'),row('beyond','2027-10'),row('outside-posting-window','2027-01','2020-01-01 09:00:00')],now).state;
  const coverage=planFetchWindow(config,state,now,true);state=mergePlans(state,[],now,{coverage}).state;
  assert.equal(state.records['plan:missing'],undefined);assert.ok(state.records['plan:beyond']);assert.ok(state.records['plan:outside-posting-window']);
  assert.equal(state.plan_full_refresh_at,now.toISOString());assert.ok(!state.plan_deleted_keys.includes('plan:missing'));
  assert.ok(mergePlans(state,[row('missing')],now).state.records['plan:missing']);
});
test('backfill is silent, but genuinely new publications after the previous check still alert',()=>{
  const state={...initialState(),initial_sync_pending:false,last_success_at:'2026-12-08T03:00:00Z'};
  const result=mergePlans(state,[row('old'),row('new','2027-01','2026-12-09 09:00:00')],now,{coverage:planFetchWindow(config,state,now,true)});
  assert.deepEqual(result.newKeys,['plan:new']);assert.equal(result.added,1);assert.equal(result.state.events.find(e=>e.key==='plan:old').read,true);
});
test('obsolete prespec matching metadata never filters plans and is removed from stored plans',()=>{
  const state=mergePlans(initialState(),[row('one')],now).state;state.records['plan:one'].prespecMatch={number:'S1',date:'2026-12-08T09:00:00+09:00'};
  const cleaned=prunePlans(state,now);assert.equal(cleaned.records['plan:one'].prespecMatch,undefined);assert.equal(state.records['plan:one'].prespecMatch.number,'S1');
  assert.equal(visiblePlanRecords(Object.values(cleaned.records),config,{now}).length,1);
  assert.equal(mergePlans(state,[{...row('one'),prespecMatch:{number:'S2'}}],now).state.records['plan:one'].prespecMatch,undefined);
});
