import {companyProfile,companyProfilePatch,COMPANY_PROFILE_FIELDS,COMPANY_PROFILE_FLAGS,COMPANY_DOCUMENT_KINDS} from '../company-core.mjs';
import {companyDocumentFacts} from './company-facts.mjs';
import {ReviewError} from './review-store.mjs';

// 화면은 파일만 받는다. 자료의 기준연도·유효기간은 업로드 날짜로 추정하지 않는다.
export function companyFilesData(references,documentId,kind,{replace=true}={}){
  if(!Object.hasOwn(COMPANY_DOCUMENT_KINDS,kind))throw new ReviewError('회사 파일 종류를 확인하세요.');
  const base=references.active('company')||references.latest('company'),old=references.companyDocuments(base?.data.documentIds||[]);
  const ids=references.validateCompanyDocuments([...old.filter(d=>!replace||d.kind!==kind).map(d=>d.id),documentId]);
  const profile=companyProfile(),extraction=[];
  for(const category of Object.keys(COMPANY_DOCUMENT_KINDS)){
    const documents=ids.map(id=>references.companyDocument(id)).filter(d=>d.kind===category),values=new Map();
    for(const doc of documents){const result=references.companyFacts?references.companyFacts(doc.id):companyDocumentFacts(doc);extraction.push({documentId:doc.id,kind:category,status:doc.status,quotes:result.quotes});for(const [key,value]of Object.entries(result.profile)){if(!Object.hasOwn(COMPANY_PROFILE_FIELDS,key)||!value)continue;if(!values.has(key))values.set(key,new Set());values.get(key).add(value);}}
    for(const [key,found]of values){if(key==='licenses')profile.licenses=[...new Set([...found].flatMap(s=>s.split(/,\s*/)))].join(', ');else if(found.size===1){const value=[...found][0];try{companyProfilePatch({[key]:value});profile[key]=value;}catch{extraction.push({kind:category,conflict:key,message:'추출한 값의 형식이 맞지 않아 원문 확인이 필요합니다.'});}}else extraction.push({kind:category,conflict:key,message:'여러 파일의 값이 달라 원문 확인이 필요합니다.'});}
  }
  for(const key of Object.keys(COMPANY_PROFILE_FLAGS))profile[key]=false;
  return {profile,documentIds:ids,extraction,inputMode:'files'};
}

// 회사 공통 파일은 등록 후 추출 결과만 사용하며 원본·전체 본문은 내보내지 않는다.
export function requireReferenceFilePrivacy(path,method){
  const base='/api/participation/reviews/reference';
  if((method==='POST'&&path===base+'/reprocess')||(method==='GET'&&(/^\/api\/participation\/reviews\/reference\/company-documents\/[a-f0-9-]{36}(?:\/text)?$/i.test(path)||/^\/api\/participation\/reviews\/reference\/[a-f0-9-]{36}\/download$/i.test(path))))throw new ReviewError('등록한 회사 파일은 본문 열람·다시 읽기·원본 저장을 제공하지 않습니다. 변경할 때는 새 파일을 등록하세요.',403);
}
