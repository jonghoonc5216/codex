import {UserError} from './core.mjs?v=5.2.4';
// 참여검토·회사자료를 함께 보관하는 저장 전용 서버. 사용기록용 portal-config.json.apiUrl과 구분한다.
export const SERVICE_CONFIG={backendBaseUrl:'',sameOrigin:false};
let loadedAt=0;
export async function loadSharedService({force=false,fetchImpl=fetch}={}){
 if(SERVICE_CONFIG.sameOrigin||(SERVICE_CONFIG.backendBaseUrl&&loadedAt===0))return SERVICE_CONFIG;
 if(!force&&Date.now()-loadedAt<30000)return SERVICE_CONFIG;
 try{const r=await fetchImpl('./assets/shared-service.json?time='+Math.floor(Date.now()/30000),{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(10000)});if(r.ok){const v=await r.json();if(v.app==='saman-shared-store'&&typeof v.url==='string'){serviceBase({backendBaseUrl:v.url});SERVICE_CONFIG.backendBaseUrl=v.url;}}}catch{}
 loadedAt=Date.now();return SERVICE_CONFIG;
}
export async function sharedEndpoint(path,options){await loadSharedService(options);return serviceEndpoint(path);}
export async function sharedFetch(path,init={}, {fetchImpl=fetch,retryAfterRefresh=false,timeoutMs=20000}={}){
 const endpoint=await sharedEndpoint(path,{fetchImpl}),send=url=>fetchImpl(url,{...init,signal:init.signal||AbortSignal.timeout(timeoutMs)});
 let response,error;try{response=await send(endpoint);}catch(e){error=e;}
 if(error||response.status>=500){
  await loadSharedService({force:true,fetchImpl});const fresh=serviceEndpoint(path);
  // 읽기·접근 확인만 재시도하며 추가·저장·삭제 요청은 자동 재전송하지 않는다.
  if(retryAfterRefresh&&fresh!==endpoint&&!init.signal?.aborted)return send(fresh);
 }
 if(error)throw error;return response;
}
export const SERVICE_REQUIRED='공동 저장 서버 연결이 끊어졌습니다. 관리자 PC의 공동 서버 실행 상태를 확인하세요. 지방재정 조회와 문서 처리는 각자 PC 실행 도구를 사용합니다.';
export function serviceBase(config=SERVICE_CONFIG){
  if(!config.backendBaseUrl)return '';
  let url;try{url=new URL(config.backendBaseUrl);}catch{throw new UserError('업무 서버 주소를 확인하세요.','SERVICE_REQUIRED');}
  if(url.username||url.password||url.search||url.hash||(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname))))throw new UserError('업무 서버는 인증정보가 없는 HTTPS 주소를 사용하세요.','SERVICE_REQUIRED');
  return url.href.endsWith('/')?url.href:url.href+'/';
}
export function hasWorkspaceBackend(config=SERVICE_CONFIG){return config.sameOrigin===true||!!serviceBase(config);}
export function serviceEndpoint(path,config=SERVICE_CONFIG){
  if(!path.startsWith('/api/')||path.includes('..'))throw new UserError('업무 서버 요청 경로를 확인하세요.');
  const base=serviceBase(config);if(base)return new URL(path.slice(1),base).href;
  if(config.sameOrigin===true||!globalThis.location)return path;
  throw new UserError(SERVICE_REQUIRED,'SERVICE_REQUIRED');
}
