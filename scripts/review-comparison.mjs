import {companyProfile,companyMaterialStatus} from '../company-core.mjs';
const norm=v=>String(v||'').replace(/\s+|[·ㆍ・,，()（）「」｢｣]/g,'');
const companyName=v=>norm(v).replace(/주식회사|주/g,'');
const specialties=[['조경',/조경/],['도시계획',/도시\s*계획/],['교통',/교통/],['도로·공항',/도로\s*[·ㆍ・,및과/]*\s*공항|도로공항/],['수자원개발',/수자원\s*개발/],['토질·지질',/토질\s*[·ㆍ/]*\s*지질/],['토목구조',/토목\s*구조/],['상하수도',/상\s*[·ㆍ/]*\s*하수도/]];
export function qualificationsAgainstCompany(text,profile,date){
  const p=companyProfile(profile),license=companyMaterialStatus(p,'engineering',date),checks=[],construction=text.match(/건설\s*부문\s*[:：]?\s*([^\n;]{0,400})/),required=specialties.filter(([,re])=>re.test(construction?.[1]||'')).map(([name])=>name);
  const add=(label,matched,detail)=>{const candidate=matched&&license.status==='unverified';checks.push({label,status:license.status==='ready'?(matched?'matched':'not_listed'):candidate?'candidate_match':license.status,detail:license.status==='ready'?detail:candidate?'파일 추출 문구 일치 후보 · 원문 확인 필요':license.message});};
  if(/학술\s*[·ㆍ\s]*연구|1169/.test(text))add('학술·연구용역 (업종코드 1169)',/1169|학술[·ㆍ\s]*연구용역/.test(p.licenses),'회사 등록 업종·코드 대조');
  if(/엔지니어링/.test(text)){const missing=required.filter(name=>!specialties.find(([v])=>v===name)[1].test(p.licenses));add('엔지니어링사업자'+(required.length?' / 건설부문: '+required.join(', '):''),/엔지니어링/.test(p.licenses)&&!missing.length,missing.length?'회사 자료에서 확인되지 않은 분야: '+missing.join(', '):'등록 문구와 명시된 건설부문 분야 일치');}
  if(/기술사\s*(?:법|사무소)/.test(text))add('기술사사무소',/기술사사무소/.test(norm(p.licenses)),'회사 등록 기술사사무소 문구 대조');
  if(/정부출연연구기관|정부\s*출연\s*연구|연구기관.*제8조|제8조.*연구기관/.test(text))checks.push({label:'법률에 따라 설립된 연구기관 등',status:'needs_confirmation',detail:'기관 설립 근거와 다른 자격과의 대체 관계 확인 필요'});
  const locations=[...text.matchAll(/(?:본점|주된\s*영업소)[^\n.]{0,100}?(서울특별시|경기도|과천시|인천광역시|부산광역시|강원특별자치도|충청북도|충청남도|전북특별자치도|전라남도|경상북도|경상남도|제주특별자치도)/g)].map(m=>m[1]);
  for(const location of [...new Set(locations)])checks.push({label:'본점 소재지: '+location,status:p.location.includes(location)?'matched':'needs_confirmation',detail:p.location.includes(location)?'회사 소재지 '+p.location:'회사 소재지 '+p.location+' / 지역 예외·기준일 확인 필요'});
  const alternatives=/또는|혹은|어느\s*하나|중\s*1/.test(text),complex=/공동\s*(?:수급|도급)|예외|제외|단[,，\s]|중소기업|소상공인|직접생산|실적|연구기관|모두|동시/.test(text);
  return {checks,relation:alternatives?'대체 자격(OR) 포함 · 원문 관계 확인':'명시 조건별 대조',status:!text||!checks.length?'missing':checks.every(c=>c.status==='matched')&&!alternatives&&!complex?'matched':'needs_confirmation',note:alternatives?'각 자격을 모두 필수로 단정하지 않았습니다. OR·하위 분야 조건은 원문과 함께 확인하세요.':complex?'예외·추가 조건이 있어 최종 적용 관계를 확인하세요.':''};
}
function offset(date,count,unit){const [y,m,d]=date.split('-').map(Number),base=new Date(Date.UTC(y,m-1,1));if(unit==='years')base.setUTCFullYear(y-count);else base.setUTCMonth(m-1-count);return `${base.getUTCFullYear()}-${String(base.getUTCMonth()+1).padStart(2,'0')}-${String(Math.min(d,new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth()+1,0)).getUTCDate())).padStart(2,'0')}`;}
export function companyExperienceAgainstRule(rule,dataset,profile,date,reference){
  const result={status:'missing',count:null,rows:[],rule,reference:reference||null,date,notes:[...(rule.uncertainties||[])]};
  if(!rule.raw){result.notes.push('문서의 유사용역 조건을 먼저 확인하세요.');return result;}
  if(!dataset){result.notes.push('실적 엑셀이 등록·활성화되지 않았습니다.');return result;}
  if(rule.conflicts?.length){result.status='needs_confirmation';result.notes.push('조건 상충으로 자동 건수 집계를 보류했습니다. 원문 구간을 선택하여 다시 정리하세요.');return result;}
  if(result.notes.some(v=>v.includes('서로 다른 최소 금액'))){result.status='needs_confirmation';return result;}
  if(!rule.keywords.length&&!rule.topics.length){result.status='needs_confirmation';result.notes.push('실적의 용역 범위를 식별하지 못했습니다. 직접 조건을 입력하세요.');return result;}
  if(result.notes.some(v=>v.includes('날짜 기준'))){result.status='needs_confirmation';return result;}
  const company=companyName(profile.name),start=rule.years!==null?offset(date,rule.years,'years'):rule.months!==null?offset(date,rule.months,'months'):null,seen=new Set();let unknown=0;
  if(!dataset.companies.some(v=>companyName(v)===company)){result.notes.push('엑셀에서 '+profile.name+' 회사 구분을 찾지 못했습니다.');return result;}
  for(const row of dataset.records){
    if(companyName(row.company)!==company)continue;const hay=norm([row.law,row.lawDetail,row.service].join(' '));
    if(!rule.topics.every(topic=>hay.includes(norm(topic)))||(rule.keywords.length&&!rule.keywords.some(word=>hay.includes(norm(word)))))continue;
    if(rule.publicOnly&&row.nature&&!row.nature.includes('공공'))continue;
    const amount=rule.amountBasis==='share'?row.amountShare:row.amountTotal;
    if((rule.publicOnly&&!row.nature)||(start&&!row.completed)||(rule.minAmount!==null&&amount===null)){unknown++;continue;}
    if(start&&(row.completed<start||row.completed>date))continue;
    if(rule.minAmount!==null&&amount*1000000<rule.minAmount)continue;
    const key=row.service||'row-'+row.row;if(seen.has(key))continue;seen.add(key);result.rows.push({row:row.row,company:row.company,service:row.service,completed:row.completed,amountTotal:row.amountTotal,amountShare:row.amountShare});
  }
  result.count=result.rows.length;result.start=start;result.status='counted';
  if(unknown)result.notes.push('기간·금액·발주 성격이 미확인인 관련 실적 '+unknown+'행은 후보 건수에서 제외했습니다.');
  if(rule.required===null)result.notes.push('최소 필요 건수는 원문에서 명시되지 않아 충족·미달을 판정하지 않습니다.');
  else result.notes.push(result.count>=rule.required?'필요 건수 이상인 실적 후보가 있습니다.':'등록 실적의 후보 건수가 필요 건수보다 적습니다. 증빙·자료 누락을 확인하세요.');
  result.notes.push('동일 용역명은 1건으로 집계했습니다. 실제 계약·용역 분류·금액 증빙을 확인하세요.');return result;
}
export function compareReviewCompany(analysis,{profile,project,experienceData,experienceReference,companyReference}={}){
  const p=companyProfile(profile),instant=project?.date&&Number.isFinite(Date.parse(project.date))?new Date(project.date):new Date(),date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(instant),qualifications=qualificationsAgainstCompany(analysis.fields.qualifications,p,date),experience=companyExperienceAgainstRule(analysis.conditions.experience,experienceData,p,date,experienceReference),materials=Object.fromEntries(['engineering','credit','reputation'].map(kind=>[kind,companyMaterialStatus(p,kind,date)]));
  const registered=companyReference?.documents||[];
  for(const kind of ['engineering','credit','reputation'])if(materials[kind].status==='missing'&&registered.some(d=>d.kind===kind))materials[kind]={status:'needs_confirmation',message:'파일 등록됨 · 추출한 값이 없어 원문 확인 필요'};
  if(registered.some(d=>d.kind==='engineering'))for(const check of qualifications.checks)if(check.status==='missing')check.detail='면허 파일 등록됨 · 원문 조건 확인 필요';
  const text=[`${p.name} / 본점 ${p.location}`,`대조 기준일: ${date}${companyReference?' / 회사 자료 '+companyReference.label+' v'+companyReference.serial:' / 용역별 입력 회사 기준'}`,'','참가자격 대조',...qualifications.checks.map(c=>`- ${c.label}: ${c.status==='matched'?'일치 확인':c.status==='not_listed'?'회사 자료에 미기재':c.detail} ${c.status==='matched'?'('+c.detail+')':''}`)];
  if(!qualifications.checks.length)text.push('- 공고의 참가자격 구간 확인 필요');if(qualifications.note)text.push('- '+qualifications.note);
  text.push('','회사 유사용역 대조');const rule=experience.rule;
  if(rule.raw){text.push(`- 기간: ${rule.years!==null?'최근 '+rule.years+'년':rule.months!==null?'최근 '+rule.months+'개월':'원문에 명시된 기간 제한 미확인'} / 최소 ${rule.amountBasis==='share'?'삼안지분금액':'총계약금액'}: ${rule.minAmount===null?'명시 금액 미확인':new Intl.NumberFormat('ko-KR').format(rule.minAmount)+'원'}`);if(rule.singleContract)text.push('- 단일계약 조건: 실적별 계약 증빙 확인');if(rule.topics.length)text.push('- 필수 관련 분야: '+rule.topics.join(', '));if(rule.keywords.length)text.push('- 용역 범위: '+rule.keywords.join(', '));}
  text.push(experience.count===null?'- 실적 건수 대조 대기':'- '+p.name+' 조건 일치 실적 후보: '+experience.count+'건');if(experience.reference)text.push('- 실적 자료: '+experience.reference.label+' v'+experience.reference.serial);text.push(...experience.notes.map(n=>'- '+n));
  text.push('','기업신용평가: '+materials.credit.message+(p.creditRating?' / '+p.creditRating:''),'신인도·벌점: '+materials.reputation.message+(p.reputation?' / '+p.reputation:''),'',`사책: ${analysis.fields.sachek} / 분책: ${analysis.fields.bunchaek}`,'종합: 추가 확인 필요. 자격의 대체·예외 관계와 실적 증빙을 확인한 뒤 검토확인을 작성하세요.');
  return {qualifications,experience,materials,date,companyReference:companyReference||null,decision:'needs_confirmation',text:text.join('\n')};
}
