import { op, pow, branches, choose, quantityFactors } from './quantity-factors.mjs';

export const trafficHash = '6531e4f4085481286f51ed2488e67408eea73b5dc00d63aad7bbec5372b22b26';
const zones = [
  [1,'전용주거·녹지'],[1.1,'일반주거'],[1.13,'준주거·유통상업'],[1.15,'근린상업'],
  [1.17,'일반상업'],[1.2,'중심상업'],[1.02,'전용공업'],[1.07,'일반공업'],[1.12,'준공업'],
];
const regions = [[.9,'기타지역'],[1,'경기도'],[1.1,'특별·광역시']];
const centerTypes = [[0,'미설치'],[.25,'10개 노선 이하'],[.45,'20개 노선 이하'],[.65,'20개 노선 초과']];
const trafficCityPlans = new Set(['2-3','2-4','2-5','2-6','2-7','2-8','3-3','4-2','4-9']);
const crossingLimits = [10,15,20,30,40];
const tier = (key,limits,values) => branches(key,limits.map((value,i)=>[value,values[i]]),values.at(-1),'<=');
const when = (key,...values) => ({when:{key,values},otherwise:0});
const sum = (a,b)=>op('+',a,b);
const times = (a,b)=>op('*',a,b);
const twoThirds = op('/',2,3);
const oneThird = op('/',1,3);

export function trafficFactors(entry) {
  const f = quantityFactors(entry);
  const page = entry.pages[0];
  const {code,rounding:decimals} = entry;
  const number = (key,label,options={})=>f.number(key,label,{min:.000001,...options});
  const count = (key,label,options={})=>f.number(key,label,{integer:true,...options});
  const calc = (key,label,expression,options={})=>f.formula(key,label,expression,{decimals,...options});
  const scale = (key,base,power,floor=0,symbol='①')=>calc(symbol,symbol+' 사업규모 환산계수',pow(key,base,power,floor));
  const area = (base,power,floor=0)=>{ f.area(); scale('area',base,power,floor); };
  const length = (base,power,floor=0,label='사업연장 (km)')=>{
    number('length',label,{notation:'연장'});
    scale('length',base,power,floor);
  };
  const population = (floor,base=100000,power=.4,key='①',label='발주연도 행정인구 (명)')=>{
    count('population',label,{min:1,notation:'인구'});
    scale('population',base,power,floor,key);
  };
  const factor = (key,label,choices)=>f.select(key,key+' '+label,choices);
  f.formula(code==='2-2' ? '③' : '②','기술협의 환산계수',1);

  if (code==='2-1') {
    population(0);
    factor('㉮','사업유형',[[.8,'기본계획 변경'],[.9,'기본계획 변경 및 중기계획'],[1,'기본 또는 중기계획']]);
  } else if (code==='2-2') {
    if (page===21) population(30000,60000,.4,'②','행정인구 (동지역 제외, 명)');
    else population(50000);
  } else if (trafficCityPlans.has(code)) {
    population(50000);
    if (code==='2-4' || code==='4-9') factor('㉮','지역유형',regions);
  } else if (code==='2-9') {
    population(0);
  } else if (code==='2-10') {
    if (page===57 || page===58) {
      length(1,.4,1,'노선연장 (km)');
      factor('㉮','사업유형',page===57
        ? [[1,'고속국도'],[1.1,'일반국도·지방도·시군도'],[1.2,'특별시·광역시도']]
        : [[.8,'일반·도시철도 단선'],[1,'일반·도시철도 복선'],[1.3,'고속철도']]);
    } else {
      const base = page===59 ? 500000 : 30000;
      area(base,.4,base);
      if (page===59) factor('㉮','공사성격·공항 구분',[[1,'국내선 신설'],[1.2,'국내선 확장·개량 또는 국제선 신설'],[1.44,'국제선 확장·개량']]);
    }
  } else if (code==='2-11') {
    length(1,.4,1);
    factor('㉮','사업유형',[[1,'도로'],[1.3,'철도']]);
    factor('㉯','지역특성',[[1,'지방'],[1.15,'지방·도시 혼재'],[1.3,'도시']]);
    factor('㉰','사업특성',[[.8,'개통 후'],[1,'개통 전']]);
  } else if (code==='2-12') {
    length(5,.4);
    factor('㉮','사업유형',[[1,'타당성평가'],[1.2,'타당성평가 및 기본계획'],[2.5,'타당성평가 및 기본설계']]);
  } else if (code==='2-13') {
    population(10000,50000,.5,'①','계획인구 (명)');
  } else if (code==='3-1' || code==='3-2') {
    length(10,twoThirds,5,'노선연장 (km)');
    if (code==='3-1') {
      f.select('junction-source','교차로 개수 기준',[[0,'교차로 수 확인됨'],[1,'연장 500m당 교차로 1개 적용']],{initial:0});
      count('junctions','교차로 및 정류장 합계 (개)',when('junction-source',0));
      count('stops','정류장 수 (개)',when('junction-source',1));
      f.formula('junction-count','교차로 및 정류장 합계',
        choose('junction-source',[[0,'junctions']],sum(times('length',2),'stops')));
    } else count('junctions','교차로 및 정류장 수 (개)');
    calc('㉮','㉮ 교차로·정류장 보정계수',tier(code==='3-1' ? 'junction-count' : 'junctions',crossingLimits,code==='3-1'
      ? [1,1.01,1.02,1.03,1.04,1.05] : [1,1.03,1.06,1.09,1.12,1.15]),{decimals:2});
    if (page===86 || code==='3-2') {
      factor('center','간이환승센터',centerTypes);
      if (code==='3-2') {
        const scopes = {95:[[1,'기본계획 수립'],[1.3,'기본계획 미수립']],
          96:[[1,'순차 실시설계'],[1.3,'독립 실시설계·기본계획 수립'],[1.35,'독립 실시설계·기본계획 미수립']],
          97:[[1,'기본계획 수립'],[1.05,'기본계획 미수립']]};
        factor('㉯','설계 범위',scopes[page]);
      }
      calc('brt-total','적용계수',sum(code==='3-2' ? times(times('①','㉮'),'㉯') : times('①','㉮'),'center'),{decimals:undefined});
      f.replaceRows(row=>row.corrections.includes('①') ? {...row,corrections:['brt-total']} : row);
    } else {
      // 표준품셈은 분야별 연장·면적과 설계단계를 구분한다.
      f.area('area','사업정보 환승센터 부지면적 (㎡)');
      calc('it-scale','정보통신 환산계수',pow('length',10,.5,5));
      calc('building-scale','건축 환산계수',pow('area',10000,.5,5000));
      f.select('design','설계 방식',[[1,'순차 설계·기본계획 수립'],[2,'순차 설계·기본계획 미수립'],
        [3,'독립 기본 및 실시설계·기본계획 수립'],[4,'독립 기본 및 실시설계·기본계획 미수립']]);
      for (const [key,label,values] of [
        ['civil-base','교통·토목 기본설계',[1,1.3,.9,.95]],['civil-final','교통·토목 실시설계',[1,1,.9,.95]],
        ['it-stage','정보통신·건축 설계',[1,1.3,.9,.9]],
      ]) calc(key,label+' 단계 보정계수',choose('design',values.slice(0,3).map((n,i)=>[i+1,n]),values[3]),{decimals:2});
      count('buses-hour','버스 운행량 (대/시)');
      calc('㉱','㉱ 운행량 보정계수',tier('buses-hour',[100,150],[1.1,1.2,1.3]));
      factor('㉲','환승센터 유형',[[.25,'가로변'],[.5,'일반복합'],[1,'광역복합'],[1.5,'국가기간 복합']]);
      f.replaceRows(row=>{
        if (!row.corrections.includes('①')) return row;
        if (row.corrections.includes('㉲')) return {...row,label:row.label.replace(/^정보통신/,'건축'),corrections:['building-scale','it-stage','㉲']};
        if (row.label.startsWith('정보통신')) return {...row,corrections:['it-scale','㉮','it-stage']};
        return {...row,corrections:['①','㉮',row.label.includes('실시설계 ·') ? 'civil-final' : 'civil-base',
          ...row.corrections.filter(key=>key==='㉱')]};
      });
    }
  } else if (code==='3-4') {
    const type=[[1,'도시개발 10만㎡'],[2,'기업도시·행정중심복합도시 25만㎡'],
      [3,'관광단지 5만㎡'],[4,'산업단지 20만㎡'],[5,'교통시설 도로 5km'],
      [6,'교통시설 항만 여객터미널 5천㎡'],[7,'별도 기준 적용 사업']];
    f.select('type','사업유형',type);
    f.area('area','사업정보 사업면적 (㎡)',when('type',1,2,3,4));
    number('length','도로 연장 (km)',when('type',5));
    number('terminal-area','여객터미널 건축연면적 (㎡)',when('type',6));
    number('custom-size','대상 규모 (기준과 같은 단위)',when('type',7));
    number('custom-base','기준 규모 (대상과 같은 단위)',when('type',7));
    f.select('site','별도 기준 사업의 시설유형',[[1,'도시개발'],[.85,'관광·산업단지'],[.7,'교통시설']],when('type',7));
    calc('①','① 사업규모 환산계수',choose('type',[[1,pow('area',100000,.5,50000)],[2,pow('area',250000,.5,125000)],
      [3,pow('area',50000,.5,25000)],[4,pow('area',200000,.5,100000)],[5,pow('length',5,.5,2.5)],
      [6,pow('terminal-area',5000,.5,2500)]],op('^',op('max',op('/','custom-size','custom-base'),.5),.5)));
    calc('㉮','㉮ 시설유형 보정계수',choose('type',[[1,1],[2,1],[3,.85],[4,.85],[5,.7],[6,.7]],'site'),{decimals:undefined});
  } else if (code==='3-5' || code==='4-3' || code==='4-4') {
    const scales = {'3-5':[100000,.5,30000],'4-3':[50000,.5,25000],'4-4':[200000,.5,100000]};
    area(...scales[code]);
    factor('㉮','용도지역',code==='4-4' ? [[1,'주거 및 기타'],[1.3,'준주거'],[1.5,'상업']] : zones);
  } else if (code==='3-6') {
    area(50000,oneThird,25000);
    count('modes','총 환승 교통수단 수',{min:1,initial:3});
    calc('㉮','㉮ 교통수단 보정계수',op('^',1.1,op('-','modes',3)));
    factor('㉯','복합환승센터 유형',[[.7,'일반'],[1,'광역'],[1.3,'국가기간']]);
  } else if (code==='3-7') {
    count('buses','지자체 버스 보유대수 (대)',{min:1});
    scale('buses',2500,.4,300);
  } else if (code==='4-1') {
    f.select('type','규모 기준',[[1,'도로연장 적용'],[2,'개발사업 부지면적 적용']]);
    f.area('area','사업정보 사업면적 (㎡)',when('type',2));
    number('length','도로 연장 (km)',when('type',1));
    const basic = page===126 && entry.title.endsWith('· 기본설계');
    calc('①','① 사업규모 환산계수',choose('type',[[1,pow('length',10,twoThirds,basic ? 5 : 0)]],pow('area',1000000,twoThirds,basic ? 500000 : 0)));
    count('intersections','교차로 수 (개소)');
    calc('㉮','㉮ 교차로 보정계수',tier('intersections',[10,20,30,40],[1,1.1,1.2,1.3,1.4]));
    count('lanes','도로 차로 수',{min:1,...when('type',1)});
    f.select('use','토지이용',[[1,'기타'],[1.1,'주거'],[1.2,'상업']],when('type',2));
    calc('㉯','㉯ 도로규모·토지이용 보정계수',choose('type',[[1,branches('lanes',[[4,1],[6,1.1],[8,1.2]],1.3)]],'use'));
    factor('㉰','도시형태',[[1,'일반도시'],[1.2,'특별·광역시']]);
    factor('㉱','설계범위',[[1,'기본설계 후 실시설계'],[1.75,'기본설계 없이 실시설계']]);
  } else if (code==='4-5') {
    length(10,twoThirds,5);
    count('intersections','교차로 수 (개소)');
    f.select('road-change','차로 수·폭',[[0,'유지'],[1,'변경']]);
    calc('crossing-base','10km당 교차로 수',op('/',times('intersections',10),'length'),{decimals:undefined});
    calc('㉮','㉮ 교차로 보정계수',choose('road-change',[[0,tier('crossing-base',crossingLimits,[.94,.97,1,1.03,1.06,1.09])]],
      tier('crossing-base',crossingLimits,[1.13,1.16,1.2,1.24,1.27,1.3])),{decimals:2});
    if (page===146) {
      count('parking','입체 주차시설 (개소)',{initial:0});
      count('rest','휴게시설 (개소)',{initial:0});
      calc('㉯','㉯ 이용편의시설 추가 인일',times(.6,sum(times('parking',3),times('rest',2))));
      f.replaceRows(row=>row.corrections.includes('㉯')
        ? {...row,corrections:row.corrections.filter(key=>key!=='㉯'),additions:['㉯']} : row);
    }
  } else if (code==='4-6') {
    count('spots','개선대상 지점 (개소)');
    f.number('length','방향별 연장 합계 (km)');
    calc('①','① 사업규모 환산계수',pow(sum('spots','length'),10,.8,5));
    factor('㉮','지역유형',[[1,'지방부'],[1.5,'도시부']]);
  } else if (code==='4-7') {
    length(20,.4,10,'왕복도로 연장 (km)');
  } else if (code==='4-8') {
    count('controllers','교통신호 제어기 (개)',{min:1});
    count('population','도시 인구 (명)',{min:1});
    scale('controllers',100,.8,50);
    calc('㉮','㉮ 지역유형 보정계수',branches('population',[[200000,.7],[1000000,1]],1.5));
  } else if (code==='4-10') {
    f.select('type','대상시설',[[1,'도로·철도·BRT'],[2,'택지개발·산업단지'],[3,'교통시설'],[4,'복합용도 건축물']]);
    number('length','사업 연장 (km)',when('type',1));
    f.area('area','사업정보 사업면적 (㎡)',when('type',2));
    number('passengers','예상 이용객 (인/일)',when('type',3));
    number('floor-area','건축물 연면적 (㎡)',when('type',4));
    calc('①','① 사업규모 환산계수',choose('type',[[1,pow('length',5,.4,5)],[2,pow('area',100000,.4,100000)],
      [3,pow('passengers',25000,.4,25000)]],pow('floor-area',10000,.4,10000)));
  } else if (code==='5-1') {
    area(1000000,.4,500000);
  } else if (code==='5-2') {
    f.select('type','사업유형',[[1,'택지개발'],[2,'항만'],[3,'공항'],[4,'복합물류터미널'],[5,'물류단지']]);
    f.area('area','사업정보 사업면적 (㎡)',when('type',1,4,5));
    number('tons','연간 하역능력 (톤)',when('type',2));
    number('passengers','연간 여객처리능력 (명)',when('type',3));
    calc('①','① 사업규모 환산계수',choose('type',[[1,pow('area',1000000,.4,500000)],[2,pow('tons',1500000,.4,750000)],
      [3,pow('passengers',300000,.4,150000)],[4,pow('area',25000,.4,12500)]],pow('area',50000,.4,25000)));
    factor('㉮','대책 수립범위',[[.95,'30km 이내의 택지·도시개발·관광단지 등'],[1,'30km 초과의 항만·공항·산업단지 등']]);
  } else if (code==='5-3') {
    f.select('road-days','도로 종류',[[20,'일반도로'],[10,'고속·고속화도로']]);
    number('days','점용기간 (일)',{integer:true});
    for (const [key,label] of [['junction','교차로'],['street','가로'],['walk','보도']])
      f.number(key,label+' 점용면적 (㎡)',{initial:0});
    const time=op('^',op('-',op('/',op('max','days','road-days'),'road-days'),1),oneThird);
    const occupied = (key,base)=>op('/',key,times(base,'road-days'));
    calc('①','① 점용규모 환산계수',op('^',sum(sum(time,occupied('junction',21)),sum(occupied('street',105),occupied('walk',60))),.5));
    factor('㉮','교통영향',[[.8,'집산·국지도로 야간점용'],[.9,'보조간선 등 우회도로 확보 가능'],[1,'고속·간선도로 교통영향 큼']]);
    factor('㉯','업무단계',[[.4,'경미한 변경 신고'],[.7,'중대한 변경 재심의·자문'],[1,'최초 수립·심의']]);
  } else if (code==='5-4') {
    f.select('extent-type','대상 규모 기준',[[1,'사업면적'],[2,'사업 연장'],[3,'그 외 물량']]);
    f.area('area','사업정보 사업면적 (㎡)',when('extent-type',1));
    number('length','사업 연장 (km)',when('extent-type',2));
    number('size','대상 규모 (법정 최소기준과 같은 단위)',when('extent-type',3));
    number('basis','교통영향평가 법정 최소기준 (같은 단위)');
    calc('①','① 사업규모 환산계수',op('^',op('/',choose('extent-type',[[1,'area'],[2,'length']],'size'),'basis'),.4));
    factor('㉮','사업형태',[[1,'시설'],[1.3,'사업']]);
  } else if (code==='5-5') {
    area(100000,.6,30000);
  }
  return f.finish();
}
