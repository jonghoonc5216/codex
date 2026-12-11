import {UserError} from './core.mjs?v=5.0.0';
// 공동 검토·문서 처리용 서버. 사용기록용 portal-config.json.apiUrl과 구분한다.
export const SERVICE_CONFIG={backendBaseUrl:'',sameOrigin:false};
export const SERVICE_REQUIRED='공동 검토·문서 처리 서버 연결이 필요합니다. 현재 웹에서는 나라장터 사전규격·입찰공고·발주계획과 나라장터 계약검색을 사용할 수 있습니다.';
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
