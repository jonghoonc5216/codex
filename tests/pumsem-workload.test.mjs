import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appliedWorkload } from '../품셈내역/workload-rules.mjs';

const row = (label,values,factor='①',extras={}) => ({label,values,factor,...extras});

test('엑셀처럼 직급별 반올림 후 업무별·직급별 작업량을 합산한다',()=>{
  const rows = [
    row('1. 조사분석',[]),
    row('1.1 조사',[0.1,0.1,null,0,null],'①',{adjustments:['㉮']}),
    row('1.2 분석',[0.1,null,null,null,null],'①',{adjustments:['㉮']}),
    row('2.1 성과품',[0.1,0.1,0.1,0.1,0.1],'②'),
  ];
  const result = appliedWorkload(rows,{coefficients:{'①':1,'②':1,'㉮':1},ratio:0.5,digits:1});
  assert.deepEqual(result.detail.map(({values})=>values),[
    [],
    [0.1,0.1,'',0,'',0.2],
    [0.1,'','','','',0.1],
    [0.1,0.1,0.1,0.1,0.1,0.5],
  ]);
  assert.deepEqual(result.totals,[0.3,0.2,0.1,0.1,0.1]);
  assert.equal(result.total,0.8);
});

test('국토계획은 조사계수와 괄호 안 기술사 기준을 원본 행에 적용한다',()=>{
  const rows = [
    row('1.1 현황조사',[null,1.25,null,null,null],'①',{alternative:1}),
    row('2.1 기본구상',[null,1.25,2,null,null]),
    {label:'5. 종합평가',values:[],referenceValues:[0,0,0,null,null]},
  ];
  const result = appliedWorkload(rows,{
    kind:'national',coefficients:{'①':1,'①(조사)':0.5},ratio:0.5,digits:2,useAlternative:true,
  });
  assert.deepEqual(result.detail.map(({values})=>values),[
    [0.31,'','','','',0.31],
    ['',0.63,1,'','',1.63],
    [],
  ]);
  assert.deepEqual(result.totals,[0.31,0.63,1,'','']);
  assert.equal(result.total,1.94);
});

test('입력 대기 업무는 합계에서 빼고 실제 0과 구분한다',()=>{
  const first = row('1.1 면적 업무',[0,0.5,null,null,null]);
  const second = row('2.1 정액 업무',[0.25,null,null,null,null],'②');
  const calculation = {coefficients:{'①':null,'②':1},ratio:1,digits:2};
  const partial = appliedWorkload([first,second],calculation);
  assert.deepEqual(partial.detail[0],{values:['–','–','','','','–'],pending:true});
  assert.deepEqual(partial.totals,[0.25,'','','','']);
  assert.equal(partial.total,0.25);
  assert.equal(partial.pending,1);
  assert.equal(appliedWorkload([first],calculation).total,null);
  calculation.coefficients['①'] = 0;
  assert.deepEqual(appliedWorkload([first],calculation).detail[0].values,[0,0,'','','',0]);
});
