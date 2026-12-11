import {PORTAL_SESSION,PORTAL_REMEMBER,PORTAL_LOGS,displayName,verifyAccessCode,makeSession,readSession,encryptRecord,keyVerifier} from './portal-core.mjs?v=5.0.0';
let settingsPromise;
export function portalSettings(){return settingsPromise??=fetch('./assets/portal-config.json',{cache:'no-store'}).then(async response=>{if(!response.ok)throw new Error('로그인 설정을 불러오지 못했습니다. 새로고침해 주세요.');return response.json();});}
export async function currentPortalSession(){
  try{
    const config=await portalSettings(),saved=localStorage.getItem(PORTAL_REMEMBER),active=await readSession(sessionStorage.getItem(PORTAL_SESSION));
    if(active&&await keyVerifier(active.key)===config.verifier&&(!active.remember||saved))return active;
    sessionStorage.removeItem(PORTAL_SESSION);
    const remembered=await readSession(saved);
    if(!remembered||remembered.remember!==true||await keyVerifier(remembered.key)!==config.verifier){if(saved)localStorage.removeItem(PORTAL_REMEMBER);return null;}
    sessionStorage.setItem(PORTAL_SESSION,saved);return {...remembered,restored:true};
  }catch{return null;}
}
export async function requirePortalSession(tool){
  const session=await currentPortalSession();
  if(!session){location.replace('./?v=5.0.0#'+tool);return new Promise(()=>{});}
  document.documentElement.dataset.portalReady='true';
  return session;
}
export function trackToolUsage(tool){
  const actions={'check-button':'recheck','bid-history-search':'year-search','contract-search-button':'contract-search','export-button':'export','bid-history-export':'export','contract-export-button':'export','company-export-button':'export'};
  document.addEventListener('click',event=>{const button=event.target.closest('button');if(button&&actions[button.id]&&!button.disabled)window.parent.postMessage({type:'saman:usage',tool,action:actions[button.id]},location.origin);},true);
  setInterval(async()=>{if(!await currentPortalSession())location.replace('./?v=5.0.0#'+tool);},60000);
}
async function apiCall(config,path,body,token=''){
  if(config.provider==='google-apps-script')return googleCall(config,path,{...body,token});
  const endpoint=new URL(config.apiUrl);if(endpoint.protocol!=='https:'&&!['127.0.0.1','localhost'].includes(endpoint.hostname))throw new Error('로그인 서버 주소를 확인해 주세요.');
  const response=await fetch(new URL(path,endpoint.href.endsWith('/')?endpoint.href:endpoint.href+'/'),{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body),credentials:'omit',signal:AbortSignal.timeout(15000),cache:'no-store'});
  const result=await response.json();if(!response.ok)throw new Error(result.error||'기록 서버에 연결하지 못했습니다.');return result;
}
function googleCall(config,path,body){
  const url=new URL(config.apiUrl);if(url.origin!=='https://script.google.com'||!/^\/macros\/s\/[a-z\d_-]+\/exec$/i.test(url.pathname))throw new Error('Google 기록 서버 주소를 확인해 주세요.');
  return new Promise((resolve,reject)=>{
    const nonce=crypto.randomUUID(),frame=document.createElement('iframe'),form=document.createElement('form');frame.name='portal-'+nonce;frame.hidden=true;frame.title='사용기록 서버 연결';form.hidden=true;form.method='post';form.action=url.href;form.target=frame.name;
    for(const [name,value]of Object.entries({nonce,action:path==='v1/login'?'login':'events',payload:JSON.stringify(body)})){const input=document.createElement('input');input.name=name;input.value=value;form.append(input);}
    const cleanup=()=>{clearTimeout(timer);window.removeEventListener('message',receive);form.remove();frame.remove();};
    const receive=event=>{if(!/^https:\/\/(?:script\.google\.com|[a-z\d-]+\.googleusercontent\.com)$/i.test(event.origin)||event.data?.type!=='saman:portal-response'||event.data.nonce!==nonce)return;cleanup();if(event.data.ok)resolve(event.data);else reject(new Error(event.data.error||'Google 기록 저장에 실패했습니다.'));};
    const timer=setTimeout(()=>{cleanup();reject(new Error('Google 기록 서버 응답이 늦습니다. 잠시 후 다시 시도해 주세요.'));},45000);
    window.addEventListener('message',receive);document.body.append(frame,form);form.submit();
  });
}
export async function loginPortal(name,code,remember=false){
  const config=await portalSettings(),label=displayName(name),key=await verifyAccessCode(code,config);
  if(!key)throw new Error('전화번호가 맞지 않습니다. 부서에서 안내받은 번호를 입력해 주세요.');
  let token='';if(config.apiUrl)token=(await apiCall(config,'v1/login',{name:label,code,remember:remember===true})).token;
  const stored=await makeSession(label,key,token,Date.now(),remember===true),serialized=JSON.stringify(stored);
  if(remember)localStorage.setItem(PORTAL_REMEMBER,serialized);else localStorage.removeItem(PORTAL_REMEMBER);
  sessionStorage.setItem(PORTAL_SESSION,serialized);
  const session=await currentPortalSession();await recordUsage(session,'portal','login');return session;
}
let recordChain=Promise.resolve();
export function recordUsage(session,tool,action){
  if(!session)return Promise.resolve();
  recordChain=recordChain.catch(()=>{}).then(async()=>{
    const event={id:crypto.randomUUID(),name:session.name,session:session.id,tool,action,at:new Date().toISOString()},sealed=await encryptRecord(event,session.key);
    localStorage.setItem(PORTAL_LOGS+'.'+event.id,JSON.stringify(sealed));
    const config=await portalSettings();if(config.apiUrl)await apiCall(config,'v1/events',config.provider==='google-apps-script'?{records:[{id:event.id,at:event.at,sealed}]}:{events:[event]},session.token);
  });
  return recordChain;
}
export async function logoutPortal(){const session=await currentPortalSession();try{await recordUsage(session,'portal','logout');}finally{sessionStorage.removeItem(PORTAL_SESSION);localStorage.removeItem(PORTAL_REMEMBER);}}
