import {UserError,noticeText} from './core.mjs?v=5.1.1';
import {companyProfile,companyProfilePatch} from './company-core.mjs?v=5.1.1';
export const REVIEW_FIELDS=Object.freeze({sachek:'사책',bunchaek:'분책',qualifications:'참가자격',similarServices:'유사용역',jointVenture:'공동도급',previousWork:'전차',result:'검토결과'});
export const REVIEW_DECISIONS=Object.freeze({pending:'검토 대기',eligible:'참가 가능(조건 확인)',ineligible:'참가 불가',needs_confirmation:'추가 확인 필요'});
export const DOCUMENT_KINDS=Object.freeze({notice:'공고서',task:'과업지시서',rfp:'제안요청서'});
export const REVIEW_CONDITION_FIELDS=Object.freeze(['sachek','bunchaek','qualifications','similarServices']);
export const EMPTY_REVIEW_CONDITION='내용없음';
export function normalizeReviewAiKey(value){const key=String(value||'').trim();if(!/^sk-[A-Za-z0-9_-]{16,512}$/.test(key))throw new UserError('공공데이터포털 키와 별도의 OpenAI API 키를 입력하세요.');return key;}
export const initialReview=()=>({overrides:{},profile:companyProfile(),confirmation:'',analysis:null,completedAt:null,completedBy:'',updatedAt:null,updatedBy:''});
export function effectiveReview(data){
  const fields=Object.fromEntries(Object.keys(REVIEW_FIELDS).map(key=>[key,'']));
  for(const input of [data.analysis?.fields,data.overrides])if(input&&typeof input==='object')for(const key of Object.keys(REVIEW_FIELDS))if(typeof input[key]==='string')fields[key]=input[key];
  if(data.analysis)for(const key of REVIEW_CONDITION_FIELDS)if(!fields[key].trim()||fields[key].replace(/\s/g,'')==='해당사항없음')fields[key]=EMPTY_REVIEW_CONDITION;
  return {...fields,decision:data.overrides?.decision||data.analysis?.decision||'pending'};
}
export function reviewStatus(data,documents=0){return data.completedAt?'완료':data.analysis||data.experience||data.companyReference||Object.keys(data.overrides||{}).length||documents?'검토 중':'미검토';}
const text=(value,max,label)=>{if(typeof value!=='string'||value.length>max||/\u0000/.test(value))throw new UserError(label+' 입력 내용을 확인하세요.');return value.replace(/\r\n?/g,'\n').trim();};
export function reviewPatch(value){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new UserError('검토 입력 내용을 확인하세요.');const patch={};
  if(value.overrides!==undefined){patch.overrides={};for(const [key,item]of Object.entries(value.overrides)){if(!Object.hasOwn(REVIEW_FIELDS,key)&&!['decision','discipline'].includes(key))throw new UserError('지원하지 않는 검토 항목입니다.');if(key==='decision'&&!Object.hasOwn(REVIEW_DECISIONS,item))throw new UserError('검토 판정을 선택하세요.');patch.overrides[key]=text(item,20000,REVIEW_FIELDS[key]||'검토 판정');}}
  if(value.profile!==undefined)patch.profile=companyProfilePatch(value.profile);
  if(value.confirmation!==undefined)patch.confirmation=text(value.confirmation,10000,'검토확인');return patch;
}
export function reviewSourceKey(documents,profile){return JSON.stringify([documents.map(doc=>[doc.id,doc.sha256]).sort((a,b)=>a[0].localeCompare(b[0])),profile]);}
export function validateCompletion(data,documents,{acknowledge=false}={}){
  const values=effectiveReview(data);if(values.decision==='pending'||!values.result.trim())throw new UserError('검토결과와 판정을 작성한 뒤 완료하세요.');
  if(!data.confirmation?.trim())throw new UserError('검토확인을 작성한 뒤 완료하세요.');
  if(!acknowledge)throw new UserError('첨부자료와 검토내용을 직접 확인했음을 체크하세요.');
  return true;
}
export function summaryFields(row,review){const data=review?.data||initialReview(),values=effectiveReview(data);return {id:row.id,title:noticeText(row.title),source:row.source,budget:row.budget??null,date:row.date||'',deadline:row.deadline||'',organization:row.organization||'',announcer:row.announcer||'',number:row.officialNumber===false?'미제공':row.number||'',link:row.link||'',planMonth:row.planMonth||'',addedAt:row.addedAt||'',...values,confirmation:data.confirmation||'',status:reviewStatus(data,review?.documents?.length),completedAt:data.completedAt||'',completedBy:data.completedBy||'',documents:review?.documents||[],analysis:data.analysis,experience:data.experience,companyReference:data.companyReference,profile:data.profile,companyExperience:data.companyExperience};}
