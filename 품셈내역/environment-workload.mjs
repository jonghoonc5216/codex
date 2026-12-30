import { numeric } from './workload-rules.mjs?v=fields1';

const editions = {
  'environment-small':'072f5c2e4148cd7d608c4edce5305015fbdb91a32e041f7c7c19563c2b3ab18d',
  'environment-impact':'ab64500f0aa4ab329a6b6721da4925a46df0376fbb9ec32f7295e7d09a7611f1',
  'environment-strategic':'6bb78a7b4f2bf82d7b17d2cecf00e6d1c8c3f35a9de9770b47b181f4fb4c83bc',
};
const area = {key:'area',label:'사업면적 (㎡)',projectArea:true,min:1};
const length = {key:'length',label:'대상연장 (km)',min:0.000001};
const standardArea = {key:'standard-area',label:'부록Ⅱ 기준면적 (㎡)',min:1};
const standardLength = {key:'standard-length',label:'부록Ⅱ 기준연장 (km)',min:0.000001};
const years = {key:'survey-years',label:'사후환경영향조사 기간 (년)',min:0.000001};
const visits = {key:'survey-visits',label:'동·식물상 조사횟수 (회/년)',integer:true,min:1};
const regions = {key:'regions',label:'관련 기초자치단체 수',integer:true,min:1};
const condition = (key,label,first,second,a=1,b=1) => ({key,label,choices:[[String(a),first],[String(b),second]]});
const ecosystem = condition('ecosystem','동·식물상 조사 특성','생태·자연도 2·3등급','1등급 또는 별도관리지역',1,1.2);
const landscapeReview = condition('landscape-review','자연경관심의','미대상','대상',1,2);
const healthReview = condition('health-review','건강영향평가','미대상','대상',1,1.15);
const waterReview = condition('water-review','수질오염총량계획','미대상','대상',1,1.4);
const fieldSurvey = condition('field-survey','조사 특성','문헌조사','문헌 및 현지조사',.75,1);

const rule = (label,fields,value,excel,description) => ({label,fields,value,excel,description});
const identity = field => rule(field.label,[field], x=>x, x=>x,field.label);
const fixed = (label,value) => rule(label,[],()=>value,()=>String(value),String(value));
const piecewise = (label,field,divisor,bands,above) => rule(label,[field],
  x => {
    const [,value] = bands.find(([upper])=>x<=upper) ?? [Infinity,above];
    return typeof value === 'string' ? (x/divisor) ** Number(value) : value;
  },
  x => bands.reduceRight((tail,[upper,power])=>`IF(${x}<=${upper},${typeof power === 'string' ? `(${x}/${divisor})^${power}` : power},${tail})`,String(above)),
  bands.map(([upper,power])=>`${upper.toLocaleString('ko-KR')} 이하 ${typeof power === 'string' ? `(입력값 ÷ ${divisor.toLocaleString('ko-KR')})^${power}` : power}`).join(' · ') + ' · 초과 ' + above);
const regionFactor = power => rule('관련 지자체 특성',[regions],x=>x**power,x=>x+'^'+power,'기초자치단체 수^'+power);
const areaRules = {
  '②':rule('대상면적',[area,standardArea],(a,b)=>a/b<=20?(a/b)**.3:2.46,
    (a,b)=>`IF(${a}/${b}<=20,(${a}/${b})^0.3,2.46)`, '면적 ÷ 기준면적이 20 이하면 0.3승, 초과하면 2.46'),
  '③':piecewise('동·식물상',area,300000,[[100000,.52],[6000000,'0.6']],6.03),
};

function lineRules() {
  const harbor = condition('harbor','항만 외곽시설','해당 없음','해당',0,1);
  const newLength = {key:'new-length',label:'신설길이 (km)'};
  const extension = {key:'extension',label:'확장길이 (km)'};
  const sum = (a,b)=>a+.4*b;
  const expr = (a,b)=>`(${a}+0.4*${b})`;
  return {
    '②':rule('대상길이',[harbor,newLength,extension,standardLength],
      (h,a,b,c)=>h?1:sum(a,b)/c<=20?(sum(a,b)/c)**.4:3.31,
      (h,a,b,c)=>`IF(${h}=1,1,IF(${expr(a,b)}/${c}<=20,(${expr(a,b)}/${c})^0.4,3.31))`,
      '항만 외곽시설은 1.00. 그 외에는 (신설길이 + 0.4 × 확장길이) ÷ 기준길이가 20 이하면 0.4승, 초과하면 3.31'),
    '③':rule('동·식물상',[harbor,newLength,extension],
      (h,a,b)=>h?1:sum(a,b)<=2?.58:sum(a,b)<=100?(sum(a,b)/5)**.6:6.03,
      (h,a,b)=>`IF(${h}=1,1,IF(${expr(a,b)}<=2,0.58,IF(${expr(a,b)}<=100,(${expr(a,b)}/5)^0.6,6.03)))`,
      '항만 외곽시설은 1.00. 보정길이 2km 이하 0.58, 100km 이하 (보정길이 ÷ 5)^0.6, 초과 6.03'),
  };
}

const impactConditions = {'㉮':identity(ecosystem),'㉯':identity(landscapeReview),
  '㉰':identity(healthReview),'㉱':identity(waterReview)};

function smallRules(code) {
  if (code === '2-1') return {
    '②':piecewise('대상면적',area,100000,[[10000,.25],[100000,'0.6'],[1000000,'0.3']],2),
    '③':piecewise('동·식물상',area,100000,[[30000,.49],[1000000,'0.6']],3.98),
    ...impactConditions,
  };
  return {...(code === '3-1' || code === '3-3' ? areaRules : lineRules()),
    '㉮':identity(years),'㉯':identity(visits),'㉰':identity(ecosystem)};
}

function impactRules(code) {
  const sizes = code === '2-1' ? areaRules : code === '2-2' ? lineRules()
    : {'②':fixed('대상물량',1),'③':fixed('동·식물상',1)};
  return {...sizes,...impactConditions};
}

function strategicRules(code) {
  const rules = {
    '㉮':identity(fieldSurvey),'㉯':regionFactor(code === '2-6' ? .6 : .5),'㉰':identity(ecosystem),
    '㉱':identity(landscapeReview),'㉲':identity(healthReview),'㉳':identity(waterReview),
  };
  if (code === '2-4') return {
    ...rules,
    '②':piecewise('대상면적',area,100000,[[30000,.43],[100000,'0.7'],[3000000,'0.25']],2.34),
    '③':piecewise('생물다양성·서식지',area,100000,[[30000,.49],[3000000,'0.6']],7.70),
  };
  if (code === '2-5') return {
    ...rules,
    '②':piecewise('대상연장',length,3,[[1,.46],[3,'0.7'],[100,'0.3']],2.86),
    '③':piecewise('생물다양성·서식지',length,3,[[1,.52],[200,'0.6']],12.43),
  };
  if (code === '2-6') return {
    ...rules,
    '②':piecewise('대상처리용량',{key:'capacity',label:'대상처리용량 (톤/일)',min:0.000001},100,
      [[30,.43],[100,'0.7'],[3000,'0.27']],2.51),
    '③':fixed('생물다양성·서식지',1),
  };
  return {};
}

export function environmentPlan(kind,entry,hash,values,projectArea) {
  if (!editions[kind] || editions[kind] !== hash) return null;
  const byKind = {'environment-small':smallRules,'environment-impact':impactRules,'environment-strategic':strategicRules};
  const rules = {...byKind[kind](entry.code),'①':fixed('식',1)};
  const harbor = values.harbor === '1';
  const requiredFields = rule => harbor && rule.fields[0]?.key === 'harbor' ? rule.fields.slice(0,1) : rule.fields;
  const fields = new Map(entry.factors.flatMap(({symbol})=>requiredFields(rules[symbol]).map(field=>[field.key,field])));
  const inputs = [...fields.values()].map(field=>{
    const value = field.projectArea ? projectArea : numeric(values[field.key]);
    return {...field,value: value != null && value >= (field.min ?? 0) && (!field.integer || Number.isInteger(value)) ? value : null};
  });
  const results = entry.factors.map(({symbol})=>{
    const current = rules[symbol];
    const fields = requiredFields(current).map(({key})=>inputs.findIndex(input=>input.key===key));
    const missing = fields.find(index=>inputs[index].value == null);
    const value = missing == null ? Math.round((current.value(...fields.map(i=>inputs[i].value)) + Number.EPSILON)*100)/100 : null;
    const expression = (harbor && current.fields[0]?.key === 'harbor') ? null
      : fields.length ? `=ROUND(${current.excel(...fields.map(i=>`$L$${i+2}`))},2)` : null;
    return {symbol,label:current.label,description:current.description,expression,value,missing:inputs[missing]?.key};
  });
  return {
    reviewed:true, guidance:'확인된 표준품셈 산식으로 환산·보정계수를 계산합니다.',
    controls:inputs.filter(field=>!field.projectArea),
    labels:new Map(inputs.map(field=>[field.key,field.label])),
    results,
    workbook:{inputs:inputs.map(({label,value,projectArea})=>({label,value,projectArea:Boolean(projectArea)})),
      formulas:Object.fromEntries(results.map(({symbol,description,expression})=>[symbol,{description,expression}]))},
  };
}
