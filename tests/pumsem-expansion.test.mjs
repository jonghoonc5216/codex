import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { environmentPlan } from '../품셈내역/environment-workload.mjs';
import { quantityPlan } from '../품셈내역/quantity-workload.mjs';

const read = kind => JSON.parse(readFileSync(new URL(`../품셈내역/${kind}-catalog.json`,import.meta.url),'utf8'));

test('배포 원본 네 개와 해당 표의 해시 및 항목 수가 일치한다',()=>{
  for (const [kind,count,pages] of [
    ['disaster',18,276],['traffic',48,231],['traffic-evaluation',1,5],['environment-impact',3,87],
  ]) {
    const pdf = readFileSync(new URL(`../품셈내역/${kind}-standard.pdf`,import.meta.url));
    const catalog = read(kind);
    assert.equal(createHash('sha256').update(pdf).digest('hex'),catalog.pdfHash);
    assert.equal(catalog.entries.length,count);
    assert.equal(catalog.pageCount,pages);
  }
});

test('교통영향평가는 별표의 직급별 투입인원과 사업·지역·약식 가중치를 적용한다',()=>{
  const entry = read('traffic-evaluation').entries[0];
  const rates = Array(8).fill(100000);
  const values = {
    scope:100000,'basis-scope':100000,'project-kind':1,region:1,simulation:1,construction:1,
  };
  const plan = quantityPlan(entry,values,null,rates);
  assert.equal(plan.missing,undefined);
  assert.equal(plan.rows.length,150);
  assert.equal(plan.subtotal,22020000);
  assert.equal(plan.total,55490400);
  const short = quantityPlan(entry,{...values,scope:200000,'project-kind':0,'road-weight':1.1,
    region:.7,'assessment-mode':.7},null,rates);
  assert.equal(short.fields.find(({key})=>key==='project-factor').value,1.1);
  assert.ok(short.fields.filter(({key})=>key.startsWith('review-')).every(({hidden})=>hidden));
  assert.ok(Math.abs(short.subtotal-22020000*2**.4*1.1*.7*.7)<100);
  const review = quantityPlan(entry,{...values,'assessment-mode':2},null,rates);
  assert.equal(review.missing.key,'review-1');
});

test('교통 표준품셈은 계획별 인구 하한과 총칙의 반올림 기준을 적용한다',()=>{
  const {entries} = read('traffic');
  const entry = entries.find(({code})=>code==='2-3');
  const plan = quantityPlan(entry,{population:40000},null,Array(8).fill(100000));
  assert.equal(plan.missing,undefined);
  assert.equal(plan.fields.find(({key})=>key==='①').value,.8);
  assert.equal(entry.rounding,1);
  assert.equal(entries.find(({code})=>code==='5-3').rounding,2);
});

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

test('2024년 환경영향평가 면·선·점 사업의 원단위와 보정식을 연결한다',()=>{
  const kind = 'environment-impact';
  const {entries,pdfHash} = read(kind);
  const values = {ecosystem:'1.2','landscape-review':'1','health-review':'1','water-review':'1.4',
    'standard-area':100000,harbor:'0','new-length':2,extension:5,'standard-length':5};
  for (const [entry,reference,expected] of entries.map((entry,i)=>[entry,[23,40,57][i],[.81,.91,1][i]])) {
    const plan = environmentPlan(kind,entry,pdfHash,values,50000);
    assert.equal(entry.factorPages[0],reference);
    assert.equal(plan.results.find(({symbol})=>symbol==='②').value,expected);
  }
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
