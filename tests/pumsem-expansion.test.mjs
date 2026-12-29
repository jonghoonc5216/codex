import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { environmentPlan } from '../품셈내역/environment-workload.mjs';
import { quantityPlan } from '../품셈내역/quantity-workload.mjs';

const read = kind => JSON.parse(readFileSync(new URL(`../품셈내역/${kind}-catalog.json`,import.meta.url),'utf8'));

test('소규모 환경영향평가에 면적 구간과 선택한 보정 조건을 반영한다',()=>{
  const kind = 'environment-small';
  const {entries,pdfHash} = read(kind);
  const values = {ecosystem:'1.2','landscape-review':'1','health-review':'1','water-review':'1.4'};
  const plan = environmentPlan(kind,entries[0],pdfHash,values,50000);
  const result = Object.fromEntries(plan.results.map(({symbol,value})=>[symbol,value]));
  assert.deepEqual(result,{'①':1,'②':.66,'③':.66,'㉮':1.2,'㉯':1,'㉰':1,'㉱':1.4});
  assert.equal(environmentPlan(kind,entries[0],'different',values,50000),null);
  assert.equal(plan.workbook.inputs.filter(({projectArea})=>projectArea).length,1);
});

test('측량에서 사업면적과 측량 직종 단가를 사용하고 간접비를 합산한다',()=>{
  const entry = read('survey').entries.find(({code})=>code==='9-3-1');
  const values = Object.fromEntries(entry.resources.map(row=>['rate-'+row.rateKey,'10000']));
  const plan = quantityPlan(entry,{...values,ratio:'50','direct-expenses':'1000'},50000,[]);
  assert.equal(plan.fields.find(({key})=>key==='area-adjustment').value,1.2);
  assert.equal(plan.missing,undefined);
  assert.equal(plan.subtotal,144750);
  assert.equal(plan.overhead,159225);
  assert.equal(plan.technical,60795);
  assert.equal(plan.total,365770);
});

test('토질 설치 품은 수량과 인력별 단가에 연동하고 공란을 확인한다',()=>{
  const entry = read('geotechnical').entries[0];
  assert.equal(quantityPlan(entry,{},null,[]).missing.key,'sites');
  const values = {sites:'2','rate-보링공':'120000','rate-특별인부':'100000','rate-보통인부':'90000'};
  assert.equal(quantityPlan(entry,values,null,[]).total,620000);
});
