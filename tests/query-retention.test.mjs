import test from 'node:test';
import assert from 'node:assert/strict';
import {canReuseQuery,initialState,merge} from '../core.mjs';
import {normalizeBid,pruneBidState} from '../bids.mjs';
import {normalizePlan,visiblePlanRecords} from '../plans.mjs';
const now=new Date('2026-12-09T03:00:00Z'),successAt=now.toISOString(),done={signature:'same',successAt,at:+now};
test('repeat checks reuse only the same successful result for less than sixty seconds',()=>{
  assert.equal(canReuseQuery(done,'same',successAt,+now+59999),true);
  for(const [completed,signature,success,at]of [[null,'same',successAt,+now],[done,'changed',successAt,+now],[done,'same',null,+now],[done,'same','2026-12-09T04:00:00Z',+now],[done,'same',successAt,+now+60000],[done,'same',successAt,+now-1]])assert.equal(canReuseQuery(completed,signature,success,at),false);
});
test('seven-day bid expiry removes hidden contents even when discovered just today, retaining only dedupe IDs',()=>{
  const record=(number,date)=>normalizeBid({bidNtceNo:number,bidNtceNm:'공원 용역',bidNtceDt:date+' 09:00:00',asignBdgtAmt:70000000});
  const state=merge(initialState(),[record('old','2026-12-02'),record('boundary','2026-12-03'),record('today','2026-12-09')],1,now).state;
  const next=pruneBidState(state,now);assert.deepEqual(Object.keys(next.records).sort(),['bid:boundary:000','bid:today:000']);assert.ok(next.known_keys.includes('bid:old:000'));assert.equal(state.events.length,3);
  assert.equal(pruneBidState(next,new Date('2026-12-09T15:00:00Z')).records['bid:boundary:000'],undefined);
});
test('future list sorts by forecast year-month descending, then newer posting within the same month',()=>{
  const plan=(number,month,date)=>normalizePlan({orderPlanUntyNo:number,orderYear:month.slice(0,4),orderMnth:month.slice(5),bizNm:'공원 계획',bsnsDivNm:'기술용역',nticeDt:date});
  const config={search_keywords:[],exclude_keywords:[],business_categories:[],min_budget_amount:0,plan_months:12};
  const items=[plan('jan','2027-01','2026-12-09 09:00:00'),plan('may-older','2027-05','2026-02-01 09:00:00'),plan('may-newer','2027-05','2026-12-01 09:00:00')];
  assert.deepEqual(visiblePlanRecords(items,config,{now}).map(r=>r.number),['may-newer','may-older','jan']);
});
