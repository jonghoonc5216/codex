import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { initialState, normalize, merge, prune, removeSelected, parseResponse, fetchRecords, migrateConfig, validateConfig, inSchedule, automaticQueryDue, kstDay, formatAnnouncementDate, formatBudgetInput, parseBudgetInput } from '../core.mjs';
import { makeXlsx } from '../xlsx.mjs';
const defaults=JSON.parse(await readFile(new URL('../assets/defaults.json',import.meta.url),'utf8'));
const config=validateConfig(defaults,defaults);
const now=new Date('2026-11-30T03:00:00Z');
const record=(number,title='공원 조성 설계 용역')=>normalize({bfSpecRgstNo:number,prdctClsfcNoNm:title,asignBdgtAmt:'70000000',dminsttNm:'시험기관',bfSpecRgstDt:'202611301000',opninRgstClseDt:'202612071800'});
test('first query displays existing notices silently, a later new number triggers a new event',()=>{
  const first=merge(initialState(),[record('100')],1,now);assert.equal(first.baseline,true);assert.equal(first.added,0);assert.equal(first.loaded,1);assert.equal(first.state.events.length,1);assert.equal(first.state.events[0].read,true);assert.equal(first.state.records['spec:100'].title,'공원 조성 설계 용역');
  const second=merge(first.state,[record('100'),record('101')],1,now);assert.equal(second.added,1);assert.equal(second.state.events.length,2);assert.equal(second.state.events.find(e=>e.key==='spec:101').read,false);
  assert.deepEqual(first.newKeys,[]);assert.deepEqual(second.newKeys,['spec:101']);
  assert.equal(merge(second.state,[record('101','공원 조성 변경')],1,now).added,0);
});
test('the old 26-result empty baseline can be explicitly loaded without new alerts',()=>{
  const records=Array.from({length:26},(_,i)=>record(String(i+100)));
  const old={...initialState(),initial_sync_pending:false,known_keys:records.map(r=>r.id),last_query_count:26,last_success_at:now.toISOString()};
  const ordinary=merge(old,records,1,now);assert.equal(ordinary.state.events.length,0);
  const recovered=merge(old,records,1,now,{includeExisting:true});
  assert.equal(recovered.loaded,26);assert.equal(recovered.added,0);assert.equal(Object.keys(recovered.state.records).length,26);assert.ok(recovered.state.events.every(e=>e.read));
  assert.deepEqual(recovered.newKeys,[]);
  const repeated=merge(JSON.parse(JSON.stringify(recovered.state)),records,1,now);assert.equal(repeated.loaded,0);assert.equal(repeated.added,0);assert.equal(repeated.state.events.length,26);
});
test('initial existing notice details are refreshed without resetting read state or age',()=>{
  const first=merge(initialState(),[record('100')],1,now);const detected=first.state.events[0].detected_at;
  first.state.events[0].read=false;
  const next=merge(first.state,[record('100','공원 설계 변경')],1,new Date(+now+3600000));
  assert.equal(next.added,0);assert.equal(next.state.records['spec:100'].title,'공원 설계 변경');assert.equal(next.state.events[0].detected_at,detected);assert.equal(next.state.events[0].read,false);
});
test('retention at the seven-day boundary removes both read and unread contents and keeps identities',()=>{
  const s=initialState();s.initial_sync_pending=false;
  const a=merge(s,[record('a')],1,new Date(+now-7*86400000));
  const b=merge(a.state,[record('b')],1,new Date(+now-6*86400000));b.state.events.find(e=>e.key==='spec:a').read=true;
  const result=prune(b.state,1,now);assert.deepEqual(result.events.map(e=>e.key),['spec:b']);assert.equal(result.records['spec:a'],undefined);assert.ok(result.known_keys.includes('spec:a'));
  assert.equal(merge(result,[record('a'),record('b')],1,now).added,0);
});
test('selected deletion persists through serialization and re-query',()=>{
  const s=initialState();s.initial_sync_pending=false;const result=merge(s,[record('100'),record('101')],1,now);
  const deleted=JSON.parse(JSON.stringify(removeSelected(result.state,['spec:100'])));
  assert.equal(deleted.events.length,1);assert.equal(deleted.records['spec:100'],undefined);assert.equal(merge(deleted,[record('100'),record('101')],1,now).added,0);
});
test('manually reloading deleted notices is silent and preserves remaining unread notices',()=>{
  const first=merge(initialState(),[record('100')],1,now);
  const second=merge(first.state,[record('100'),record('101')],1,now);
  const deleted=removeSelected(second.state,['spec:100']);
  const recovered=merge(deleted,[record('100'),record('101')],1,now,{includeExisting:true});
  assert.equal(recovered.loaded,1);assert.equal(recovered.added,0);
  assert.equal(recovered.state.events.find(e=>e.key==='spec:100').read,true);
  assert.equal(recovered.state.events.find(e=>e.key==='spec:101').read,false);
});
test('JSON and XML authentication errors expose useful codes without reflected keys',()=>{
  for(const raw of ['<OpenAPI_ServiceResponse><returnReasonCode>30</returnReasonCode><returnAuthMsg>secret-key</returnAuthMsg></OpenAPI_ServiceResponse>',JSON.stringify({OpenAPI_ServiceResponse:{cmmMsgHeader:{returnReasonCode:'30',returnAuthMsg:'secret-key'}}})]){
    assert.throws(()=>parseResponse(raw,403),e=>e.code==='API_30'&&!e.message.includes('secret-key'));
  }
  assert.throws(()=>parseResponse(JSON.stringify({response:{header:{resultCode:'22'},body:{}}})),/일일/);
});
test('raw and encoded alternate keys are sent to the official endpoint without double encoding',async()=>{
  for(const key of ['other+person/key=',encodeURIComponent('other+person/key=')]){
    const calls=[];const rows=await fetchRecords(config,key,initialState(),{now,fetchImpl:async(url,options)=>{calls.push(new URL(url));assert.equal(options.credentials,'omit');return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items:[{bfSpecRgstNo:'200',prdctClsfcNoNm:'공원 조성 설계',asignBdgtAmt:60000000}],totalCount:1}}}));}});
    assert.equal(calls[0].searchParams.get('serviceKey'),'other+person/key=');assert.equal(calls[0].origin,'https://apis.data.go.kr');assert.equal(rows.length,1);
  }
});
test('pagination, includes, excludes, minimum budget, and endpoint deduplication',async()=>{
  let calls=0;const result=await fetchRecords(config,'synthetic-test-key',initialState(),{now,fetchImpl:async()=>{calls++;return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{totalCount:4,items:calls===1?[{bfSpecRgstNo:'1',prdctClsfcNoNm:'공원 설계',asignBdgtAmt:60000000},{bfSpecRgstNo:'2',prdctClsfcNoNm:'공원 감리',asignBdgtAmt:60000000},{bfSpecRgstNo:'3',prdctClsfcNoNm:'공원 용역',asignBdgtAmt:10000000}]:[{bfSpecRgstNo:'4',prdctClsfcNoNm:'조경 설계',asignBdgtAmt:80000000}]}}}));}});
  assert.equal(calls,2);assert.deepEqual(result.map(r=>r.number),['1','4']);
});
test('business schedule uses Korea time and manual queries need not use this gate',()=>{
  assert.equal(kstDay(new Date('2026-11-29T16:00:00Z')),'2026-11-30');
  assert.equal(inSchedule(config,now),true);assert.equal(inSchedule(config,new Date('2026-11-29T03:00:00Z')),false);
  assert.equal(inSchedule({...config,auto_enabled:false},now),false);
});
test('configuration validates weeks, timing and removes credentials before backup',()=>{
  assert.equal(config.api_key,undefined);assert.throws(()=>validateConfig({...config,retention_weeks:0},defaults));
  assert.throws(()=>validateConfig({...config,notification:{...config.notification,start_hour:20,end_hour:8}},defaults));
});
test('60-minute default upgrades the old 5-minute default once and preserves user intervals',()=>{
  assert.equal(config.notification.interval_seconds,3600);
  const old={...config,notification:{...config.notification,interval_seconds:300}};delete old.notification_defaults_revision;
  const migrated=migrateConfig(old,defaults);assert.equal(migrated.notification.interval_seconds,3600);assert.equal(old.notification.interval_seconds,300);
  const custom={...old,notification:{...old.notification,interval_seconds:600}};assert.equal(migrateConfig(custom,defaults).notification.interval_seconds,600);
  const chosen={...migrated,notification:{...migrated.notification,interval_seconds:300}};assert.equal(migrateConfig(chosen,defaults).notification.interval_seconds,300);
});
test('automatic checks become due at 60 minutes, honoring pause and business hours',()=>{
  const last=+now;
  assert.equal(automaticQueryDue(config,last,last+59*60000+59999),false);
  assert.equal(automaticQueryDue(config,last,last+60*60000),true);
  assert.equal(automaticQueryDue({...config,auto_enabled:false},last,last+60*60000),false);
  assert.equal(automaticQueryDue(config,last,Date.parse('2026-11-30T11:00:00Z')),false);
});
test('comma-separated minimum budget round-trips exactly and rejects invalid amounts',()=>{
  assert.equal(formatBudgetInput(10000000),'10,000,000');assert.equal(formatBudgetInput('10,000,000'),'10,000,000');
  assert.equal(parseBudgetInput('10,000,000'),10000000);assert.equal(parseBudgetInput('0'),0);
  assert.equal(formatBudgetInput('0001000'),'1,000');assert.equal(formatBudgetInput(''),'');
  for(const value of ['-100','1.5','10만원','','10000000000000000'])assert.throws(()=>parseBudgetInput(value));
  const changed=validateConfig({...config,min_budget_amount:parseBudgetInput('10,000,000')},defaults);assert.equal(changed.min_budget_amount,10000000);
});
test('announcement time uses API registration time rather than receipt or discovery time',()=>{
  const r=normalize({bfSpecRgstNo:'date-test',prdctClsfcNoNm:'공원 설계',rgstDt:'2026-11-28 00:11:20',rcptDt:'2026-11-28 00:13:25'});
  assert.equal(r.date,'2026-11-28T00:11:00+09:00');assert.equal(formatAnnouncementDate(r.date),'2026-11-28 00:11');
  assert.equal(formatAnnouncementDate('2026-11-28'),'2026-11-28 (시간 미제공)');assert.equal(formatAnnouncementDate(''),'미제공');
  assert.equal(normalize({rcptDt:'2026-11-28 00:13:25'}).date,'');
});
test('Excel export uses literal strings for formulas, supports Korean and freezes the header',async()=>{
  const bytes=makeXlsx([['사업명','금액'],['=HYPERLINK("https://invalid.example")',70000000],['삼안 & 공원',null]]);
  assert.equal(new DataView(bytes.buffer).getUint32(0,true),0x04034b50);
  const raw=new TextDecoder().decode(bytes);assert.ok(raw.includes('inlineStr'));assert.ok(raw.includes('ySplit="1"'));assert.ok(!raw.includes('<f>'));
  await mkdir(new URL('./output/',import.meta.url),{recursive:true});await writeFile(new URL('./output/verification.xlsx',import.meta.url),bytes);
});
