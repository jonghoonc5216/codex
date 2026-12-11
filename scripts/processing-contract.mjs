import {createHash} from 'node:crypto';
import {ReviewError,documentHash} from './review-store.mjs';
import {documentFormat} from '../document-formats.mjs';
import {companyProfilePatch} from '../company-core.mjs';
export const PROCESSED_TYPE='application/vnd.saman.pc-processed';
export const signature=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function unpackProcessed(buffer){
 if(buffer.length<5)throw new ReviewError('PC 처리 결과가 없습니다. PC 실행 도구를 연결하세요.');const n=buffer.readUInt32BE(0);if(n<2||n>14*1024*1024||n+4>buffer.length)throw new ReviewError('PC 처리 결과 크기를 확인하세요.');let processing;try{processing=JSON.parse(buffer.subarray(4,n+4).toString('utf8'));}catch{throw new ReviewError('PC 처리 결과 형식을 확인하세요.');}return {processing,content:buffer.subarray(n+4)};
}
export function checkedDocument(content,processing,{name,kind='notice'}){
 const format=documentFormat(name);if(!format||!content.length||content.length>20*1024*1024)throw new ReviewError('20MB 이하의 지원 문서를 올려주세요.');
 const magic=content.subarray(0,8).toString('hex');if((format.parser==='.pdf'&&!content.subarray(0,1024).includes(Buffer.from('%PDF-')))||(['.docx','.hwpx'].includes(format.parser)&&!magic.startsWith('504b0304'))||(format.parser==='.hwp'&&magic!=='d0cf11e0a1b11ae1'))throw new ReviewError('파일 형식과 확장자가 다릅니다.');
 if(processing?.sha256!==documentHash(content)||!['ready','unreadable'].includes(processing.status)||!Array.isArray(processing.sections)||processing.sections.length>400)throw new ReviewError('원본과 PC 처리 결과가 일치하지 않습니다. 다시 읽어주세요.');
 let size=0;const sections=processing.sections.map((s,i)=>{if(typeof s.text!=='string'||typeof s.id!=='string'||s.id.length>100||typeof s.label!=='string'||s.label.length>150)throw new ReviewError('문서 구역 형식을 확인하세요.');size+=s.text.length;return {id:s.id,label:s.label,text:s.text,...(['text','ocr'].includes(s.method)?{method:s.method}:{}),...(Number.isFinite(s.confidence)&&s.confidence>=0&&s.confidence<=100?{confidence:s.confidence}:{}),...([0,90,270].includes(s.rotation)?{rotation:s.rotation}:{})};});
 if(size>500000||(processing.status==='ready'&&size<20)||new Set(sections.map(s=>s.id)).size!==sections.length)throw new ReviewError('문서 본문 크기·구역을 확인하세요.');
 return {name:String(name).replace(/[\x00-\x1f\x7f/\\]/g,'_').slice(0,180),kind,mime:format.mime,content,sha256:processing.sha256,sections,status:processing.status,error:String(processing.error||'').slice(0,2000)};
}
export function checkedFacts(facts){
 if(!facts||typeof facts!=='object')throw new ReviewError('PC에서 추출한 회사기준이 없습니다.');let profile;try{profile=companyProfilePatch(facts.profile||{});}catch{throw new ReviewError('회사 기준의 PC 추출값을 확인하세요.');}for(const key of ['licensesVerified','creditVerified','reputationVerified'])profile[key]=false;
 return {profile,quotes:Array.isArray(facts.quotes)?facts.quotes.filter(v=>typeof v==='string'&&v.length<=6000).slice(0,8):[],warning:String(facts.warning||'PC에서 읽은 값입니다. 원문 확인이 필요합니다.').slice(0,2000)};
}
export function checkedExperience(data,content){
 if(content.length>10*1024*1024||content.length<4||content.readUInt32LE(0)!==0x04034b50||!data||!Array.isArray(data.records)||data.records.length>20000||!Array.isArray(data.technicians)||data.technicians.length>1000||!Array.isArray(data.companies)||data.companies.length>1000)throw new ReviewError('PC에서 읽은 실적 엑셀 형식을 확인하세요.');
 if(JSON.stringify(data).length>12*1024*1024)throw new ReviewError('실적 데이터가 너무 큽니다.');
 for(const r of data.records){if(String(r.company).includes('\ufffd')||String(r.service).includes('\ufffd'))throw new ReviewError('실적 엑셀의 한글이 손상되었습니다. PC 도구를 갱신하고 다시 등록하세요.');if(!Number.isInteger(r.row)||r.row<1||typeof r.service!=='string'||r.service.length>2000||typeof r.company!=='string'||r.company.length>200)throw new ReviewError('실적 행 형식을 확인하세요.');for(const key of ['amountTotal','amountShare'])if(r[key]!==null&&(!Number.isFinite(r[key])||r[key]<0||r[key]>1e15))throw new ReviewError('실적 금액을 확인하세요.');}return data;
}
export function analysisInput(reviews,refs,id,body){
 const current=reviews.expect(id,body.version),basis=refs.analysisBasis(current,{latest:body.useLatestReferences===true});basis.refreshFields=body.refreshFields!==false;
 const input={project:current.project,version:current.version,documents:reviews.sourceDocuments(id),basis,overrides:current.data.overrides||{},options:{refreshFields:basis.refreshFields,useLatestReferences:body.useLatestReferences===true,selections:body.selections??current.data.analysis?.selections??[]}};return {...input,signature:signature(input)};
}
export function checkedAnalysis(value,input){
 const fields={};for(const key of ['sachek','bunchaek','qualifications','similarServices','previousWork','result']){if(typeof value?.fields?.[key]!=='string'||value.fields[key].length>20000)throw new ReviewError('PC 분석 결과의 항목을 확인하세요.');fields[key]=value.fields[key];}
 if(!Array.isArray(value.evidence)||value.evidence.length>50||!Array.isArray(value.warnings)||value.warnings.length>100||value.warnings.some(v=>typeof v!=='string'||v.length>5000))throw new ReviewError('PC 분석 근거를 확인하세요.');
 for(const e of value.evidence){const d=input.documents.find(d=>d.id===e.documentId),s=d?.sections.find(s=>s.id===e.sectionId);if(!s||typeof e.quote!=='string'||e.quote.length>6000||!s.text.replace(/\s+/g,' ').includes(e.quote.replace(/\s+/g,' ').trim()))throw new ReviewError('분석 근거가 현재 원문과 일치하지 않습니다. 다시 대조하세요.');}
 if(value.comparison?.experience){const exp=value.comparison.experience;if(exp.count!==null&&(!Number.isInteger(exp.count)||exp.count<0||exp.count!==exp.rows?.length))throw new ReviewError('PC 실적 집계 결과를 확인하세요.');if(exp.reference?.id&&exp.reference.id!==input.basis.experienceReference?.id)throw new ReviewError('실적 자료가 변경되었습니다.',409);}
 return {...value,fields,decision:'needs_confirmation',processingLocation:'team-pc',engine:value.engine==='openai'?'openai':'local'};
}
