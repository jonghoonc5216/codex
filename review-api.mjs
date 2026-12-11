import {localRequest,processedFile} from './local-helper.mjs?v=5.1.0';
import {sharedEndpoint} from './service-config.mjs?v=5.1.0';
import {PORTAL_SESSION} from './portal-core.mjs?v=5.1.0';
import {UserError} from './core.mjs?v=5.1.0';
export const REVIEW_TOKEN='saman.participation.review-token';
async function sharedRequest(path,{method='GET',body,file,token=sessionStorage.getItem(REVIEW_TOKEN)||'',name,download=false,fetchImpl=fetch}={}){
  const endpoint=await sharedEndpoint('/api/participation/reviews/'+path);let response;try{response=await fetchImpl(endpoint,{method,headers:{'X-Saman-Local':'1','X-Saman-Session':sessionStorage.getItem(PORTAL_SESSION)||'','X-Participation-Token':token,...(file?{'Content-Type':file.type==='application/vnd.saman.pc-processed'?file.type:'application/octet-stream','X-File-Name':encodeURIComponent(name||file.name)}:body?{'Content-Type':'application/json'}:{})},...(file?{body:file}:body?{body:JSON.stringify(body)}:{}),cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(download?190000:150000)});}catch{throw new UserError('검토 서버에 연결하지 못했거나 시간이 초과되었습니다. 다시 불러오기로 저장 상태를 확인하세요.');}
  if(download&&response.ok)return response.blob();
  let result;try{result=await response.json();}catch{throw new UserError('검토 서버 응답을 읽지 못했습니다. 업무 서버 연결 상태를 확인하세요.');}
  if(!response.ok)throw new UserError(result.error||'검토 요청을 처리하지 못했습니다.',[401,403].includes(response.status)?'PARTICIPATION_LOCKED':response.status===409?'REVIEW_CONFLICT':'');return result;
}
export async function reviewRequest(path,options={}){
 const {file,body,download}=options,url=new URL(path,'http://localhost/'),route=url.pathname.replace(/^\//,''),parts=route.split('/');
 if(file){const experience=url.searchParams.get('kind')==='experience',company=route==='reference/upload',kind=company?'notice':url.searchParams.get('kind')||'notice',query=new URLSearchParams({kind,...(company&&!experience?{companyKind:url.searchParams.get('kind')}:{})});const processing=await localRequest(experience?'/api/pc/experience':'/api/pc/document?'+query,{file,name:options.name||file.name});return sharedRequest(path,{...options,name:options.name||file.name,file:processedFile(file,processing)});}
 if(route==='reference/reprocess'&&body){const catalog=await sharedRequest('reference'),ref=catalog.versions.find(v=>v.id===catalog.active.company),doc=ref?.documents.find(d=>d.id===body.documentId);if(!doc)throw new UserError('회사 파일이 변경되었습니다. 다시 불러오세요.');const original=await sharedRequest('reference/company-documents/'+doc.id,{...options,method:'GET',body:undefined,download:true}),processing=await localRequest('/api/pc/document?kind=notice&companyKind='+doc.kind,{file:original,name:doc.name});return sharedRequest(path,{...options,body:{...body,processing}});}
 if(['analyze-local','analyze-ai'].includes(parts.at(-1))&&body){const base=parts[0],{apiKey,model,...safeBody}=body,input=await sharedRequest(base+'/analysis-input',{...options,body:safeBody}),analysis=await localRequest('/api/pc/analysis',{body:{input,options:{kind:parts.at(-1)==='analyze-ai'?'ai':'local',apiKey,model}}});return sharedRequest(path,{...options,body:{...safeBody,inputSignature:input.signature,analysis}});}
 if(parts.at(-1)==='evaluate-experience'&&body){const input=await sharedRequest(parts[0]+'/experience-input',options),result=await localRequest('/api/pc/evaluate-experience',{body:input});return sharedRequest(path,{...options,body:{...body,inputSignature:input.inputSignature,result}});}
 if(route==='export'&&download){const input=await sharedRequest('export-input',{...options,download:false});return localRequest('/api/pc/export',{body:input,download:true});}
 return sharedRequest(path,options);
}
export function saveDownload(blob,name){const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}
