import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {initialState} from '../core.mjs';
import {futurePlanRange,fetchPlanRecords,normalizePlan,planDetailUrl,mergePlans} from '../plans.mjs';
import {PLAN_PROVIDERS,normalizePublicPlan,fetchPublicPlanRecords,planStateKey,parsePublicPlanResponse} from '../plan-providers.mjs';
import {planUpstream,resolveLhPlan,createPublicPlanHandler} from '../scripts/public-plan-proxy.mjs';
import {participationCandidate} from '../participation-core.mjs';
import {passwordKey,keyVerifier,makeSession} from '../portal-core.mjs';
const now=new Date('2026-12-09T03:00:00Z'),config={plan_provider:'g2b',plan_start_month:'2027-05',plan_months:3,search_keywords:['정원'],exclude_keywords:['환경영향'],min_budget_amount:50000000,business_categories:['기술용역','일반용역']};
const lh={orderExpectYr:'2027',orderExpectMonth:'5',bsnsNm:'정원 조성 조사설계 용역',cstrtnJobGbNm:'용역',orderDeptChusilnm:'공원사업부',odrplanDesignAmt:'70,000,000',aprvlDt:'2026-12-01',odrplanCtrctMedNm:'일반경쟁'};
const kw={ordgYearMonth:'202705',tndrPblancNm:'정원 조성 조사설계 용역',cntrctDivNm:'용역',requstDeptNm:'사업부',cntrwkam:'70.5',ctrmthdNm:'일반경쟁'};
const jsonResponse=items=>new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items,totalCount:items.length}}}));
test('source registry and browser storage keep institution data and optional keys separate, preserving the existing G2B key',()=>{
  assert.deepEqual(PLAN_PROVIDERS.map(r=>r.label),['나라장터','LH공사','수자원공사']);assert.equal(planStateKey('g2b'),'saman.plans.web.v1.state');assert.equal(new Set(PLAN_PROVIDERS.map(r=>planStateKey(r.id))).size,3);
});
test('selected start month includes exactly its two following months across years',()=>{
  assert.deepEqual(futurePlanRange(config,now),{start:'2027-05',end:'2027-07',months:3});assert.equal(futurePlanRange({...config,plan_start_month:'2027-11'},now).end,'2028-01');assert.equal(futurePlanRange({...config,plan_start_month:'2026-11'},now).end,'2027-01');assert.throws(()=>futurePlanRange({...config,plan_start_month:'2025-11'},now));
});
test('LH mapping uses official won units, preserves budget changes under one identity, and excludes works/materials',()=>{
  const row=normalizePublicPlan(lh,'lh');assert.equal(row.budget,70000000);assert.equal(row.planMonth,'2027-05');assert.equal(row.officialNumber,false);assert.equal(row.id,normalizePublicPlan({...lh,odrplanDesignAmt:'90000000'},'lh').id);assert.equal(normalizePublicPlan({...lh,cstrtnJobGbNm:'시설공사'},'lh'),null);
  assert.equal(normalizePublicPlan({...lh,cstrtnSumAmt:'0'},'lh').budget,70000000);
  assert.equal(normalizePlan(JSON.parse(JSON.stringify(row))).id,row.id);assert.ok(planDetailUrl(row).startsWith('/api/plans/lh-open?'));assert.ok(!row.link.includes('serviceKey'));
});
test('K-water million-won amounts convert to won before shared budget conditions',()=>{
  const row=normalizePublicPlan(kw,'kwater');assert.equal(row.budget,70500000);assert.equal(normalizePublicPlan({...kw,cntrwkam:'1,234.5'},'kwater').budget,1234500000);assert.equal(row.date,'');assert.equal(row.officialNumber,false);assert.equal(planDetailUrl(row),'https://ebid.kwater.or.kr/');assert.notEqual(row.id,normalizePublicPlan(lh,'lh').id);assert.equal(normalizePlan(JSON.parse(JSON.stringify(row))).id,row.id);
});
test('links reject hostile hosts and credentials, using official identifiers only when supplied',()=>{
  const row=normalizePublicPlan({...lh,odrplanNum:'2600063649',link:'javascript:alert(1)'},'lh');assert.ok(row.link.includes('OrderPlanDetailCmd.dev?odrplanNum=2600063649'));assert.equal(new URL(planDetailUrl({...row,link:'https://evil.example/'})).hostname,'ebid.lh.or.kr');
});
test('G2B always supplies mandatory posting dates, including fresh and old forecast-only browser states',async()=>{
  for(const state of [initialState(),{...initialState(),plan_query_mode:'forecast-only'}]){
    const calls=[],items=['one','two'].map(orderPlanUntyNo=>({orderPlanUntyNo,bizNm:'정원 계획',orderYear:'2027',orderMnth:'05',sumOrderAmt:70000000,bsnsDivNm:'기술용역'}));
    const rows=await fetchPlanRecords(config,'synthetic',state,{now,pauseMs:0,fetchImpl:async input=>{
      const url=new URL(input);calls.push(url);const start=url.searchParams.get('inqryBgnDt'),end=url.searchParams.get('inqryEndDt');
      if(!start||!end)return new Response(JSON.stringify({response:{header:{resultCode:'00'}}}),{status:500});
      assert.equal(url.searchParams.get('orderBgnYm'),'202705');assert.equal(url.searchParams.get('orderEndYm'),'202707');
      assert.match(start,/^\d{12}$/);assert.match(end,/^\d{12}$/);
      const selected=start.slice(0,8)<='20261208'&&end.slice(0,8)>='20261208',page=Number(url.searchParams.get('pageNo'));
      return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:selected?[items[page-1]]:[],totalCount:selected?2:0}}}));
    }});
    assert.equal(calls.length,28);assert.equal(rows.length,2);assert.equal(rows.coverage.queryMode,'posted-required');
  }
});
test('HTTP failures and missing response bodies never replace the saved list with an empty success',async()=>{
  const existing=normalizePlan({orderPlanUntyNo:'kept',bizNm:'정원 계획',orderYear:'2027',orderMnth:'05',sumOrderAmt:70000000,bsnsDivNm:'기술용역'});
  for(const status of [200,500]){
    const state={...initialState(),records:{[existing.id]:existing},events:[{key:existing.id,detected_at:now.toISOString(),read:true}],known_keys:[existing.id],initial_sync_pending:false,last_success_at:now.toISOString()},before=structuredClone(state);let calls=0;
    await assert.rejects(fetchPlanRecords(config,'synthetic',state,{now,pauseMs:0,fetchImpl:async input=>{
      assert.ok(new URL(input).searchParams.get('inqryBgnDt'));calls++;
      return calls===1?jsonResponse([]):new Response(JSON.stringify({response:{header:{resultCode:'00'}}}),{status});
    }}),e=>e.code==='API_HTTP'&&e.message.includes('기존 목록은 유지'));
    assert.equal(calls,2);assert.deepEqual(state,before);
  }
});
test('K-water queries only the selected three months, following all pages and applying exclusions after unit conversion',async()=>{
  const calls=[];const rows=await fetchPublicPlanRecords({...config,plan_provider:'kwater'},'synthetic',futurePlanRange(config,now),{pauseMs:0,fetchImpl:async(url,options)=>{assert.equal(url,'/api/plans/query');const body=JSON.parse(options.body);calls.push(body);assert.equal(body.start,'2027-05');assert.equal(body.end,'2027-07');const items=body.month==='2027-05'?(body.page===1?[kw]:[{...kw,tndrPblancNm:'정원 환경영향평가'}]):[];return new Response(JSON.stringify({status:200,raw:JSON.stringify({response:{header:{resultCode:'00'},body:{items,totalCount:body.month==='2027-05'?2:0}}})}));}});
  assert.deepEqual(calls.map(r=>r.month),['2027-05','2027-05','2027-06','2027-07']);assert.equal(rows.length,1);assert.equal(rows[0].budget,70500000);assert.equal(rows.coverage.allPostings,true);
});
test('strict relay constructs only the chosen official API and rejects arbitrary hosts, invalid spans and pages',()=>{
  const input={provider:'lh',key:'synthetic%2Bkey',start:'2027-05',end:'2027-07',page:1},result=planUpstream(input);assert.equal(result.url.hostname,'apis.data.go.kr');assert.equal(result.url.pathname,'/B552555/OpenOrdergPlanLis/getOpenOrdergPlanLis');assert.equal(result.url.searchParams.get('serviceKey'),'synthetic+key');
  assert.equal(planUpstream({...input,provider:'kwater',month:'2027-06'}).url.searchParams.get('searchDt'),'202706');
  for(const bad of [{provider:'evil'},{start:'2027-13'},{end:'2027-08'},{page:0},{provider:'kwater',month:'2027-04'}])assert.throws(()=>planUpstream({...input,...bad}));
});
test('LH resolver links to an exact single public match and falls back safely on ambiguous or unavailable results',async()=>{
  const html="<table><tr onclick=\"fn_viewDetail('2600063649','20')\"><td>용역</td><td>정원 조성 조사설계 용역</td></tr></table>";
  const direct=await resolveLhPlan(lh.bsnsNm,'2027-05',{requestImpl:async()=>({status:200,raw:html})});assert.ok(direct.includes('odrplanNum=2600063649'));
  for(const raw of [html.replace(lh.bsnsNm,'다른 사업'),html+html.replace('2600063649','2600063650')])assert.ok((await resolveLhPlan(lh.bsnsNm,'2027-05',{requestImpl:async()=>({status:200,raw})})).includes('OrderPlanListCmd.dev?'));
});
test('provider context and links survive both participation projections and source retention',()=>{
  const row=normalizePublicPlan(lh,'lh'),candidate=participationCandidate(participationCandidate(row,'plans'),'plans');assert.equal(candidate.planProvider,'lh');assert.equal(candidate.officialNumber,false);assert.ok(candidate.link.startsWith('/api/plans/lh-open?'));
  const state=mergePlans(initialState(),[normalizePublicPlan(kw,'kwater')],now).state;assert.equal(mergePlans(state,[],now,{coverage:{full:true,allPostings:true,forecast:futurePlanRange(config,now)}}).state.events.length,0);
});
test('relay requires a valid portal session and never returns an upstream-echoed service key',async()=>{
  const portalConfig=JSON.parse(await readFile(new URL('../assets/portal-config.json',import.meta.url),'utf8')),key=await passwordKey('1357',portalConfig.salt,portalConfig.iterations),session=JSON.stringify(await makeSession('검증 사용자',key));
  portalConfig.verifier=await keyVerifier(key);let requested=0;const handler=createPublicPlanHandler({portalConfig,requestImpl:async()=>{requested++;return {status:403,raw:'error synthetic-private-key'};}});
  async function request(proof){const req=Readable.from([JSON.stringify({provider:'lh',key:'synthetic-private-key',start:'2027-05',end:'2027-07',page:1})]);req.method='POST';req.headers={'x-saman-local':'1','content-type':'application/json','x-saman-session':proof};const res=new EventEmitter();res.writeHead=(code)=>res.status=code;res.end=value=>{res.body=value;res.writableEnded=true;};await handler(req,res,new URL('http://127.0.0.1/api/plans/query'));return res;}
  assert.equal((await request('invalid')).status,401);assert.equal(requested,0);const result=await request(session);assert.equal(result.status,200);assert.equal(result.body.includes('synthetic-private-key'),false);assert.equal(requested,1);
});
test('provider permission errors identify the correct service without reflecting API credentials',()=>{
  assert.throws(()=>parsePublicPlanResponse(JSON.stringify({OpenAPI_ServiceResponse:{cmmMsgHeader:{returnReasonCode:'30'}}}),403,'kwater'),e=>e.code==='API_30'&&e.message.includes('수자원공사'));
});
