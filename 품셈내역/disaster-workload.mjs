import codePages from './disaster-pages.json' with {type:'json'};
import { op, pow, branches, choose, quantityFactors } from './quantity-factors.mjs';

export const disasterHash = 'a4dc4e48ede99c753434639d1934a661af15cf843e85235caba48a4b2a1f1978';
const hazards = ['하천','내수','사면','토사','해안','바람','대설','가뭄','기타'];
const sum = (a,b)=>op('+',a,b);
const times = (a,b)=>op('*',a,b);
const divide = (a,b)=>op('/',a,b);
const difference = (a,b)=>op('-',a,b);
const pick = (key,yes,no)=>op('if',op('=',key,1),yes,no);
const ifBelow = (key,limit,yes,no)=>op('if',op('<',key,limit),yes,no);
const range = (start,end)=>Array.from({length:end-start+1},(_,i)=>i+start);
const rates = (key,bounds,values)=>branches(key,bounds.map((n,i)=>[n,values[i]]),values.at(-1));
const when = (key,value)=>({when:{key,value},otherwise:0});
const urbanRate = rates('urban-percent',[3,5,7,10,20,30,50],[.6,.7,.8,.9,1,1.1,1.2,1.3]);

export function disasterFactors(entry) {
  const {code} = entry;
  const f = quantityFactors(entry,codePages[code]);
  const count = (key,label,options={})=>f.number(key,label,{integer:true,...options});
  const positive = (key,label,options={})=>f.number(key,label,{min:.000001,...options});
  const alpha = (n,label,expression,properties={})=>f.formula('alpha-'+n,'α'+n+' '+label,expression,properties);
  const mode = (key,label,choices,initial=0)=>f.select(key,label,choices,{initial});
  const use = (key,label)=>mode(key,label,[[0,'해당 없음'],[1,'해당']]);
  const adminArea = (label='행정구역면적')=>{
    mode('admin-source',label+' 기준',[[0,'사업정보 면적 사용'],[1,'별도 면적 입력']],code==='3-5' ? 1 : 0);
    f.area('area','사업정보 사업면적 (㎡)',when('admin-source',0));
    positive('admin-area',label+' (㎢)',when('admin-source',1));
    f.formula('admin',label+' (㎢)',pick('admin-source','admin-area',divide('area',1000000)),{notation:'행정구역면적'});
  };
  const adminAdjustment = ()=>alpha(1,'행정구역면적 보정계수',ifBelow('admin',100,pow('admin',100,.2,20),pow('admin',100,.55)));
  const difficulty = (symbol,province=false)=>{
    f.number('damage','최근 20년 연평균 피해액 (억원)');
    f.number('urban-percent','도시화율 (%)',{max:100});
    const damage = province
      ? rates('damage',[200,500,1000,1500,2000,3000],[.7,.8,.9,1,1.1,1.2,1.3])
      : rates('damage',[2,5,10,20,30,50,100],[.6,.7,.8,.9,1,1.1,1.2,1.3]);
    alpha(symbol,'계획 난이도 보정계수',divide(sum(damage,urbanRate),2),
      {formula:'(연평균 피해액 구간 요율 + 도시화율 구간 요율) ÷ 2'});
  };
  const urban = symbol=>{
    f.number('urban-percent','도시화율 (%)',{max:100});
    alpha(symbol,'도시화율 보정계수',urbanRate,{formula:'도시화율 3%, 5%, 7%, 10%, 20%, 30%, 50% 미만 구간별 0.6부터 1.2, 50% 이상 1.3'});
  };
  const revision = symbol=>{
    use('revision','기존 계획 보완·변경');
    f.number('revision-years','기존 계획 경과연수 (년)',when('revision',1));
    alpha(symbol,'보완·변경 보정계수',pick('revision',rates('revision-years',[2,3,5],[.2,.3,.4,.5]),1));
  };
  const reuse = symbol=>{
    use('reuse','기 수립 계획 자료 사용');
    f.number('reuse-years','사용 자료 경과연수 (년)',when('reuse',1));
    alpha(symbol,'기 수립 자료 보정계수',pick('reuse',rates('reuse-years',[1,2,3,4,5],[.5,.6,.7,.8,.9,1]),1));
  };
  const labelByQty = new Map(entry.quantities.map(({key,label})=>[key,label]));
  const assign = (keys,corrections,quantity=null)=>{
    const set = new Set(keys.map(i=>'qty-'+i));
    f.replaceRows(row=>set.has(row.quantity) ? {...row,quantity,corrections} : row);
  };
  const dimensions = (key,label,unit,cap)=>{
    positive(key,label+' ('+unit+')');
    return cap ? op('max',key,cap) : key;
  };
  const roadScope = (key,label,multiplier,floor)=>{
    const l=dimensions(key,label,'km',floor);
    return sum(1,times(difference(.7,times(multiplier,l)),difference(l,1)));
  };

  if (code==='2-1-1' || code==='2-1-2') {
    const province = code==='2-1-1';
    adminArea();
    if (province) alpha(1,'행정구역면적 보정계수',pow('admin',1000,.55));
    else adminAdjustment();
    difficulty(2,province);
    revision(province ? 9 : 7);
    use('urban-flood','침수예상지역이 도시·관리지역에 해당');
    const city = pick('urban-flood',1.2,1);
    positive('flood-area','침수예상면적 (㎢)');
    if (province) {
      alpha(3,'내수침수지역 보정계수',times(pow('flood-area',1,.3,1),city));
      for (const [n,key,label,base] of [
        ['4-1','river','전체 하천연장',1000],['4-2','coast','전체 해안선 연장',100],['5-3','road','대설 위험도로 연장',100],
      ]) alpha(n,label+' 보정계수',divide(dimensions(key,label,'km'),base));
      for (const [n,key,label] of [['5-1','drought','가뭄'],['5-2','snow','대설']]) {
        use(key+'-urban',label+' 피해예상지역이 도시·관리지역에 해당');
        positive(key,label+' 피해예상면적 (㎢)');
        const corrected = ifBelow(key,1000,op('min','admin',1000),key);
        alpha(n,label+' 피해예상면적 보정계수',times(pow(corrected,1000,.3),pick(key+'-urban',1.2,1)));
      }
      for (const [n,label] of hazards.entries()) {
        count('risk-'+n,label+'재해 위험지구 수');
        alpha('6-'+(n+1),label+'재해 위험지구 보정계수',divide('risk-'+n,100));
      }
      count('reviewed','종합계획 검토 시·군 수');
      count('surveyed','설문조사 시·군 수');
      alpha(7,'검토 시·군 보정계수',pow('reviewed',10,.75));
      alpha(8,'설문조사 보정계수',pow('surveyed',10,.75));
    } else {
      alpha(6,'내수침수 예상면적 보정계수',times(pow('flood-area',1,.5,1),city));
      alpha('6-1','전지역 검토 도시유역 보정계수',times(pow(times('admin',divide('urban-percent',100)),1,.3,1),city));
      for (const [n,label] of hazards.entries()) {
        count('candidate-'+n,label+'재해 후보지 수');
        count('risk-'+n,label+'재해 위험지구 수');
        alpha('3-'+(n+1),label+'재해 후보지 보정계수',pow('candidate-'+n,10,.05));
        alpha('4-'+(n+1),label+'재해 위험지구 보정계수',pow('risk-'+n,1,.1));
        alpha('5-'+(n+1),label+'재해 저감대책 보정계수',pow('risk-'+n,1,.1));
      }
      count('measures','비구조물적 저감대책 수');
      alpha('5-10','비구조물적 저감대책 보정계수',pow('measures',1,.1));
      reuse(8);
      count('towns','설문조사 대상 면 수');
      alpha(9,'설문조사 보정계수',pow('towns',10,.75));
    }
  } else if (code==='2-2') {
    adminArea();
    adminAdjustment();
    difficulty(2);
    revision(5);
    reuse(6);
    positive('basin','검토대상 배수유역 합계 (㎢)');
    use('urban-basin','도시·관리지역 배수유역');
    alpha(3,'배수유역면적 보정계수',times(pow('basin',1,.3,1),pick('urban-basin',1.2,1)));
    count('districts','검토대상 지구 수',{min:1});
    alpha(4,'검토대상 지구 수 보정계수',pow('districts',1,.7));
    assign([...range(1,10),12,13],['alpha-1','alpha-2','alpha-5','alpha-6']);
    assign([11],['alpha-4']);
    assign(range(14,22),['alpha-3','alpha-4']);
    assign([23],['alpha-1','alpha-2']);
  } else if (code==='2-3') {
    positive('length','계획연장 (km)');
    positive('basin','유역면적 (㎢)');
    count('streams','소하천 수',{min:1});
    alpha(1,'계획연장 보정계수',pow('length',1,.85,1));
    alpha(2,'유역면적 보정계수',pow('basin',1,.7,1));
    alpha(3,'소하천 개소수 보정계수',pow('streams',1,.9));
    mode('plan','계획 구분',[[0,'최초 수립'],[1,'재수립'],[2,'일부 변경·보완']]);
    f.number('plan-years','기 수립 경과연수 (년)',when('plan',1));
    alpha(4,'경과연수 보정계수',choose('plan',[[0,1],[2,.5]],rates('plan-years',[5,8],[.6,.8,1])));
    for (const [key,label] of labelByQty) {
      const unit = label.match(/기준 (.+)\)$/)?.[1];
      const symbol = {'1㎞':1,'1km':1,'1km²':2,'1㎢':2,'1개소':3}[unit];
      if (symbol) assign([Number(key.slice(4))],['alpha-'+symbol,'alpha-4']);
    }
  } else if (code==='2-4') {
    adminArea();
    adminAdjustment();
    count('sites','소규모 공공시설 수',{min:1});
    alpha(2,'소규모 공공시설 보정계수',pow('sites',10,.55,10));
    difficulty(3);
    positive('length','세천 연장 (km)');
    alpha(4,'세천 연장 보정계수',divide('length',10));
    for (const [n,key,label] of [[5,'village','마을진입도로'],[6,'farm','농로']]) {
      positive(key+'-length',label+' 연장 (km)');
      count(key+'-count',label+' 개소수');
      alpha(n+'-2',label+' 연장·개소수 보정계수',op('min',divide(key+'-length',10),divide(key+'-count',10)));
    }
    count('structures','소교량·낙차공·보 개소수');
    alpha(7,'소교량 등 보정계수',divide('structures',10));
    revision(8);
    count('towns','설문조사 읍·면·동 수');
    alpha(9,'설문조사 보정계수',pow('towns',10,.75));
  } else if (code==='2-5') {
    positive('length','계획연장 (km)');
    positive('basin','대상 유역면적 (㎢)');
    count('dams','계획 댐 수',{min:1});
    count('municipalities','대상 시·군·구 수',{min:1});
    alpha(1,'유역면적 보정계수',pow('basin',100,.55,20));
    alpha(2,'하류부 면적 보정계수',divide(times('length',5),50));
    alpha(3,'계획연장 보정계수',divide('length',10));
    alpha(4,'댐 개소수 보정계수',sum(1,times(.1,difference('dams',1))));
    alpha(5,'시·군·구 개소수 보정계수',sum(1,times(.2,difference('municipalities',1))));
    assign([2,3,4,6,7,8],[],'dams');
    assign([5,9,11,12],['alpha-1']);
    assign([13,16],['alpha-2']);
    assign([1,10,14,17,35,36,37],['alpha-3']);
    assign([...range(18,21),...range(23,26),...range(28,32)],['alpha-4','alpha-5']);
    assign([33,34],['alpha-5']);
  } else if (code==='3-1' || code==='3-2' || code==='3-3' || code==='3-4') {
    const permitAreas = {
      '3-1':[[39,500000,.5,100000,'농지전용'],[43,100000,.5,0,'국·공유지 무상귀속'],[45,500000,.5,100000,'사업인정의제'],
        [46,10000,.6,5000,'도시계획시설 결정'],[48,30000,.5,1000,'개발행위허가']],
      '3-2':[[4,10000,.5,5000,'농지전용'],[6,10000,.6,5000,'도시계획시설 결정'],[7,100000,1,0,'지형도면고시']],
      '3-3':[[20,500000,.5,100000,'농지전용'],[24,100000,.5,0,'국·공유지 무상귀속'],[27,10000,.6,5000,'도시계획시설 결정'],
        [29,30000,.5,1000,'개발행위허가'],[30,100000,1,30000,'지형도면고시']],
      '3-4':[[21,500000,.5,100000,'농지전용'],[20,100000,1,0,'지형도면고시'],[23,10000,.6,5000,'도시계획시설 결정']],
    }[code];
    use('permit-detail','인허가별 대상면적 별도 입력');
    f.area('area','사업정보 사업면적 (㎡)',when('permit-detail',0));
    for (const [n,base,power,floor,label] of permitAreas) {
      positive('permit-'+n,label+' 대상면적 (㎡)',when('permit-detail',1));
      const area = pick('permit-detail','permit-'+n,'area');
      f.formula('qty-'+n,label+' 보정계수',pow(area,base,power,floor));
    }
    if (code==='3-2' || code==='3-4') {
      f.select('scale','지형도면 축척',[[1,'1/500~1/600'],[.7,'중간 축척'],[.5,'1/2,500']],{initial:1});
      f.replaceRows(row=>row.quantity===(code==='3-2' ? 'qty-7' : 'qty-20') ? {...row,corrections:['scale']} : row);
    }
    if (code==='3-1' || code==='3-3') {
      const keys = code==='3-1' ? [41,42,44] : [22,23,25];
      f.select('river-type','점용·이설 협의 사업유형',[[1,'하천개수'],[1.1,'생태하천']]);
      f.select('permit-region','점용·이설 협의 지역특성',[[1,'일반부'],[1.2,'도시부']]);
      alpha(13,'점용·이설 협의 보정계수',times('river-type','permit-region'));
      assign(keys,['alpha-13']);
      f.replaceRows(row=>/지장물 이설협의/.test(row.label) ? {...row,corrections:['alpha-13']} : row);
    }
    if (code==='3-1') {
      alpha(1,'위험지구 연장 보정계수',roadScope('hazard-length','위험지구 연장',.003,1));
      alpha('1-design','실시설계 위험지구 연장 보정계수',roadScope('hazard-length','위험지구 연장',.003));
      urban(7);
      assign([4,6,7,10],['alpha-1']);
      assign([12],['alpha-1','alpha-7']);
      assign([22,23,38],['alpha-1-design','alpha-7']);
      positive('river-basin','하천재해 유역면적 (㎢)');
      positive('inland-basin','내수재해 유역면적 (㎢)');
      alpha('2-1','하천재해 유역면적 보정계수',pow('river-basin',1,.3,10));
      alpha('2-2','내수재해 유역면적 보정계수',pow('inland-basin',1,.3,1));
      assign([1,2,3],['alpha-2-1']);
      assign([5,8],['alpha-2-2']);
      positive('road-length','도로·제방부체도로 연장 (km)');
      alpha(9,'도로·제방부체도로 보정계수',sum(1,times(.5,difference(op('max','road-length',1),1))));
      assign([19,28,29],['alpha-7','alpha-9']);
      const facility = (key,label,symbol,fields,expression,indices,urbanIndices)=>{
        use(key,label+' 포함');
        for (const [field,title,settings] of fields) f.number(field,title,{...settings,...when(key,1)});
        alpha(symbol,label+' 보정계수',pick(key,expression,0));
        assign(indices,['alpha-'+symbol]);
        assign(urbanIndices,['alpha-'+symbol,'alpha-7']);
      };
      const facilityCount = (key,label)=>[key,label+' 개소수',{min:1,integer:true}];
      facility('retention','저류시설',4,[['volume','저류용량 (㎥)',{min:1}],facilityCount('retention-sites','저류시설')],
        times(pow('volume',10000,1,10000),sum(1,times(.8,difference('retention-sites',1)))),[],[15,30,31]);
      facility('pump','배수펌프장',5,[['capacity','펌프용량 (㎥/s)',{min:.000001}],facilityCount('pump-sites','배수펌프장')],
        times(op('^',op('min',op('max','capacity',1),100),.45),sum(1,times(.8,difference('pump-sites',1)))),[],[13,32]);
      facility('bridge','교량',6,[['bridge-area','평균 설계면적 (㎡)',{min:1}],facilityCount('bridge-sites','교량')],
        times(times(.007,op('min',op('max','bridge-area',10),10000)),sum(1,times(.5,difference('bridge-sites',1)))),[21],[26]);
      facility('temporary-bridge','가설교량','6-temp',[
        ['temp-area','평균 가설교량 설계면적 (㎡)',{min:1}],facilityCount('temp-sites','가설교량'),
      ],times(times(.007,op('min',op('max','temp-area',10),10000)),sum(1,times(.5,difference('temp-sites',1)))),[],[27]);
      for (const [key,label,plain,adjusted] of [
        ['collapse','붕괴위험지구',[9],[]],['reservoir','재해위험저수지',[11,20],[]],
        ['slope','사면·비탈면 보호',[],[16,36]],['erosion','사방시설·사방댐',[17],[35]],
        ['small','소규모 시설',[18],[37]],['weir','보·낙차공',[],[24]],['intake','취·배수시설',[],[25]],
      ]) facility(key,label,'8-'+key,[facilityCount(key+'-sites',label)],pow(key+'-sites',1,.5),plain,adjusted);
      use('pipes','우수관로 포함');
      const pipes = [['small-pipe','소구경 구분',1],['medium-pipe','400~800mm 미만',1.25],
        ['large-pipe','800mm 이상',1.6],['box-pipe','사각형거',2.2]];
      for (const [key,label] of pipes) f.number(key,label+' 관로 연장 (km)',{initial:0,...when('pipes',1)});
      const pipeLength = pipes.map(([key])=>key).reduce(sum);
      const pipeWeight = divide(pipes.map(([key,,factor])=>times(key,factor)).reduce(sum),pipeLength);
      const appliedPipeLength = op('max',pipeLength,1);
      alpha(3,'관로연장·관경 보정계수',pick('pipes',
        times(sum(1,times(difference(.7,times(.005,appliedPipeLength)),difference(appliedPipeLength,1))),pipeWeight),0));
      assign([14,33],['alpha-3','alpha-7']);
      f.select('alpha-18','중간보고 지역 보정계수',[[1,'산지·농경지'],[1.3,'도심지']]);
      f.replaceRows(row=>/중간보고자료 작성/.test(row.label) ? {...row,corrections:['alpha-18']} : row);
    }
    if (code==='3-2') {
      positive('basin','배수유역면적 (㎢)');
      positive('length','관로·배수로 연장 (km)');
      positive('storage','저류용량 (㎥)');
      use('pump','저류시설 펌프장 포함');
      urban(4);
      alpha(1,'배수유역 보정계수',pow('basin',1,.3,1));
      alpha(2,'관로연장 보정계수',ifBelow('length',10,pow('length',10,.9),pow('length',10,.85)));
      alpha(3,'저류용량 보정계수',pow('storage',10000,1,10000));
      assign([1],['alpha-1','alpha-2','alpha-4']);
      assign([2],['alpha-1','alpha-2','alpha-3','alpha-4']);
      f.select('facility','실시계획 대상시설',[[1,'저류지'],[2,'관로']]);
      f.formula('qty-3','실시계획 시설 보정계수',pick('facility',times(times('alpha-3','alpha-4'),pick('pump',1.2,1)),
        times(times('alpha-1','alpha-2'),'alpha-4')));
      f.replaceRows(row=>{
        if (/가\. 작업계획 수립/.test(row.label)) return {...row,corrections:['alpha-4']};
        if (/관련자료 조사|관련계획 검토|재해현황 조사/.test(row.label) && !row.quantity)
          return {...row,corrections:['alpha-1','alpha-4']};
        return row;
      });
    }
    if (code==='3-3') {
      positive('length','소하천 정비연장 (km)');
      count('bridges','교량 개소수');
      count('retention','천변저류지 개소수');
      assign([...range(1,9),...range(11,15),17,19,...range(31,35)],[],'length');
      assign([10,16],[],'bridges');
      assign([18],[],'retention');
    }
    if (code==='3-4') {
      const unit = op('max','length',1);
      f.formula('work-unit','정비 원단위 적용량',choose('scope',[[1,unit]],divide(op('max','sites',10),10)));
      mode('scope','일반 업무 정비규모 기준',[[1,'정비연장'],[2,'시설 개소수']],1);
      f.number('length','정비연장 (km)',{min:.000001,...when('scope',1)});
      f.number('sites','정비시설 수',{min:1,integer:true,...when('scope',2)});
      assign([...range(1,6),...range(15,19)],[],'work-unit');
      urban(1);
      for (const [keys,key,label,base] of [
        [[7,11],'bridge','소교량 개소수',10],[[9,13],'weir','보·낙차공 개소수',10],
        [[8,12],'stream','세천 정비연장 (km)',1],[[10,14],'road','농로·마을진입도로 연장 (km)',1],
      ]) {
        f.number(key,label,{integer:base===10,initial:0});
        f.formula(key+'-unit',label+' 적용량',ifBelow(key,.000001,0,pow(key,base,1,base)));
        assign(keys,['alpha-1'],key+'-unit');
      }
    }
  } else if (code==='3-5') {
    adminArea('침수피해 읍·면·동 행정구역 합산 면적');
    alpha(1,'행정구역면적 보정계수',ifBelow('admin',100,pow('admin',100,.3),pow('admin',100,.55)));
    urban(2);
    positive('survey-area','침수흔적 측량 면적 (㎡)');
    alpha(3,'침수흔적 측량면적 보정계수',pow('survey-area',100000,.4));
    f.area('area','사업정보 침수면적 (㎡)');
    alpha(4,'침수면적 보정계수',pow('area',100000,.5));
    reuse(5);
    alpha(6,'소규모 침수흔적조사 보정계수',op('^',op('min',divide('area',1000000),1),.2));
    f.replaceRows(row=>{
      if (!row.corrections.length) return row;
      const needsDifficulty=/과거 침수이력|방재시설 현황|수집.*분석|침수피해 현황|침수흔적 측량|침수원인 분석/.test(row.label);
      return {...row,corrections:needsDifficulty ? [...new Set([...row.corrections,'alpha-2'])] : row.corrections};
    });
  } else if (code.startsWith('4-1-')) {
    const wide = code==='4-1-1', general = code==='4-1-2', small = code==='4-1-5';
    const conditional = general || small;
    if (wide) adminArea();
    if (conditional) mode('scope','사업 유형',[[0,'면개념'],[1,'선개념']]);
    if (!wide && code!=='4-1-4') f.area('area','사업정보 사업면적 (㎡)',conditional ? when('scope',0) : {});
    if (conditional || code==='4-1-4') positive('length','사업 연장 (km)',conditional ? when('scope',1) : {});
    const base = general ? 100000 : 50000;
    const size = wide ? divide('admin',100) : conditional
      ? pick('scope',divide('length',10),divide('area',base))
      : code==='4-1-4' ? divide('length',10) : divide('area',base);
    const log = x=>sum(1,op('log',x,5));
    const expr = wide || general ? ifBelow(size,1,op('^',size,.8),log(size))
      : small ? op('min',size,1) : log(op('max',size,1));
    alpha(1,'사업규모 보정계수',expr);
    count('districts','사업·계획지구 수',{min:1,initial:1});
    mode('district-power','지구 여건별 승수',[[.3,'0.3 기본'],[.4,'0.4 평가대상지역·배수유역이 다르거나 협의기관이 2개 이상']],.3);
    alpha(2,'지구수 보정계수',op('^','districts','district-power'));
    const symbols = new Map(entry.notes.map(note=>{
      const [title,details=''] = note.split(' · ');
      return [title,[...details.matchAll(/α\s*([12])/g)].map(match=>'alpha-'+match[1])];
    }));
    use('other-hazards','바람·해안재해 등 선택 평가 포함');
    f.replaceRows(row=>{
      if (/바람재해 및 해안재해/.test(row.label)) return {...row,quantity:'other-hazards'};
      const correction = symbols.get(row.label);
      return correction?.length ? {...row,quantity:null,corrections:correction} : row;
    });
  } else if (code==='4-2' || code==='4-3') {
    adminArea();
    adminAdjustment();
    const recovery = code==='4-2';
    urban(recovery ? 3 : 4);
    count('sites',recovery ? '개소당 공사비 5천만원 이상 복구사업지구 수' : '정비사업지구 개소수',{min:recovery ? 0 : 1});
    if (recovery) {
      alpha(2,'복구사업지구 수 보정계수',pow('sites',10,.75,10));
      assign([2,6],['alpha-2','alpha-3']);
      assign(range(1,18).filter(n=>n!==2 && n!==6),['alpha-1','alpha-3']);
    } else {
      positive('project-cost','총사업비 (억원)');
      alpha(2,'정비사업지구 수 보정계수',ifBelow('project-cost',100,1,pow('sites',1,.75)));
      alpha(3,'총사업비 보정계수',pow('project-cost',100,.55,100));
      assign(range(5,8),['alpha-1','alpha-4']);
      assign(range(9,16),['alpha-2','alpha-3','alpha-4']);
      assign([...range(1,4),17,18],['alpha-2','alpha-4']);
    }
  }
  const result = f.finish();
  if (result.quantities.some(({key,expression})=>key.startsWith('qty-') && expression==null)) {
    result.guidance += ' 별도 판단이 필요한 업무의 적용 배수는 원본 기준을 확인해 입력하세요.';
  }
  return result;
}
