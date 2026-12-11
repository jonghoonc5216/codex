// 팀원 프로그램의 직접입력 집계 방식을 웹 검토용으로 옮긴 모듈.
// 키워드 안에서는 OR, 조건 행 사이에서는 AND. 공고문 자동 추출과 분리한다.
export const EXPERIENCE_SCOPES=Object.freeze({similarServices:'회사 유사용역',sachek:'사책',bunchaek:'분책'});
const normalize=value=>String(value??'').replace(/\s+/g,'');
export const splitExperienceKeywords=value=>[...new Set(String(value||'').split(/[,;/|]|또는/).map(v=>v.trim()).filter(Boolean))];
function number(value,label,{integer=false,max=100000000}={}){if(value===null||value===undefined||String(value).trim()==='')return null;const n=Number(String(value).replaceAll(',',''));if(!Number.isFinite(n)||n<0||n>max||(integer&&!Number.isInteger(n)))throw new Error(label+' 입력을 확인하세요.');return n;}
function date(value){if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))throw new Error('기준일을 확인하세요.');const d=new Date(value+'T00:00:00Z');if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==value)throw new Error('기준일을 확인하세요.');return value;}
export function experienceCriteria(input){
  if(!input||typeof input!=='object')throw new Error('실적 조건을 입력하세요.');
  const rows=Array.isArray(input.requirements)?input.requirements:[];if(!rows.length||rows.length>5)throw new Error('실적 조건을 1~5개 입력하세요.');
  const requirements=rows.map((r,i)=>{if(!Object.hasOwn(EXPERIENCE_SCOPES,r.scope))throw new Error('실적 조건의 구분을 확인하세요.');const keywords=splitExperienceKeywords(r.keywords);if(!keywords.length||keywords.length>30||keywords.some(k=>k.length>100))throw new Error('실적 키워드를 입력하세요.');return {key:'condition_'+i,scope:r.scope,keywords,required:number(r.required,'필요 건수',{integer:true,max:10000})};});
  const years=number(input.years,'최근 연수',{integer:true,max:100}),minYearsAgo=number(input.minYearsAgo,'제외 최근 연수',{integer:true,max:100});if(minYearsAgo!==null&&(years===null||minYearsAgo>=years))throw new Error('과거 기간의 시작·종료 연수를 확인하세요.');
  return {date:date(input.date),years,minYearsAgo,minTotal:number(input.minTotal,'총계약금액'),minShare:number(input.minShare,'삼안지분금액'),company:String(input.company||'').trim().slice(0,100),requirements,sachek:String(input.sachek||'').trim().slice(0,100),bunchaek:String(input.bunchaek||'').trim().slice(0,100)};
}
function subtractYears(value,years){const [y,m,d]=value.split('-').map(Number),last=new Date(Date.UTC(y-years,m,0)).getUTCDate();return `${y-years}-${String(m).padStart(2,'0')}-${String(Math.min(d,last)).padStart(2,'0')}`;}
const verdict=(counts,requirements)=>!requirements.length||requirements.some(r=>r.required===null)?null:requirements.every(r=>counts[r.key]>=r.required);
export function evaluateExperience(dataset,input){
  const criteria=experienceCriteria(input),{requirements}=criteria;
  if(!dataset.technicians?.length||!Array.isArray(dataset.records))throw new Error('활성 실적 엑셀을 먼저 등록하세요.');
  if(requirements.some(r=>r.scope==='similarServices')&&(!criteria.company||!dataset.companies.includes(criteria.company)))throw new Error('회사 실적의 회사 구분을 선택하세요. 타사 실적은 회사 실적에 합산하지 않습니다.');
  for(const role of ['sachek','bunchaek'])if(criteria[role]&&!dataset.technicians.includes(criteria[role]))throw new Error('엑셀에 없는 기술자입니다. 후보를 다시 선택하세요.');
  const start=criteria.years===null?null:subtractYears(criteria.date,criteria.years),end=criteria.minYearsAgo===null?criteria.date:subtractYears(criteria.date,criteria.minYearsAgo);
  const details=new Map(),warnings=[...(dataset.warnings||[]),'기술자 실적에는 타사 재직 중 실적이 포함될 수 있습니다. 경력·참여 증명과 공고 인정 범위를 확인하세요.','사책·분책의 등급·경력·보유 자격은 별도 확인 대상이며 실적 건수 충족은 최종 참가 판정이 아닙니다.'];
  if(requirements.some(r=>r.required===null))warnings.push('필요 건수가 비어 있는 조건은 건수만 집계하며 충족·미달을 판정하지 않습니다.');
  const matches=(record,req)=>{
    if(record.nature&&!record.nature.includes('공공'))return false;
    if(start&&(!record.completed||record.completed<start||record.completed>end))return false;
    if(criteria.minTotal!==null&&(record.amountTotal===null||record.amountTotal<criteria.minTotal))return false;
    if(criteria.minShare!==null&&(record.amountShare===null||record.amountShare<criteria.minShare))return false;
    const hay=normalize([record.law,record.lawDetail,record.service].join(' '));return req.keywords.some(k=>hay.includes(normalize(k)));
  };
  function count(name,scope){const relevant=requirements.filter(r=>r.scope===scope),counts={};for(const req of relevant){const seen=new Set(),items=[];for(const row of dataset.records){if(scope==='similarServices'?row.company!==criteria.company:!row.technicians.includes(name))continue;if(!matches(row,req))continue;const key=row.service||'row-'+row.row;if(seen.has(key))continue;seen.add(key);items.push({row:row.row,company:row.company,service:row.service,completed:row.completed,amountTotal:row.amountTotal,amountShare:row.amountShare,law:row.law,lawDetail:row.lawDetail});}counts[req.key]=items.length;details.set(JSON.stringify([scope,name,req.key]),items);}return {name,scope,counts,passed:verdict(counts,relevant)};}
  const company=count(criteria.company,'similarServices'),technicians=dataset.technicians.map(name=>({name,sachek:count(name,'sachek'),bunchaek:count(name,'bunchaek')}));
  const roles=Object.fromEntries(['sachek','bunchaek'].map(role=>[role,technicians.find(t=>t.name===criteria[role])?.[role]||null]));
  return {criteria,company,technicians,roles,details:Object.fromEntries(details),warnings};
}
export function experienceSummary(result,scope){const reqs=result.criteria.requirements.filter(r=>r.scope===scope);if(!reqs.length)return '';const target=scope==='similarServices'?result.company:result.roles[scope],c=result.criteria;return `${EXPERIENCE_SCOPES[scope]} · ${target?.name||'후보 미지정'}\n기준일 ${c.date} / ${c.years===null?'기간 제한 없음':c.minYearsAgo!==null?`${c.years}~${c.minYearsAgo}년 전`:`최근 ${c.years}년`} / 총계약 ${c.minTotal===null?'제한 없음':c.minTotal+'백만원 이상'} / 삼안지분 ${c.minShare===null?'제한 없음':c.minShare+'백만원 이상'}\n`+reqs.map(r=>`${r.keywords.join(' / ')}: ${target?target.counts[r.key]:'—'}건 / 필요 ${r.required===null?'미입력':r.required+'건'}`).join('\n')+'\n'+(!target?'후보 지정 필요':target.passed===null?'건수 집계만 · 조건 확인 필요':target.passed?'실적 건수 충족 · 원문·증빙 확인 필요':'실적 건수 미달 · 원문·증빙 확인 필요');}
