import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {normalizeBid,fetchBidRecords,bidDetailUrl,visibleBidRecords,fetchBidYear,bidYearQuery,bidRecentRange,bidSearchTerms} from '../bids.mjs';
import {initialState,merge,validateConfig,parseKeywords} from '../core.mjs';
import {alertStoreKey,TOOLS} from '../tools.mjs';
import {normalizeContract,contractDetailUrl,filterContracts,companySummary,fetchContracts,validateContractQuery,regionMatches,subtractMonths,contractText,restoreContractRows} from '../contracts-core.mjs';
const defaults=JSON.parse(await readFile(new URL('../assets/defaults.json',import.meta.url),'utf8')),config=validateConfig(defaults,defaults);
const now=new Date('2026-12-01T05:00:00Z');
test('five tools retain their menu order and alert histories do not collide',()=>{
  assert.deepEqual(TOOLS.map(t=>t.id),['prespec','bids','plans','participation','contracts']);
  assert.notEqual(alertStoreKey('bids'),alertStoreKey('prespec'));
  assert.equal(alertStoreKey('prespec'),'saman.prespec.web.v2.state');
});
test('bid normalization uses bid announcement and closing times and keeps announcement order',()=>{
  const r=normalizeBid({bidNtceNo:'R26BK123',bidNtceOrd:'001',bidNtceNm:'공원 설계 용역',bidNtceDt:'2026-12-01 09:00:00',bidClseDt:'2026-12-15 10:00:00',opninRgstClseDt:'2026-12-02 11:00:00',asignBdgtAmt:'70,000,000'});
  assert.equal(r.id,'bid:R26BK123:001');assert.equal(r.deadline,'2026-12-15T10:00:00+09:00');assert.equal(r.date,'2026-12-01T09:00:00+09:00');assert.equal(r.budget,70000000);
  assert.notEqual(r.id,normalizeBid({...r,order:'002'}).id);
});
test('unsafe bid detail URLs are replaced by a known official link',()=>{
  for(const link of ['javascript:alert(1)','https://evil.example/?key=x','https://user:pass@www.g2b.go.kr/'])assert.equal(new URL(bidDetailUrl({number:'abc',order:'001',link})).hostname,'www.g2b.go.kr');
  assert.equal(bidDetailUrl({link:'http://www.g2b.go.kr/link/test'}),'https://www.g2b.go.kr/link/test');
});
test('main bid requests always cover the latest seven calendar days regardless of the last saved query',async()=>{
  const calls=[];const rows=await fetchBidRecords(config,'synthetic+key=',{...initialState(),last_success_at:'2026-11-15T00:00:00Z'},{now,fetchImpl:async(url,options)=>{calls.push(new URL(url));assert.equal(options.credentials,'omit');return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:[{bidNtceNo:'B1',bidNtceOrd:'000',bidNtceNm:'공원 설계',bidNtceDt:'2026-12-01 09:00:00',asignBdgtAmt:70000000}],totalCount:1}}}));}});
  assert.equal(calls.length,1);assert.equal(rows.length,1);assert.equal(calls[0].searchParams.get('inqryBgnDt'),'202611250000');assert.equal(calls[0].searchParams.get('inqryEndDt'),'202612012359');
  for(const url of calls){assert.equal(url.pathname,'/1230000/ad/BidPublicInfoService02/getBidPblancListInfoServc02');assert.equal(url.searchParams.get('serviceKey'),'synthetic+key=');const start=url.searchParams.get('inqryBgnDt'),end=url.searchParams.get('inqryEndDt'),day=v=>Date.parse(v.slice(0,4)+'-'+v.slice(4,6)+'-'+v.slice(6,8));assert.ok((day(end)-day(start))/86400000<=6);}
});
test('bid API permission errors identify the bid service without exposing the key',async()=>{
  await assert.rejects(fetchBidRecords(config,'private-not-output',initialState(),{now,fetchImpl:async()=>new Response(JSON.stringify({OpenAPI_ServiceResponse:{cmmMsgHeader:{returnReasonCode:'30',returnAuthMsg:'private-not-output'}}}),{status:403})}),error=>error.message.includes('입찰공고정보서비스')&&!error.message.includes('private-not-output'));
});
test('changed bid exclusions immediately hide saved records without changing their stored read state or retention',()=>{
  const records=[
    {...normalizeBid({bidNtceNo:'B1',bidNtceNm:'공원 환경영향평가 용역',asignBdgtAmt:70000000}),read:false,detectedAt:'2026-11-30T01:00:00Z'},
    {...normalizeBid({bidNtceNo:'B2',bidNtceNm:'공원 환경 영향 검토 용역',asignBdgtAmt:70000000}),read:true,detectedAt:'2026-11-30T02:00:00Z'},
    {...normalizeBid({bidNtceNo:'B3',bidNtceNm:'공원 조성 설계 용역',asignBdgtAmt:70000000}),read:false,detectedAt:'2026-11-30T03:00:00Z'}
  ];
  const before=structuredClone(records),changed={...config,exclude_keywords:['환경영향']};
  assert.deepEqual(visibleBidRecords(records,changed).map(r=>r.number),['B3']);
  assert.deepEqual(records,before);
  assert.equal(visibleBidRecords(records,{...changed,exclude_keywords:[]}).length,3);
  assert.equal(visibleBidRecords(records,{...changed,exclude_keywords:['공원']}).length,0);
});
test('bid lists use descending announcement time rather than discovery or response order and put undated records last',()=>{
  const row=(number,date,detectedAt)=>({...normalizeBid({bidNtceNo:number,bidNtceNm:'공원 설계',bidNtceDt:date,asignBdgtAmt:70000000}),detectedAt});
  const records=[row('B2','2026-12-01 10:00:00','2026-12-01T00:00:00Z'),row('B1','2026-11-30 18:00:00','2026-12-02T00:00:00Z'),row('B3','2026-12-01 10:00:00','2026-11-30T00:00:00Z'),row('B9','','2026-12-03T00:00:00Z')];
  const before=records.map(r=>r.number);
  assert.deepEqual(visibleBidRecords(records,config).map(r=>r.number),['B3','B2','B1','B9']);
  assert.deepEqual(records.map(r=>r.number),before);
});
test('incoming bid records also exclude environmental-impact titles with or without spacing',async()=>{
  const rows=await fetchBidRecords({...config,exclude_keywords:['환경영향']},'synthetic-key',initialState(),{now,fetchImpl:async()=>new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:[
    {bidNtceNo:'B1',bidNtceNm:'공원 환경영향평가 용역',bidNtceDt:'2026-12-01 09:00:00',asignBdgtAmt:70000000},
    {bidNtceNo:'B2',bidNtceNm:'공원 환경 영향 검토 용역',bidNtceDt:'2026-12-01 09:00:00',asignBdgtAmt:70000000},
    {bidNtceNo:'B3',bidNtceNm:'공원 조성 설계 용역',bidNtceDt:'2026-12-01 09:00:00',asignBdgtAmt:70000000}
  ],totalCount:3}}}))});
  assert.deepEqual(rows.map(r=>r.number),['B3']);
});
test('61 saved notices with seven excluded titles produce exactly 54 recent rows and include already closed bids',()=>{
  const rows=Array.from({length:61},(_,i)=>normalizeBid({bidNtceNo:'B'+i,bidNtceNm:`공원 ${i>=54?'환경 영향평가':'설계'} ${i}`,bidNtceDt:'2026-11-25 00:00:00',bidClseDt:'2026-11-26 09:00:00',asignBdgtAmt:70000000}));
  rows.push({...rows[0],id:'old',number:'old',date:'2026-11-24T23:59:00+09:00'},{...rows[0],id:'future',number:'future',date:'2026-12-02T00:00:00+09:00'});
  const result=visibleBidRecords(rows,{...config,exclude_keywords:['환경영향']},{recentDays:7,now});
  assert.equal(result.length,54);assert.ok(result.every(r=>!r.title.includes('환경')));assert.ok(result.every(r=>Date.parse(r.deadline)<+now));
  assert.deepEqual(bidRecentRange(new Date('2026-11-30T15:01:00Z')),{start:'2026-11-25',end:'2026-12-01'});
});
test('year searches split the entire requested year into seven-day windows and use the typed keyword instead of saved include terms',async()=>{
  const calls=[],items=[
    {bidNtceNo:'Y1',bidNtceNm:'교량 설계',bidNtceDt:'2025-01-02 09:00:00',asignBdgtAmt:70000000},
    {bidNtceNo:'Y2',bidNtceNm:'교량 설계',bidNtceDt:'2025-12-30 10:00:00',asignBdgtAmt:80000000},
    {bidNtceNo:'Y3',bidNtceNm:'교량 환경 영향평가',bidNtceDt:'2025-06-10 11:00:00',asignBdgtAmt:90000000}
  ];
  const result=await fetchBidYear({...config,search_keywords:['공원'],exclude_keywords:['환경영향']},'synthetic-key',{keyword:'교량',year:2025},{now,pauseMs:0,fetchImpl:async input=>{
    const url=new URL(input);calls.push(url);assert.equal(url.pathname,'/1230000/ad/BidPublicInfoService02/getBidPblancListInfoServcPPSSrch02');assert.equal(url.searchParams.get('bidNtceNm'),'교량');
    const day=v=>v.slice(0,4)+'-'+v.slice(4,6)+'-'+v.slice(6,8),start=day(url.searchParams.get('inqryBgnDt')),end=day(url.searchParams.get('inqryEndDt'));
    assert.ok((Date.parse(end)-Date.parse(start))/86400000<=6);const selected=items.filter(r=>r.bidNtceDt.slice(0,10)>=start&&r.bidNtceDt.slice(0,10)<=end);
    return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:selected,totalCount:selected.length}}}));
  }});
  assert.equal(calls.length,53);assert.equal(calls[0].searchParams.get('inqryBgnDt'),'202501010000');assert.equal(calls.at(-1).searchParams.get('inqryEndDt'),'202512312359');assert.deepEqual(result.records.map(r=>r.number),['Y2','Y3','Y1']);
});
test('year query rejects missing keywords and future years, limits current year to today, and cancellation does not return partial success',async()=>{
  assert.deepEqual(bidYearQuery({keyword:'교량',year:2026},now),{keyword:'교량',year:2026,start:'2026-01-01',end:'2026-12-01'});
  for(const input of [{keyword:'',year:2025},{keyword:'교량',year:2027}])assert.throws(()=>bidYearQuery(input,now));
  const controller=new AbortController();let calls=0;
  await assert.rejects(fetchBidYear(config,'synthetic-key',{keyword:'교량',year:2025},{now,pauseMs:0,signal:controller.signal,fetchImpl:async()=>{if(++calls===2)controller.abort();return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:[],totalCount:0}}}));}}),error=>error.code==='CANCELLED');assert.equal(calls,2);
});
test('manual comma-separated terms require every term in the same title, including after pagination and with optional filters disabled',async()=>{
  const items=[
    {bidNtceNo:'AND-1',bidNtceNm:'남해 지방정원 조성 기본계획'},
    {bidNtceNo:'AND-2',bidNtceNm:'남해 공원 조성 용역'},
    {bidNtceNo:'AND-3',bidNtceNm:'다른 지역 지방정원 조성'},
    {bidNtceNo:'AND-4',bidNtceNm:'지방 정원 조성 남해 설계 환경영향평가'}
  ].map(item=>({...item,bidNtceDt:'2026-01-02 09:00:00',asignBdgtAmt:1000000}));
  for(const keyword of ['남해, 지방정원','지방정원，남해']){
    const calls=[];
    const result=await fetchBidYear({...config,min_budget_amount:90000000,exclude_keywords:['환경영향']},'synthetic-key',{keyword,year:2026,applyFilters:false},{now,pauseMs:0,fetchImpl:async input=>{
      const url=new URL(input);calls.push(url);assert.equal(url.searchParams.get('bidNtceNm'),bidSearchTerms(keyword)[0]);
      const selected=url.searchParams.get('inqryBgnDt')==='202601010000'?items:[],page=Number(url.searchParams.get('pageNo'));
      return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:selected.slice((page-1)*2,page*2),totalCount:selected.length}}}));
    }});
    assert.deepEqual(result.records.map(row=>row.number),['AND-4','AND-1']);assert.equal(calls.length,49);
    assert.equal(result.keyword,keyword);
  }
});
test('manual keyword parsing ignores empty comma entries, preserves phrases, and rejects a separator-only query',()=>{
  assert.deepEqual(bidSearchTerms(' 남해, 지방정원,,남해， '),['남해','지방정원']);
  assert.deepEqual(bidSearchTerms('남해 지방정원'),['남해 지방정원']);
  assert.throws(()=>bidYearQuery({keyword:' , ， ',year:2026},now));
});
test('saved keyword lists support comma, full-width comma and line breaks without splitting phrases by spaces',()=>{
  assert.deepEqual(parseKeywords('환경영향\n감리，위탁;환경 영향'),['환경영향','감리','위탁','환경 영향']);
  const result=validateConfig({...config,exclude_keywords:['환경영향\n감리，위탁']},defaults);assert.deepEqual(result.exclude_keywords,['환경영향','감리','위탁']);
});
test('bid pagination follows the actual returned record count when the server returns a smaller page',async()=>{
  let calls=0;const rows=await fetchBidRecords(config,'synthetic-key',initialState(),{now,pauseMs:0,fetchImpl:async()=>{
    calls++;return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:[{bidNtceNo:'P'+calls,bidNtceNm:'공원 설계',bidNtceDt:'2026-12-01 09:00:00',asignBdgtAmt:70000000}],totalCount:2}}}));
  }});assert.equal(calls,2);assert.equal(rows.length,2);
});
test('year search can explicitly include titles and budgets excluded by the main-list settings',async()=>{
  const result=await fetchBidYear({...config,min_budget_amount:90000000,exclude_keywords:['환경영향']},'synthetic-key',{keyword:'교량',year:2026,applyFilters:false},{now,pauseMs:0,fetchImpl:async()=>new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:[{bidNtceNo:'UNFILTERED',bidNtceNm:'교량 환경영향평가',bidNtceDt:'2026-01-02 09:00:00',asignBdgtAmt:1000000}],totalCount:1}}}))});
  assert.equal(result.records.length,1);
});
test('the manual bid screen contains closing time but no automatic-query controls',async()=>{
  const html=await readFile(new URL('../bids.html',import.meta.url),'utf8');
  assert.ok(html.includes('입찰 마감일시'));assert.ok(!html.includes('의견 마감일시'));
  for(const id of ['pause-button','interval','start-hour','end-hour','weekdays','hours-only','auto-status'])assert.ok(!html.includes(`id="${id}"`),id);
});
const item=(number,company,amount,date='20261201')=>({bizNo:number,bizOrd:'00',bizNm:'공원 조성 설계',pbancInstUntyGrpNm:'충청북도 청주시',dmstUntyGrpNm:'충청북도 청주시',prcmBsneAreaNm:'기술용역',prcmBsneAreaCd:'조070003',ctrtSrchItm01:date,ctrtSrchItm14:company,ctrtAmt:amount,bidCtrtMthdNm:'일반경쟁'});
test('contract fields and detailed links match the existing desktop search',()=>{
  const r=normalizeContract(item('R26TA1','주식회사 삼안','70,000,000'));
  assert.equal(r.agency,'충청북도 청주시');assert.equal(r.region,'충북');assert.equal(r.date,'2026-12-01');assert.equal(r.amount,70000000);
  const url=new URL(contractDetailUrl(item('R26TA1','삼안',1)));assert.equal(url.searchParams.get('ctrtNo'),'R26TA1');assert.equal(url.searchParams.get('ctrtChgOrd'),'00');assert.equal(url.hostname,'www.g2b.go.kr');
  assert.equal(regionMatches(r,'충북'),true);assert.equal(regionMatches(r,'전남'),false);
});
test('contract search highlights and numeric entities become plain titles and company names',()=>{
  const row=normalizeContract({...item('markup','&#40;주&#41;삼안',70000000),bizNm:'&#x27;&lt;b&gt;정원&lt;/b&gt;의 삶&#x27; 및 <b>정원</b> 설계 &amp; 조성'});
  assert.equal(row.title,"'정원의 삶' 및 정원 설계 & 조성");assert.equal(row.company,'(주)삼안');
  assert.equal(contractText('&amp;lt;b&amp;gt;정원&amp;lt;/b&amp;gt;&nbsp;계획'),'정원 계획');
  assert.equal(contractText('&#x1F333; 정원, 면적 < 100'),'🌳 정원, 면적 < 100');
  assert.doesNotThrow(()=>contractText('&#99999999; &#xD800;'));
});
test('previously cached contract rows are cleaned without losing dates, amounts, links or company grouping',()=>{
  const cached=[{...normalizeContract(item('cached','삼안',70000000)),title:'서울 &lt;b&gt;정원&lt;/b&gt; 설계',company:'&#40;주&#41;삼안',agency:'서울특별시 &amp; 공원사업소'},null];
  const before=structuredClone(cached),restored=restoreContractRows(cached);
  assert.equal(restored.length,1);assert.equal(restored[0].title,'서울 정원 설계');assert.equal(restored[0].agency,'서울특별시 & 공원사업소');
  for(const field of ['id','number','date','amount','link'])assert.equal(restored[0][field],cached[0][field]);
  assert.equal(filterContracts(restored,{title:'정원',company:'삼안'}).length,1);
  assert.equal(companySummary(restored)[0].company,'삼안');assert.deepEqual(cached,before);assert.deepEqual(restoreContractRows(restored),restored);
});
test('contract filters apply exclusions and million-won thresholds before company rankings',()=>{
  const rows=[normalizeContract(item('1','(주)삼안',60000000)),normalizeContract(item('2','주식회사 삼안',40000000)),normalizeContract({...item('3','다른업체',80000000),bizNm:'공원 감리'})];
  const filtered=filterContracts(rows,{amount:'50'},'감리');assert.deepEqual(filtered.map(r=>r.number),['1']);
  const ranked=companySummary(rows);assert.equal(ranked[0].company,'삼안');assert.equal(ranked[0].total,100000000);assert.equal(ranked[0].count,2);
  assert.throws(()=>filterContracts(rows,{amount:'wrong'}));
});
test('contract fetch is keyless, paginates, and enforces the actual contract date range',async()=>{
  let calls=0;const result=await fetchContracts({keyword:'공원',region:'충북',kind:'용역',start:'2026-12-01',end:'2026-12-01'},{fetchImpl:async(url,options)=>{calls++;assert.equal(options.method,'POST');assert.equal(options.credentials,'omit');const body=JSON.parse(options.body);assert.equal(body.dlSrchParamM.bizNm,'공원');assert.ok(!options.body.includes('serviceKey'));return new Response(JSON.stringify({ErrorCode:0,dlSetParamM:{totalSize:101},dlTotalSrchL:calls===1?[item('1','삼안',70000000),item('old','업체',80000000,'20251101')]:[item('2','업체',80000000)]}));}});
  assert.equal(calls,2);assert.deepEqual(result.rows.map(r=>r.number),['1','2']);
});
test('contract date presets clamp month-end and invalid query dates are rejected',()=>{
  assert.equal(subtractMonths('2026-08-31',6),'2026-02-28');assert.equal(subtractMonths('2024-02-29',12),'2023-02-28');
  for(const q of [{keyword:'',start:'2026-12-01',end:'2026-12-01'},{keyword:'공원',start:'2026-12-02',end:'2026-12-01'},{keyword:'공원',start:'2026-02-31',end:'2026-12-01'}])assert.throws(()=>validateContractQuery(q));
});
test('published HTML and module imports refer to files present in the source tree',async()=>{
  const files=['index.html','prespec.html','bids.html','contracts.html','app.mjs','shell.mjs','bids.mjs','bid-search.mjs','contracts.mjs','contracts-core.mjs'];
  for(const file of files){const source=await readFile(new URL('../'+file,import.meta.url),'utf8');for(const match of source.matchAll(/(?:src|href)="\.\/([^"?#]+)|from '\.\/([^'?#]+)/g)){const target=match[1]||match[2];await assert.doesNotReject(readFile(new URL('../'+target,import.meta.url)),file+' -> '+target);}}
});
