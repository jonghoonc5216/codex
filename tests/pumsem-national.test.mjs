import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { nationalPlan, nationalWorksheet } from '../품셈내역/national-workload.mjs';

const catalog = JSON.parse(readFileSync(new URL('../품셈내역/national-catalog.json',import.meta.url)));
const plan = (index, values={}, area=null) => nationalPlan(catalog.entries[index],catalog.pdfHash,values,area);
const result = (calculation, symbol='①') => calculation.results.find(factor=>factor.symbol===symbol);

test('국토계획 원본의 모든 변환 항목과 산정 유형을 계산한다',()=>{
  let supported = 0;
  for (const [index, entry] of catalog.entries.entries()) {
    if (entry.reviewOnly) continue;
    supported++;
    const visit = (values={}) => {
      const calculation = plan(index,values,500_000_000);
      assert.ok(calculation.reviewed,entry.title);
      const pending = calculation.controls.find(control=>!Object.hasOwn(values,control.key));
      if (pending) {
        const options = pending.choices?.map(([value])=>value) ?? ['5'];
        for (const value of options) visit({...values,[pending.key]:value});
        return;
      }
      assert.ok(calculation.results.every(factor=>Number.isFinite(factor.value) && factor.value >= 0),entry.title);
      const workbook = nationalWorksheet(calculation);
      for (const {expression} of Object.values(workbook.formulas)) {
        if (!expression) continue;
        for (const match of expression.matchAll(/\$L\$(\d+)/g)) {
          assert.ok(workbook.inputs[Number(match[1])-2],entry.title);
        }
      }
    };
    visit();
  }
  assert.equal(supported,83);
});

test('사업면적을 연결하고 원본의 하한과 반올림을 적용한다',()=>{
  const development = plan(79,{},10_000);
  assert.deepEqual(development.controls,[]);
  assert.equal(result(development).value,0.2);
  assert.equal(result(plan(79,{},500_000)).value,1);
  const workbook = nationalWorksheet(development);
  assert.equal(workbook.inputs[0].projectArea,true);
  assert.equal(workbook.formulas['①'].expression,'=ROUND(((MAX($L$2,30000)/500000)^0.6),1)');
  assert.equal(result(plan(34,{},50_000),'④').value,0.6);
  assert.equal(result(plan(34,{},50_001),'④').value,1);
});

test('인구 및 거리 산정은 필요한 입력만 표시한다',()=>{
  const redevelopment = plan(3,{population:'200,000'});
  assert.deepEqual(redevelopment.controls.map(({key})=>key),['population']);
  assert.equal(result(redevelopment).value,2.3);
  assert.equal(result(plan(3,{population:'1.5'})).missing,'population');
  const facility = plan(78,{measurement:'1',distance:'20'});
  assert.deepEqual(facility.controls.map(({key})=>key),['measurement','distance']);
  assert.equal(result(facility).value,4);
  const facilityByArea = plan(78,{measurement:'0',distance:'20'},1_000_000);
  assert.deepEqual(facilityByArea.controls.map(({key})=>key),['measurement']);
  assert.equal(result(facilityByArea).value,4);
});

test('조사면적은 별도 산정 선택 시에만 입력받고 사업면적 계수와 구분한다',()=>{
  const sameArea = plan(54,{local_body:'0'},100_000_000);
  assert.deepEqual(sameArea.controls.map(({key})=>key),['local_body','survey_scope']);
  assert.equal(result(sameArea,'①(조사)').value,1);
  const distinct = plan(54,{local_body:'0',survey_scope:'1',survey_area:'25,000,000'},100_000_000);
  assert.equal(result(distinct).value,1);
  assert.equal(result(distinct,'①(조사)').value,0.5);
  assert.ok(nationalWorksheet(distinct).formulas['①(조사)'].expression.includes('$L$3'));
});

test('다른 판본에는 공용 원본 전용 자동 산식을 적용하지 않는다',()=>{
  const different = nationalPlan(catalog.entries[78],'another-pdf',{},100_000);
  assert.deepEqual(different.controls.map(({key})=>key),['①']);
  assert.equal(different.reviewed,false);
  assert.equal(result(different).value,null);
  assert.equal(result(different,'②').value,1);
});
