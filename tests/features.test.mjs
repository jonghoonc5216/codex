import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {initialState,validateConfig} from '../core.mjs';
import {bidPeriodQuery,fetchBidYear} from '../bids.mjs';
import {normalizePlan,planPostedRange,planQuerySignature,fetchPlanRecords,visiblePlanRecords} from '../plans.mjs';
import {verifyParticipationCode} from '../participation-core.mjs';
import {lofinChunks,lofinForm,parseLofinResponse,normalizeLofin,fetchLofinContracts} from '../lofin-core.mjs';
import {searchLofin} from '../scripts/lofin-proxy.mjs';
import {TOOLS,alertStoreKey} from '../tools.mjs';
const defaults=JSON.parse(await readFile(new URL('../assets/defaults.json',import.meta.url),'utf8'));
const config={...validateConfig(defaults,defaults),search_keywords:['공원'],exclude_keywords:['환경영향'],min_budget_amount:50000000,plan_months:6};
const now=new Date('2026-12-09T03:00:00Z');
const plan=(id,published='N')=>({orderPlanUntyNo:id,orderYear:'2027',orderMnth:'03',bizNm:'공원 조성 기본계획',orderInsttNm:'시험 발주기관',bsnsDivNm:'기술용역',sumOrderAmt:'70000000',nticeDt:'2026-12-09 09:00:00',ntceNticeYn:published,cntrctMthdNm:'일반경쟁'});
const item=(id,date='20260610',title='정원 설계')=>({lafCd:'4415000',ctrtLdgrMngNo:id,dataCrtYmd:'20260611',smzCtrtYmd:date,ctrtTrgtNm:title,ctrtKndNm:'용역',lafNm:'충청남도 공주시',zonNm:'충남',ctrtTotTottAmt:'70000000',cltNm:'(주)삼안',ctrtMthNm:'일반경쟁',sbcYn:'N'});

test('manual periods use 1/3/6/12 months ending on the chosen date, including leap years',()=>{
  for(const [months,start] of [[1,'2026-11-10'],[3,'2026-09-10'],[6,'2026-06-10'],[12,'2025-12-10']])assert.equal(bidPeriodQuery({keyword:'정원',months},now).start,start);
  assert.equal(bidPeriodQuery({keyword:'정원',months:1,end:'2024-03-31'},now).start,'2024-03-01');
  for(const input of [{months:2},{months:1,end:'2026-12-10'},{months:1,end:'2026-02-30'}])assert.throws(()=>bidPeriodQuery({keyword:'정원',...input},now));
});
test('a one-month manual search makes five seven-day requests instead of a whole-year search',async()=>{
  const calls=[];const result=await fetchBidYear(config,'synthetic-key',{keyword:'공원',months:1},{now,pauseMs:0,fetchImpl:async input=>{calls.push(new URL(input));return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:[],totalCount:0}}}));}});
  assert.equal(calls.length,5);assert.equal(result.months,1);assert.equal(calls[0].searchParams.get('inqryBgnDt'),'202611100000');assert.equal(calls.at(-1).searchParams.get('inqryEndDt'),'202612092359');
});
test('new menus have the requested order and their alert histories stay separate',()=>{
  assert.deepEqual(TOOLS.map(tool=>tool.id),['prespec','bids','plans','participation','contracts']);assert.equal(new Set(['prespec','bids','plans'].map(alertStoreKey)).size,3);
});
test('plan normalization uses forecast month, official total budget, announcement state and safe detail link',()=>{
  const row=normalizePlan({...plan('P1'),orderPlanDtlUrl:'javascript:alert(1)'});assert.equal(row.planMonth,'2027-03');assert.equal(row.budget,70000000);assert.equal(row.method,'일반경쟁');assert.equal(row.date,'2026-12-09T09:00:00+09:00');assert.ok(row.link.startsWith('https://www.g2b.go.kr/link/PRPA015_01/'));
  assert.equal(visiblePlanRecords([row,normalizePlan(plan('P2','Y'))],config,{months:6,hidePublished:true,now}).length,1);
  assert.equal(visiblePlanRecords([row],config,{months:1,now}).length,0);
});
test('plan list requests respect the one-month posting limit while covering future forecast months across years',async()=>{
  const calls=[];const rows=await fetchPlanRecords(config,'synthetic-key',{...initialState(),plan_query_mode:'posted-required'},{now,pauseMs:0,fetchImpl:async input=>{const url=new URL(input);calls.push(url);assert.equal(url.searchParams.get('orderBgnYm'),'202612');assert.equal(url.searchParams.get('orderEndYm'),'202705');return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:[plan('P1')],totalCount:1}}}));}});
  assert.equal(calls.length,27);assert.equal(rows.length,1);assert.equal(planPostedRange(config,now).start,'2024-12-10');
  for(const url of calls){const day=name=>{const value=url.searchParams.get(name);return Date.parse(value.slice(0,4)+'-'+value.slice(4,6)+'-'+value.slice(6,8));};assert.ok((day('inqryEndDt')-day('inqryBgnDt'))/86400000<=27);}
  assert.notEqual(planQuerySignature(config),planQuerySignature({...config,search_keywords:['정원']}));
});
test('plan incremental updates overlap three days and service approval errors identify the correct service',async()=>{
  const calls=[];await fetchPlanRecords(config,'synthetic-key',{...initialState(),plan_query_mode:'posted-required',plan_query:planQuerySignature(config,now),plan_full_refresh_at:'2026-12-08T02:00:00Z',last_success_at:'2026-12-08T02:00:00Z'},{now,pauseMs:0,fetchImpl:async input=>{calls.push(new URL(input));return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:[],totalCount:0}}}));}});assert.equal(calls[0].searchParams.get('inqryBgnDt'),'202612050000');
  await assert.rejects(fetchPlanRecords(config,'synthetic-key',{...initialState(),plan_query_mode:'posted-required'},{now,pauseMs:0,fetchImpl:async()=>new Response(JSON.stringify({OpenAPI_ServiceResponse:{cmmMsgHeader:{returnReasonCode:'30'}}}),{status:403})}),error=>error.code==='API_30'&&error.message.includes('발주계획현황서비스'));
});
test('participation requires its separate password and does not accept the portal common code',async()=>{
  assert.equal(await verifyParticipationCode('8889'),true);for(const value of ['6488','8888','','88890'])assert.equal(await verifyParticipationCode(value),false);
});
test('lofin response parser reads JSON as data even when a title contains bracket/semicolon or script-like text',()=>{
  const row=item('one','20260610','정원 ]; <script>no execution</script>');const html='var list = '+JSON.stringify([row])+"; let totalCount = Number('154');";
  const parsed=parseLofinResponse(html);assert.equal(parsed.items[0].ctrtTrgtNm,row.ctrtTrgtNm);assert.equal(parsed.total,154);assert.throws(()=>parseLofinResponse('<html>upstream error</html>'));
});
test('lofin requests preserve desktop source mappings and split long periods without gaps',()=>{
  const chunks=lofinChunks('2026-06-09','2026-12-09');assert.equal(chunks[0].start,'2026-06-09');assert.equal(chunks.at(-1).end,'2026-12-09');assert.equal(chunks.length,6);
  const form=lofinForm({region:'경기',kind:'용역',keyword:'정원'},chunks[0],2);assert.equal(form.inqCap,'41');assert.equal(form.srchCndDvSubCd,'2');assert.equal(form.curPage,'2');
  const row=normalizeLofin(item('one'));assert.equal(row.source,'lofin');assert.equal(row.date,'2026-06-10');assert.equal(row.amount,70000000);assert.ok(row.link.startsWith('/api/lofin/detail?'));
});
test('lofin relay reads subsequent pages rather than silently stopping at the first desktop-sized result',async()=>{
  const pages=[];const result=await searchLofin({keyword:'정원',region:'전국',kind:'용역',start:'2026-06-09',end:'2026-07-09'},{requestImpl:async(url,options)=>{
    if(!options.body)return {html:'',cookies:'session=synthetic'};
    const form=new URLSearchParams(options.body);pages.push(form.get('curPage'));assert.equal(options.cookie,'session=synthetic');const rows=form.get('curPage')==='1'?[item('one'),item('two')]:[item('three')];return {html:'var list = '+JSON.stringify(rows)+"; let totalCount = Number('3');"};
  }});assert.deepEqual(pages,['1','2']);assert.equal(result.rows.length,3);assert.equal(result.truncated,false);
});
test('lofin browser integration sends only search parameters to the local relay and reports missing relay clearly',async()=>{
  const query={keyword:'정원',region:'전국',kind:'용역',start:'2026-06-09',end:'2026-07-09'};
  const result=await fetchLofinContracts(query,{fetchImpl:async(url,options)=>{assert.equal(url,'/api/lofin/contracts');assert.equal(options.headers['X-Saman-Local'],'1');assert.ok(!options.body.includes('api_key'));return new Response(JSON.stringify({rows:[normalizeLofin(item('one'))]}));}});assert.equal(result.rows.length,1);
  await assert.rejects(fetchLofinContracts(query,{fetchImpl:async()=>new Response('Not found',{status:404})}),/중계 서버/);
});
test('new screen resources and imported modules exist before publication',async()=>{
  for(const name of ['plans.html','participation.html','plans.mjs','participation.mjs','lofin-core.mjs']){
    const source=await readFile(new URL('../'+name,import.meta.url),'utf8');for(const match of source.matchAll(/(?:src|href)="\.\/([^"?#]+)|from '\.\/([^'?#]+)/g))await assert.doesNotReject(readFile(new URL('../'+(match[1]||match[2]),import.meta.url)));
  }
});
