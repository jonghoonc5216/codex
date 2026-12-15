import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {matches,parseKeywords,validateConfig,normalize,merge,initialState,fetchRecords,filterNoticeRecords} from '../core.mjs';
import {normalizeBid,visibleBidRecords,fetchBidRecords,fetchBidYear,bidYearFilters} from '../bids.mjs';

const defaults=JSON.parse(await readFile(new URL('../assets/defaults.json',import.meta.url),'utf8'));
const config={...validateConfig(defaults,defaults),search_keywords:['공원','정원','BIM'],exclude_keywords:['환경영향','감리'],min_budget_amount:50000000};
const now=new Date('2026-12-09T03:00:00Z');
const rawBid=(number,title)=>({bidNtceNo:number,bidNtceOrd:'000',bidNtceNm:title,bidNtceDt:'2026-12-09 09:00:00',asignBdgtAmt:70000000});
const rawSpec=(number,title)=>({bfSpecRgstNo:number,prdctClsfcNoNm:title,rgstDt:'2026-12-09 09:00:00',asignBdgtAmt:70000000});

test('include terms accept spaced phrases, full-width letters, Hangul normalization and case consistently',()=>{
  for(const [title,term] of [['지방 정원 설계','지방정원'],['지방\u200b정원 설계','지방정원'],['bim 설계','BIM'],['ＢＩＭ 설계','BIM'],['공원 설계'.normalize('NFD'),'공원']]){
    const conditions={...config,search_keywords:[term]};
    assert.equal(matches(normalizeBid(rawBid('include',title)),conditions),true,title);
    assert.equal(matches(normalize(rawSpec('include',title)),conditions),true,title);
  }
  assert.equal(matches(normalizeBid(rawBid('different','교량 설계')),config),false);
});

test('saved prespec notices are hidden immediately by changed conditions and return without losing read state or age',()=>{
  const original=merge(initialState(),[normalize(rawSpec('normal','공원 기본계획')),normalize(rawSpec('impact','공원 환경 영향평가'))],1,now).state;
  const before=structuredClone(original),records=original.events.map(event=>({...original.records[event.key],read:event.read,detectedAt:event.detected_at}));
  const visible=filterNoticeRecords(records,config);
  assert.deepEqual(visible.map(row=>row.number),['normal']);
  const restored=filterNoticeRecords(records,{...config,exclude_keywords:[]});
  assert.equal(restored.length,2);assert.equal(restored[1].read,true);assert.equal(restored[1].detectedAt,now.toISOString());
  assert.deepEqual(original,before);
  assert.equal(filterNoticeRecords(records,{...config,search_keywords:['교량']}).length,0);
});

test('prespec pagination uses actual received rows when the API caps page size below the requested size',async()=>{
  let calls=0;
  const rows=await fetchRecords(config,'synthetic-key',initialState(),{now,fetchImpl:async()=>new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:[rawSpec(String(++calls),'공원 설계')],totalCount:2}}}))});
  assert.equal(calls,2);assert.equal(rows.length,2);
});

test('manual search candidates allow filters to tighten, relax and toggle without rerunning the API or using main include terms',async()=>{
  let calls=0;
  const result=await fetchBidYear({...config,search_keywords:['교량']},'synthetic-key',{keyword:'공원',year:2026,applyFilters:true},{now,pauseMs:0,keepCandidates:true,fetchImpl:async input=>{
    calls++;const first=new URL(input).searchParams.get('inqryBgnDt')==='202601010000';
    const items=first?[rawBid('keep','공원 설계'),rawBid('drop','공원 환경 영향평가')].map(row=>({...row,bidNtceDt:'2026-01-02 09:00:00'})):[];
    return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items,totalCount:items.length}}}));
  }});
  assert.equal(result.records.length,1);assert.equal(result.candidates.length,2);
  const requestCount=calls;
  assert.equal(visibleBidRecords(result.candidates,bidYearFilters(config,false)).length,2);
  assert.equal(visibleBidRecords(result.candidates,bidYearFilters({...config,exclude_keywords:['공원']},true)).length,0);
  assert.equal(visibleBidRecords(result.candidates,bidYearFilters(config,true)).length,1);
  assert.equal(calls,requestCount);
});

test('manual searches keep small, zero and missing budgets regardless of global amount or optional exclusions',async()=>{
  const raw=[
    ['small','공원 소규모 설계',1000000],['zero','공원 설계',0],['unknown','공원 예산 미제공 설계',null],
    ['large','공원 기본계획',90000000],['excluded','공원 환경 영향평가',2000000]
  ].map(([id,title,amount])=>({...rawBid(id,title),asignBdgtAmt:amount}));
  const fetchImpl=async input=>{
    const query=new URL(input).searchParams,day='20261209';
    const items=query.get('inqryBgnDt').slice(0,8)<=day&&query.get('inqryEndDt').slice(0,8)>=day?raw:[];
    return Response.json({response:{header:{resultCode:'00'},body:{items,totalCount:items.length}}});
  };
  assert.deepEqual(new Set(visibleBidRecords(raw.map(normalizeBid),config).map(r=>r.number)),new Set(['unknown','large']));
  for(const amount of [50000000,9000000000])for(const applyFilters of [undefined,false,true]){
    const settings={...config,min_budget_amount:amount},before=structuredClone(settings);
    const result=await fetchBidYear(settings,'synthetic-key',{keyword:'공원',months:1,applyFilters},{now,pauseMs:0,keepCandidates:true,fetchImpl});
    const expected=applyFilters===true?['small','zero','unknown','large']:['small','zero','unknown','large','excluded'];
    assert.deepEqual(new Set(result.records.map(r=>r.number)),new Set(expected));
    assert.deepEqual(new Set(visibleBidRecords(result.candidates,bidYearFilters(settings,applyFilters)).map(r=>r.number)),new Set(expected));
    assert.deepEqual(settings,before);
  }
});

test('exclusion wins over an included term despite spaces, invisible characters or highlight tags',()=>{
  for(const title of ['공원 환경 영향평가','공원 환경\u200b영향평가','공원 환경<b>영향</b>평가','공원 환경&lt;b&gt;영향&lt;/b&gt;평가','공원 환경&#50689;&#54693;평가','공원 설계 감리']){
    assert.equal(matches(normalizeBid(rawBid('excluded',title)),config),false,title);
    assert.equal(matches(normalize(rawSpec('excluded',title)),config),false,title);
  }
});

test('keyword lists accept common comma/semicolon variants without splitting phrases on ordinary spaces',()=>{
  assert.deepEqual(parseKeywords(' 공원；정원、조경，도시 재생\n환경 영향;\u200b '),['공원','정원','조경','도시 재생','환경 영향']);
});

test('live bid responses and previously saved bid lists use the same include/exclude decision',async()=>{
  const raw=[rawBid('keep','지방 정원 기본계획'),rawBid('drop1','공원 환경\u200b영향평가'),rawBid('drop2','공원 환경<b>영향</b>평가'),rawBid('drop3','교량 설계')];
  const rows=await fetchBidRecords(config,'synthetic-key',initialState(),{now,pauseMs:0,fetchImpl:async()=>new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:raw,totalCount:raw.length}}}))});
  const cached=raw.map(normalizeBid).map(row=>({...row,read:true,detectedAt:now.toISOString()}));
  assert.deepEqual(rows.map(row=>row.number),['keep']);
  assert.deepEqual(visibleBidRecords(cached,config,{recentDays:7,now}).map(row=>row.number),['keep']);
});

test('prespec API filtering also handles copied keywords and highlighted titles',async()=>{
  const raw=[rawSpec('keep','지방 정원 설계'),rawSpec('drop','공원 환경<b>영향</b>평가')];
  const rows=await fetchRecords(config,'synthetic-key',initialState(),{now,fetchImpl:async()=>new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:raw,totalCount:raw.length}}}))});
  assert.deepEqual(rows.map(row=>row.number),['keep']);
});

test('year search keeps its AND terms and deliberately bypasses the main include list',async()=>{
  const raw=[rawBid('keep','남해 지방 정원 설계'),rawBid('drop','남해 지방정원 환경\u200b영향평가'),rawBid('one','남해 공원 설계')];
  const response=async input=>{
    const url=new URL(input),items=url.searchParams.get('inqryBgnDt')==='202601010000'?raw.map(row=>({...row,bidNtceDt:'2026-01-02 09:00:00'})):[];
    return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items,totalCount:items.length}}}));
  };
  const result=await fetchBidYear({...config,search_keywords:['교량']},'synthetic-key',{keyword:'남해, 지방정원',year:2026,applyFilters:true},{now,pauseMs:0,fetchImpl:response});
  assert.deepEqual(result.records.map(row=>row.number),['keep']);
  const unfiltered=await fetchBidYear(config,'synthetic-key',{keyword:'남해, 지방정원',year:2026,applyFilters:false},{now,pauseMs:0,fetchImpl:response});
  assert.deepEqual(new Set(unfiltered.records.map(row=>row.number)),new Set(['keep','drop']));
});
