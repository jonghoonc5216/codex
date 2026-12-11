export const COMPANY_PROFILE_FIELDS=Object.freeze({name:'회사명',location:'본점 소재지',licenses:'등록면허·업종',licenseValidUntil:'면허 유효기간',creditRating:'기업신용평가 등급',creditYear:'신용평가 적용연도',creditValidFrom:'신용평가 유효 시작일',creditValidUntil:'신용평가 유효 종료일',reputation:'신인도·벌점사항',reputationYear:'신인도 적용연도',reputationValidUntil:'신인도 유효기간'});
export const COMPANY_PROFILE_FLAGS=Object.freeze({licensesVerified:'면허·업종 확인',creditVerified:'기업신용평가 확인',reputationVerified:'신인도·벌점 확인'});
export const COMPANY_DOCUMENT_KINDS=Object.freeze({engineering:'엔지니어링 수첩·등록면허',credit:'기업신용평가서',reputation:'신인도·벌점자료'});
export function companyProfile(value={}){return {...Object.fromEntries(Object.keys(COMPANY_PROFILE_FIELDS).map(key=>[key,String(value[key]??'')])),name:value.name||'(주)삼안',location:value.location||'경기도 과천시',...Object.fromEntries(Object.keys(COMPANY_PROFILE_FLAGS).map(key=>[key,value[key]===true])),experience:typeof value.experience==='string'?value.experience:''};}
export function companyProfilePatch(input){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('회사 기준을 확인하세요.');const result={};
  for(const [key,value]of Object.entries(input)){
    if(Object.hasOwn(COMPANY_PROFILE_FLAGS,key)){if(typeof value!=='boolean')throw new Error('회사 자료 확인 체크를 확인하세요.');result[key]=value;continue;}
    if(!Object.hasOwn(COMPANY_PROFILE_FIELDS,key)&&key!=='experience')throw new Error('회사 검토기준 항목을 확인하세요.');
    const max=['name','location'].includes(key)?300:/(Year|Until|From)$/.test(key)?10:12000;
    if(typeof value!=='string'||value.length>max||value.includes('\0'))throw new Error('회사 기준 입력을 확인하세요.');const v=value.trim();
    if(/Year$/.test(key)&&v&&!/^(19|20)\d{2}$/.test(v))throw new Error('자료 적용연도를 네 자리로 입력하세요.');
    if(/(?:Until|From)$/.test(key)&&v&&(!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v))throw new Error('자료 유효기간을 확인하세요.');result[key]=v;
  }return result;
}
export function companyMaterialStatus(profile,kind,date){
  const p=companyProfile(profile),year=date.slice(0,4),map={engineering:['licenses','licensesVerified',null,'licenseValidUntil'],credit:['creditRating','creditVerified','creditYear','creditValidUntil'],reputation:['reputation','reputationVerified','reputationYear','reputationValidUntil']},[value,verified,annual,expiry]=map[kind];
  if(!p[value])return {status:'missing',message:'자료 미제공'};
  if(!p[verified])return {status:'unverified',message:'자료 내용 확인 전'};
  if(kind==='credit'&&p.creditValidFrom&&p.creditValidFrom>date)return {status:'not_yet_valid',message:'대조 기준일보다 신용평가 유효 시작일이 늦습니다.'};
  if(p[expiry]&&p[expiry]<date)return {status:'expired',message:'유효기간 경과 · 갱신 필요'};
  if(annual&&p[annual]!==year)return {status:p[expiry]?'renewal_due':'expired',message:'해당 연도 자료 확인·갱신 필요'};
  if(kind==='credit'&&!p[expiry])return {status:'unverified',message:'신용평가서 유효기간 입력 필요'};
  return {status:'ready',message:p[expiry]?'유효기간 확인됨':'입력 자료 확인됨'};
}
