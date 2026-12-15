import {UserError} from './core.mjs?v=5.2.3';
import {loadSharedService,serviceBase} from './service-config.mjs?v=5.2.3';

export const SHARED_OWNER_LAUNCH='saman-shared-store://start';
let launching=false;

export async function connectSharedStore({fetchImpl=fetch}={}){
  try{
    const config=await loadSharedService({force:true,fetchImpl}),base=serviceBase(config);
    if(!base&&!config.sameOrigin)throw new Error('not configured');
    const url=base?new URL('health',base).href:'/health';
    const response=await fetchImpl(url,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(4000)}),value=await response.json();
    if(!response.ok||value.app!=='saman-shared-store'||value.protocol!==1)throw new Error('not shared storage');
    return value;
  }catch{
    throw new UserError('공동저장소에 연결하지 못했습니다. 관리자 PC에서 공동저장소를 실행한 뒤 연결 확인을 다시 누르세요.','SHARED_STORE_REQUIRED');
  }
}

export async function waitForSharedStore({attempts=60,timeoutMs=180000,pause=()=>new Promise(resolve=>setTimeout(resolve,2000)),fetchImpl=fetch}={}){
  const deadline=Date.now()+timeoutMs;
  for(let attempt=0;attempt<attempts;attempt++){
    try{return await connectSharedStore({fetchImpl});}catch{}
    if(Date.now()>=deadline)break;
    if(attempt+1<attempts)await pause();
  }
  throw new UserError('실행 또는 웹 연결을 확인하지 못했습니다. 이 버튼은 공동저장소가 설치된 관리자 PC에서만 실행됩니다. 실행 확인창에서 ‘열기’를 선택했는지 확인하고, 잠시 후 연결 확인을 누르세요.','SHARED_STORE_REQUIRED');
}

export function mountSharedOwnerLaunchControl(parent,{wait=waitForSharedStore,connect=connectSharedStore,onReady=()=>{}}={}){
  if(!parent)return;
  const group=document.createElement('div');group.className='shared-owner-launch-control';
  const launch=document.createElement('a');launch.className='button quiet';launch.href=SHARED_OWNER_LAUNCH;launch.target='_top';launch.textContent='공동저장소 실행';
  const check=document.createElement('button');check.className='button quiet';check.type='button';check.textContent='연결 확인';
  const help=document.createElement('p');help.className='help';help.textContent='공동저장소 실행은 관리자 PC에서만 가능합니다. 팀원은 관리자에게 실행을 요청한 뒤 연결 확인을 누르세요.';
  const status=document.createElement('p');status.className='help shared-owner-launch-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  function ready(value){status.textContent='공동저장소 연결 완료 · 접근번호를 입력하고 확인을 누르세요.';onReady(value);}
  launch.addEventListener('click',event=>{
    if(launching||check.disabled){event.preventDefault();status.textContent='공동저장소 연결을 확인하고 있습니다. 잠시 기다려 주세요.';return;}
    launching=true;launch.setAttribute('aria-disabled','true');launch.setAttribute('aria-busy','true');check.disabled=true;launch.textContent='실행 확인 중…';
    status.textContent='실행 확인창에서 ‘열기’를 선택하세요. 서버 실행과 웹 연결 주소 갱신에 약 1~3분이 걸릴 수 있습니다.';
    Promise.resolve().then(()=>wait()).then(ready).catch(error=>{status.textContent=error.message;}).finally(()=>{
      launching=false;launch.removeAttribute('aria-disabled');launch.removeAttribute('aria-busy');check.disabled=false;launch.textContent='공동저장소 실행';
    });
  });
  check.addEventListener('click',async()=>{
    if(launching)return;check.disabled=true;status.textContent='공동저장소 연결을 확인합니다…';
    try{ready(await connect());}catch(error){status.textContent=error.message;}finally{check.disabled=false;}
  });
  group.append(launch,check,help,status);parent.append(group);return group;
}
