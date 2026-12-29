import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indemnityFee, indemnityPreview, netServiceAmount, roadFee } from '../품셈내역/fee-preview.mjs';
import { standardRates } from '../품셈내역/indemnity.mjs';

test('도로 설계 대가는 엑셀의 보간, 동시 발주 배수, 적용금액 절사를 따른다',()=>{
  const gross = 1_650_000_000;
  assert.deepEqual(roadFee('basic',gross),{net:1_500_000_000,rate:3.55,amount:54_200_000});
  assert.deepEqual(roadFee('detailed',gross),{net:1_500_000_000,rate:5.81,amount:88_100_000});
  assert.deepEqual(roadFee('interpolation',gross),{net:1_500_000_000,rate:8.42,amount:127_300_000});
  assert.equal(roadFee('basic',550_000_000).rate,3.78);
  assert.equal(roadFee('detailed',2_200_000_000).rate,5.47);
  assert.equal(roadFee('detailed',660_000_000_000).rate,2.05);
  assert.equal(roadFee('basic',null),null);
});

test('순용역금액에 업무별 인건비와 제경비, 기술료 및 엑셀 적용단위가 반영된다',()=>{
  const detail = [{values:[0.5,'','','','',0.5]},{values:[0.5,'','','','',0.5]}];
  const labor = [100005,100000,100000,100000,100000];
  assert.equal(netServiceAmount({detail,pending:0},labor),250000);
  assert.equal(netServiceAmount({detail,pending:1},labor),null);
  assert.equal(netServiceAmount({detail,pending:0},[100005,null,100000,100000,100000]),null);
});

test('공제료를 분석과 실시설계 구간별로 계산하고 합산한다',()=>{
  const result = indemnityPreview([600_000_000,1_500_000_000,1000],{
    profile:standardRates,
    settings:{analysis:{days:1460},design:{days:1460}},
    groups:['analysis','design','exclude'],
  });
  assert.equal(result.analysis.amount,3_286_000);
  assert.equal(result.analysis.rate.toFixed(3),'0.548');
  assert.equal(result.design.amount,9_315_000);
  assert.equal(result.design.rate.toFixed(3),'0.621');
  assert.equal(result.total,12_601_000);
});

test('미입력이나 50억원 초과 견적 대기 시 합계를 확정하지 않는다',()=>{
  const pending = indemnityPreview([null,100_000_000],{
    profile:standardRates,settings:{},groups:['analysis','design'],
  });
  assert.equal(pending.analysis.pending,true);
  assert.equal(pending.design.amount,570_000);
  assert.equal(pending.total,null);
  assert.equal(indemnityFee(5_000_000_001,standardRates.analysis).needsQuote,true);
  assert.equal(indemnityFee(5_000_000_001,standardRates.analysis,{quote:1_234_567}).amount,1_234_567);
});
