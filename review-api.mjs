import {serviceEndpoint} from './service-config.mjs?v=5.0.0';
import {PORTAL_SESSION} from './portal-core.mjs?v=5.0.0';
import {UserError} from './core.mjs?v=5.0.0';
export const REVIEW_TOKEN='saman.participation.review-token';
export async function reviewRequest(path,{method='GET',body,file,token=sessionStorage.getItem(REVIEW_TOKEN)||'',name,download=false,fetchImpl=fetch}={}){
  const endpoint=serviceEndpoint('/api/participation/reviews/'+path);let response;try{response=await fetchImpl(endpoint,{method,headers:{'X-Saman-Local':'1','X-Saman-Session':sessionStorage.getItem(PORTAL_SESSION)||'','X-Participation-Token':token,...(file?{'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name||file.name)}:body?{'Content-Type':'application/json'}:{})},...(file?{body:file}:body?{body:JSON.stringify(body)}:{}),cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(download?190000:150000)});}catch{throw new UserError('검토 서버에 연결하지 못했거나 시간이 초과되었습니다. 다시 불러오기로 저장 상태를 확인하세요.');}
  if(download&&response.ok)return response.blob();
  let result;try{result=await response.json();}catch{throw new UserError('검토 서버 응답을 읽지 못했습니다. 업무 서버 연결 상태를 확인하세요.');}
  if(!response.ok)throw new UserError(result.error||'검토 요청을 처리하지 못했습니다.',[401,403].includes(response.status)?'PARTICIPATION_LOCKED':response.status===409?'REVIEW_CONFLICT':'');return result;
}
export function saveDownload(blob,name){const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}
