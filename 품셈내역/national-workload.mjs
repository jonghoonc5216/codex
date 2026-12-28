import { numeric } from './workload-rules.mjs?v=national1';

const reviewedPdf = '55743d86d4ffff79822697ba36642db4cb6b0a6a0cf0da20bbfeaf7065bfda9f';
const area = 'project_area';
const surveyArea = 'survey_area';
const distance = 'distance';
const population = 'population';
const km2 = 1_000_000;
const tenThousand = 10_000;

const fields = {
  [area]: {label:'사업면적 (㎡)', unit:'㎡', min:0.000001},
  [surveyArea]: {label:'조사·분석 면적 (㎡)', unit:'㎡', min:0.000001},
  [distance]: {label:'계획거리 (km)', unit:'km', min:0.000001},
  survey_distance: {label:'조사·분석 연장 (km)', unit:'km', min:0.000001},
  [population]: {label:'계획인구 (인)', unit:'인', integer:true, min:1},
  current_population: {label:'기준연도 도시 인구 (인)', unit:'인', integer:true, min:1},
  special_area: {label:'특화구역 면적 (㎡)', unit:'㎡', min:0.000001},
  floor_area: {label:'계획 연면적 (㎡)', unit:'㎡', min:0.000001},
  count: {label:'횟수 (회)', unit:'회', integer:true, min:1},
  schools: {label:'평가 대상 학교 수 (개소)', unit:'개소', integer:true, min:1},
  cities: {label:'노후계획도시 개소수 (개)', unit:'개', integer:true, min:1},
  buildings: {label:'지구 내 총 건축물 등기수 (건)', unit:'건', integer:true, min:0},
  plots: {label:'정리 전후 지구 내 총 획지수 (획지)', unit:'획지', integer:true, min:0},
  parcels: {label:'지구 내 총 필지 수 (필지)', unit:'필지', integer:true, min:1},
  population_density: {label:'인구밀도 (인/ha)', unit:'인/ha', min:0},
  parcel_density: {label:'필지 밀도 (필지/㎢)', unit:'필지/㎢', min:0},
  road_width: {label:'시설 폭 (m)', unit:'m', min:0.000001},
};

const max = (a,b) => ['MAX',a,b];
const min = (a,b) => ['MIN',a,b];
const div = (a,b) => ['/',a,b];
const times = (a,b) => ['*',a,b];
const add = (a,b) => ['+',a,b];
const lte = (a,b) => ['<=',a,b];
const lt = (a,b) => ['<',a,b];
const otherwise = (condition,a,b) => ['IF',condition,a,b];
const round = (expr,digits=1) => ['ROUND',expr,digits];
const bounded = (key,lower,upper) => {
  const value = lower == null ? key : max(key,lower);
  return upper == null ? value : min(value,upper);
};
const power = (key,base,exponent,lower,upper,digits) =>
  round(['^',div(bounded(key,lower,upper),base),exponent],digits);
const areaPower = (base,exponent,lower,upper,digits) => power(area,base,exponent,lower,upper,digits);
const popPower = (base,exponent,lower,upper,digits) => power(population,base,exponent,lower,upper,digits);
const choice = (key,label,options,defaultIndex) => ({
  key,label,options:options.map(([text,rule]) => ({text,rule})),defaultIndex,
});
const levels = (key,label,options) => choice(key,label,options);
const areaOrDistance = ({exponent,minArea,minDistance,maxArea,maxDistance,digits,wideFacility=false}) =>
  choice('measurement','산정 기준',[
    [wideFacility ? '면적 (평균 폭 25m 이상 선적시설 포함)' : '계획면적',areaPower(10_000,exponent,minArea,maxArea,digits)],
    [wideFacility ? '거리 (평균 폭 25m 미만 선적시설)' : '계획거리',power(distance,1,exponent,minDistance,maxDistance,digits)],
  ]);
const survey = (main,separate,unit='area') => ({
  '①':main,
  '①(조사)':choice('survey_scope','조사·분석 범위',[
    [unit === 'area' ? '사업면적과 동일' : '계획거리와 동일',main],
    [unit === 'area' ? '조사 면적 별도 입력' : '조사 연장 별도 입력',separate],
  ],0),
});
const surveyPower = (base,exponent,lower,upper,digits) => survey(
  areaPower(base,exponent,lower,upper,digits),
  power(surveyArea,base,exponent,lower,upper,digits),
);
const coefficient = (basis,other={}) => ({'①':basis,...other});
const fixedTwo = {'②':1};

const touristSite = levels('site_type','대상지 성격', [['내륙형',1],['도시형',1.1],['해안·호수형',1.2]]);
const highAnalysis = levels('analysis_level','분석 난이도', [['일반 분석',1],['고난도 경제적 타당성 분석',1.2]]);
const structure = levels('structure_type','구조물 유형', [['일반형 (입체구조물 불포함)',1],['입체형 (입체구조물 포함)',1.75]]);
const landscapeAreas = [['비도시지역형',1],['도시지역형',1.5],['도심지역형',2]];
const localBodies = ['기초자치단체 (시·군 이하)','광역시·특례시','특별시·특별자치도'];
const byLocalBody = expressions => choice('local_body','자치단체 유형',localBodies.map((label,i)=>[label,expressions[i]]));
const promotionOptions = [['주거지형',150_000,1],['중심지형',100_000,1.3],['고밀복합형',100_000,1.5]];
const promotionArea = choice('promotion_type','재정비촉진 유형',promotionOptions.map(([label,lower])=>[label,areaPower(500_000,0.6,lower)]));
const plotDensity = round(add(0.55,times(0.003,'population_density')),3);
const districtArea = otherwise(lte(area,50_000),30_000,area);
const adjustDistrict = {'②':round(['^',div(districtArea,50_000),0.7]),'㉮':plotDensity};
const parkTypes = [
  ['소공원·어린이공원 등',1_500,0.7], ['근린·체육·수변·도시농업공원 등',50_000,1],
  ['국가도시·문화·역사·묘지·방재공원 등',50_000,1.1],
];
const parkRule = key => choice('park_type','공원 유형',parkTypes.map(([label,lower])=>[label,power(key,100_000,0.6,lower)]));
const districtChange = coefficient(areaPower(100_000,0.6,30_000,undefined,2),{
  ...fixedTwo,'㉮':levels('district_type','지구 밀도 유형',[
    ['도시지역 신시가지·신개발지',1],['도시지역 복합구역',1.25],['도시지역 기존시가지',1.5],['비도시지역 주거형 등',1],
    ['특성이 다른 지역이 둘 이상 (구분 산정)',null],
  ]),
});
const damageBands = ['2억 원 미만','2억~5억 원','5억~10억 원','10억~20억 원','20억~30억 원',
  '30억~50억 원','50억~80억 원','80억~100억 원','100억 원 이상'];
const damageCoefficients = [
  [1,1.13,1.27,1.40,1.53,1.67], [1,1.12,1.23,1.35,1.47,1.59], [1,1.09,1.19,1.28,1.38,1.47],
  [1,1.07,1.15,1.22,1.30,1.37], [1,1.06,1.11,1.17,1.23,1.28], [1,1.04,1.08,1.12,1.16,1.20],
  [1,1.03,1.05,1.08,1.11,1.14], [1,1.02,1.03,1.05,1.06,1.08], [1,1.01,1.02,1.03,1.03,1.04],
];

// Keys are physical basis-table pages in the reviewed 2026.01 PDF.
const rulesByPage = {
  12:coefficient(areaPower(500*km2,0.5,300*km2)),
  18:coefficient(popPower(500_000,0.5,500_000)),
  23:coefficient(popPower(100_000,0.5,100_000)),
  30:coefficient(popPower(50_000,0.6,10_000)),
  31:coefficient(areaOrDistance({exponent:0.6,minArea:5_000,minDistance:0.5,wideFacility:true})),
  38:coefficient(areaPower(50*km2,0.5,10*km2,100*km2)),
  40:coefficient(areaPower(300_000,0.6,100_000,3_300_000)),
  48:coefficient(areaPower(300*km2,0.5,30*km2)),
  50:coefficient(areaPower(150_000,0.6,150_000,1_000_000)),
  56:coefficient(areaPower(10*km2,0.5,3*km2)),
  57:coefficient(areaPower(30_000,0.6,30_000)),
  61:coefficient(areaPower(30_000,0.5,1_000)),
  65:coefficient(popPower(100_000,0.5,100_000)),
  73:districtChange, 75:districtChange,
  80:coefficient(areaPower(500_000,0.6,30_000),{'②':power('special_area',50_000,0.6,10_000)}),
  84:coefficient(areaPower(100_000,0.6,10_000)),
  89:coefficient(areaPower(200_000,0.6,30_000)),
  94:coefficient(areaPower(100_000,0.3,10_000),{'②':'count'}),
  99:coefficient(areaPower(500_000,0.6,30_000)),
  104:coefficient(areaPower(500_000,0.6,30_000)),
  109:coefficient(areaPower(200_000,0.5,30_000)),
  114:coefficient(round(add(times(0.075,div(max(area,30_000),tenThousand)),0.25),3),{
    '②':areaPower(100_000,0.6,30_000),
    '㉮':round(add(0.82,times(0.003,times(div(100_000,area),'buildings'))),3),
    '㉯':round(add(0.58,times(0.0014,times(div(100_000,area),'plots'))),4),
  }),
  123:coefficient(popPower(600_000,0.5,100_000)),
  124:coefficient(areaPower(100_000,0.5,10_000),{'㉮':levels('regeneration_type','도시재생계획 유형',[
    ['근린재생형 지원·환경개선·공동체 활성화',1], ['근린재생형 국비 공모 수립·지원',1.3],
    ['도시경제기반형 경제활성화·도시환경개선',1.3], ['도시경제기반형 핵심시설·국비 공모 수립·지원',1.5],
  ])}),
  132:coefficient(promotionArea),
  133:coefficient(promotionArea,{'㉮':levels('promotion_type','재정비촉진 유형',promotionOptions.map(([label,,value])=>[label,value]))}),
  154:coefficient(areaPower(10*km2,0.6,10*km2)),
  155:coefficient(areaPower(10*km2,0.6,10*km2)),
  156:adjustDistrict,157:adjustDistrict,158:adjustDistrict,
  159:{'③':areaPower(10_000,0.6,5_000),'㉮':plotDensity},
  160:{'④':round(times(0.2,div(districtArea,tenThousand)))},
  161:{'⑤':choice('disposition_type','관리처분계획 적용 유형',[
    ['일반 정비사업',round(times(0.2,div(districtArea,tenThousand)))],
    ['소규모주택정비사업',round(times(0.2,div(max(area,10_000),tenThousand)))],
    ['도시·주거환경정비기본계획 및 생활권계획',round(times(0.2,div(area,km2)))],
  ]),'㉯':round(add(0.5,times(0.0025,'parcels')),4)},
  167:coefficient(areaPower(km2,0.6,300_000,15*km2)),
  171:coefficient(power('current_population',1_500_000,0.6,100_000)),
  179:coefficient(areaPower(km2,0.6,km2),{'㉮':round(otherwise(lte('cities',1),1,add(1.1,times(0.1,['-','cities',1]))))}),
  180:{'②':areaPower(50_000,0.7,50_000)},
  187:coefficient(popPower(300_000,0.6,100_000,undefined,2),{
    '㉮':otherwise(lte(population,100_000),otherwise(lt(area,400*km2),1,otherwise(lt(area,600*km2),1.25,1.5)),1),
  }),
  188:coefficient(popPower(300_000,0.6,100_000,undefined,2),{
    '㉯':levels('landscape_established','경관계획 수립 여부',[['수립 지역',1],['미수립 지역',2]]),
  }),
  196:coefficient(areaPower(100_000,0.6,30_000,undefined,2),{'㉮':levels('site_type','개발지역 유형',landscapeAreas)}),
  197:{'②':areaPower(300_000,0.6,300_000,undefined,2),'㉮':levels('site_type','개발지역 유형',landscapeAreas)},
  198:{'③':areaPower(200_000,0.6,30_000,undefined,2),'㉯':levels('site_type','개발지역 유형',[...landscapeAreas,['특수형',3]])},
  199:{'④':areaPower(1_500_000,0.6,400_000,undefined,2)},
  200:{'⑤':areaOrDistance({exponent:0.6,minArea:5_000,minDistance:0.5,digits:2}),'㉰':structure},
  205:coefficient(areaOrDistance({exponent:0.6,minArea:5_000,minDistance:0.5,digits:2}),{'㉮':structure}),
  206:{'②':power('floor_area',10_000,0.6,5_000,undefined,2),
    '㉯':levels('building_use','건축물 용도',[['단일용도형 (상가 제외)',0.5],['복합용도형',1]])},
  211:coefficient(areaPower(600*km2,0.2,100*km2)),
  214:coefficient(areaPower(50*km2,0.2,100*km2,undefined,2),{
    '㉮':otherwise(lt('parcel_density',400),1,otherwise(lt('parcel_density',1000),1.37,otherwise(lt('parcel_density',2500),1.75,2.5))),
  }),
  219:coefficient(choice('measurement','산정 기준',[
    ['계획면적',areaPower(600*km2,0.2,100*km2,undefined,2)], ['계획인구',popPower(500_000,0.25,100_000,undefined,2)],
  ]),{'㉮':choice('damage_band','연평균 피해액 구간',damageBands.map((label,i)=>[
    label, choice('disaster_types','재난 분석 유형 수',damageCoefficients[i].map((value,j)=>[j+1+'개',value])),
  ]))}),
  224:coefficient(power('schools',1,0.8)),
  230:coefficient(byLocalBody([500_000,1_000_000,2_000_000].map(upper=>popPower(100_000,0.5,undefined,upper)))),
  236:survey(...[area,surveyArea].map(key=>byLocalBody([100,200,300].map(upper=>power(key,100*km2,0.5,undefined,upper*km2))))),
  241:{
    ...survey(parkRule(area),parkRule(surveyArea)),
    '㉮':levels('park_type','공원 유형',parkTypes.map(([label,,value])=>[label,value])),
    '㉯':levels('plan_change','업무 난이도',[['최초 수립',1],['변경',1.1]]),
  },
  246:{...surveyPower(30*km2,0.5),'㉮':levels('site_type','대상지 성격',[['타당성 검토',0.8],['공원계획·보전관리계획',1]])},
  252:{...surveyPower(200_000,0.6,100_000),'㉮':touristSite,'㉯':levels('plan_change','업무 난이도',[['신규 조성계획',1],['조성계획 변경',1.1]])},
  257:{...surveyPower(300_000,0.6,150_000),'㉮':touristSite,'㉯':levels('plan_change','업무 난이도',[
    ['지역개발계획 등 유사분야 계획',1],['지역특화발전특구계획 등 유사분야 계획',1.2],['관광레저·주거·상업·업무 등 복합레저계획',1.4],
  ])},
  262:{...surveyPower(50_000,0.6,50_000),'㉮':touristSite},
  268:{...surveyPower(100_000,0.6,50_000),'㉮':touristSite},
  273:{...surveyPower(100_000,0.6,50_000),'㉮':touristSite},
  278:survey(...[distance,'survey_distance'].map(key=>choice('local_body','자치단체 유형',[
    ['기초자치단체 (시·군 이하)',power(key,100,0.5,50)], ['광역시·특별시·특별자치도 등',power(key,200,0.5,50)],
  ])),'distance'),
  283:{...surveyPower(100_000,0.6,50_000),'㉮':levels('site_type','대상 시설',[
    ['유원지·문화시설 등',1],['청소년수련·장사시설 등',1.2],['체육시설 등',1.4],
  ])},
  287:{...surveyPower(100_000,0.6,50_000),'㉮':levels('site_type','대상지 성격',[
    ['광장·건축관련 공간시설 등',0.8],['주택·산업단지 조경계획',1],['문화재·사적지계획 등',1.2],
  ])},
  292:surveyPower(100_000,0.6,100_000),
  297:coefficient(areaPower(100_000,0.6,30_000),{'㉮':highAnalysis}),
  298:coefficient(areaPower(30_000,0.8,30_000),{'㉮':highAnalysis}),
  299:coefficient(areaPower(500_000,0.5,100_000),{'㉮':highAnalysis}),
  303:{...surveyPower(100_000,0.6,100_000),'㉮':levels('site_type','대상지 성격',[
    ['공원분야',1],['주제형 및 특화사업',1.1],['관광레저분야',1.2],
  ]),'㉯':highAnalysis},
  312:coefficient(areaPower(100_000,0.2,30_000),fixedTwo),
  313:coefficient(areaPower(10_000,0.6,5_000),fixedTwo),
  321:coefficient(choice('planning_scope','단계별집행계획 유형',[
    ['도시권 단계별집행계획',areaPower(500_000,0.5,100_000)],
    ['단위계획시설 (면적)',areaPower(10_000,0.5,10_000)],
    ['단위계획시설 (거리, 원본의 선적시설 적용 조건)',power(distance,1,0.5)],
  ])),
  325:coefficient(areaOrDistance({exponent:0.6,maxArea:100_000,maxDistance:10,wideFacility:true})),
  326:coefficient(areaPower(500_000,0.6,30_000)),
  330:coefficient(areaPower(500_000,0.5,100_000)),
  333:coefficient(areaPower(500_000,0.5,100_000)),
  335:coefficient(areaPower(100_000,0.5)),
  338:coefficient(choice('map_scope','지형도면고시 대상',[
    ['시가화구역 과업면적',areaPower(100_000,1,30_000)],
    ['비시가화구역 도로 등 선적시설',times(round(div(max(times(add('road_width',100),times(distance,1_000)),30_000),100_000)),0.5)],
    ['공원·구역 경계 등 별도 산정',null],
  ])),
  342:coefficient(areaPower(500_000,0.6,30_000)),
};

function reviewedRules(entry, pdfHash) {
  if (pdfHash !== reviewedPdf || entry.reviewOnly) return {};
  const page = entry.pages[0];
  if (page === 311) {
    return entry.factors[0].symbol === '①' ? coefficient(popPower(50_000,0.6,10_000))
      : {'②':areaPower(100_000,0.6,30_000)};
  }
  if (page === 317) {
    const participants = entry.title === '도시계획 퍼실리테이션'
      ? [[20,0.726],[50,1],[100,1.275],[150,1.469],[200,1.625],[250,1.756]]
      : [[30,0.8],[50,1],[100,1.2]];
    return coefficient(power('count',4,0.6,4,undefined,3),{
      '②':levels('participant_band','참여인원 기준',participants.map(([people,value])=>[people+'인 기준',value])),
    });
  }
  return rulesByPage[page] ?? {};
}

const formatNumber = new Intl.NumberFormat('ko-KR',{maximumFractionDigits:6});
const mathSymbols = {'*':'×','/':'÷','<=':'≤'};
const functions = {MAX:'최대',MIN:'최소',ROUND:'반올림',IF:'조건'};
const operations = {
  MAX:Math.max,MIN:Math.min,
  ROUND:(value,digits)=>Math.round((value + Number.EPSILON) * 10 ** digits) / 10 ** digits,
  '+':(a,b)=>a+b,'-':(a,b)=>a-b,'*':(a,b)=>a*b,'/':(a,b)=>a/b,'^':(a,b)=>a**b,
  '<=':(a,b)=>a<=b,'<':(a,b)=>a<b,
};

function describe(expression, reference) {
  if (typeof expression === 'number') return reference ? String(expression) : formatNumber.format(expression);
  if (typeof expression === 'string') return reference ? reference(expression) : fields[expression].label;
  const [operator,...args] = expression;
  const parts = args.map(value=>describe(value,reference));
  if (functions[operator]) return (reference ? operator : functions[operator]) + '(' + parts.join(reference ? ',' : ', ') + ')';
  const symbol = reference ? operator : ' ' + (mathSymbols[operator] ?? operator) + ' ';
  return '(' + parts.join(symbol) + ')';
}

function evaluate(expression, read) {
  if (typeof expression === 'number') return expression;
  if (typeof expression === 'string') return read(expression);
  const [operator,...args] = expression;
  if (operator === 'IF') {
    const condition = evaluate(args[0],read);
    return condition == null ? null : evaluate(args[condition ? 1 : 2],read);
  }
  const values = args.map(value=>evaluate(value,read));
  return values.includes(null) ? null : operations[operator](...values);
}

function inputValue(value, field) {
  const number = numeric(value);
  return number != null && number >= field.min && (!field.integer || Number.isInteger(number)) ? number : null;
}

export function nationalPlan(entry, pdfHash, values, projectArea) {
  const rules = reviewedRules(entry,pdfHash);
  const factors = [...entry.factors];
  if (rules['①(조사)']) factors.push({symbol:'①(조사)',label:'조사·분석 환산계수'});
  const controls = new Map();
  const inputs = new Map();
  const labels = new Map();
  const read = key => {
    const field = fields[key];
    const value = inputValue(key === area ? projectArea : values[key],field);
    labels.set(key,field.label);
    if (key !== area) controls.set(key,{key,...field});
    inputs.set(key,value);
    return value;
  };
  const results = factors.map(factor=>{
    const {symbol} = factor;
    const label = symbol === '①(조사)' ? factor.label : factor.label + ' ' + symbol;
    let expression = rules[symbol] ?? factor.default ?? null;
    const selected = [];
    let missing;
    while (expression?.options) {
      const {key,options,defaultIndex} = expression;
      const choiceLabel = expression.label;
      const value = values[key] ?? (defaultIndex == null ? '' : String(defaultIndex));
      controls.set(key,{key,label:choiceLabel,value,choices:options.map(({text},index)=>[String(index),text])});
      labels.set(key,choiceLabel);
      const option = value === '' ? null : options[value];
      if (!option) {
        missing = key;
        break;
      }
      selected.push(option.text);
      expression = option.rule;
    }
    if (missing) return {symbol,label,missing,description:selected.join(' · '),value:null};
    if (expression == null) {
      const value = numeric(values[symbol]);
      controls.set(symbol,{key:symbol,label});
      labels.set(symbol,label);
      return {symbol,label,manual:true,missing:value == null ? symbol : null,value,
        description:[...selected,'직접 입력'].join(' · ')};
    }
    const value = evaluate(expression,key=>{
      const input = read(key);
      if (input == null) missing ??= key;
      return input;
    });
    const formula = (Array.isArray(expression) || typeof expression === 'string')
      ? describe(expression) : '원본 적용값 ' + formatNumber.format(expression);
    return {symbol,label,expression,value:Number.isFinite(value) ? value : null,missing,
      description:[...selected,formula].join(' · ')};
  });
  const guidance = rules === districtChange && values.district_type === '4'
    ? '원본 기준에 따라 지역별로 구분 산정한 적용값을 입력하세요.' : '';
  return {controls:[...controls.values()],inputs,results,labels,reviewed:Object.keys(rules).length > 0,guidance};
}

export function nationalWorksheet(plan) {
  const inputs = new Map();
  const reference = key => {
    if (!inputs.has(key)) inputs.set(key,{
      row:inputs.size + 2,label:fields[key].label,projectArea:key === area,value:plan.inputs.get(key) ?? null,
    });
    return '$L$' + inputs.get(key).row;
  };
  const formulas = Object.fromEntries(plan.results.map(({symbol,expression,description})=>[symbol,{
    description,
    ...(Array.isArray(expression) || typeof expression === 'string' ? {expression:'=' + describe(expression,reference)} : {}),
  }]));
  return {inputs:[...inputs.values()],formulas};
}
