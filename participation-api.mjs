import {sharedFetch} from './service-config.mjs?v=5.2.3';
import {PORTAL_SESSION} from './portal-core.mjs?v=5.2.3';
import {UserError} from './core.mjs?v=5.2.3';
async function call(path,{method='GET',body,token,fetchImpl=fetch}={}){
  let response;
  try{response=await sharedFetch('/api/participation/'+path,{method,headers:{'X-Saman-Local':'1','X-Saman-Session':sessionStorage.getItem(PORTAL_SESSION)||'',...(body?{'Content-Type':'application/json'}:{}),...(token?{'X-Participation-Token':token}:{})},...(body?{body:JSON.stringify(body)}:{}),cache:'no-store',credentials:'omit'},{fetchImpl,retryAfterRefresh:method==='GET'||(method==='POST'&&path==='unlock')});}catch{throw new UserError('참여검토 공통 저장소가 응답하지 않습니다. 관리자 PC의 공동 서버 실행 상태를 확인한 뒤 재확인하세요.');}
  let result;try{result=await response.json();}catch{throw new UserError('참여검토 공통 저장소 연결이 필요합니다. 서버 연결 상태를 확인하세요.');}
  if(!response.ok)throw new UserError(result.error||'참여검토 요청을 처리하지 못했습니다.',[401,403].includes(response.status)?'PARTICIPATION_LOCKED':'');return result;
}
export const addParticipation=(source,records,options={})=>call('records',{...options,method:'POST',body:{source,records}});
export const unlockParticipation=(code,options={})=>call('unlock',{...options,method:'POST',body:{code}});
export const listParticipation=(token,revision,options={})=>call('records'+(Number.isInteger(revision)?'?since='+revision:''),{...options,token});
export const changeParticipation=(token,action,ids,options={})=>call('records',{...options,token,method:'PATCH',body:{action,ids}});
export const lockParticipation=(token,options={})=>call('unlock',{...options,token,method:'DELETE'});
