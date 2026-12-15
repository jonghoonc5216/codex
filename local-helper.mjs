import {PORTAL_SESSION} from './portal-core.mjs?v=5.2.4';import {UserError} from './core.mjs?v=5.2.4';
export const HELPER_URL='http://127.0.0.1:4186',HELPER_DOWNLOAD='https://github.com/jonghoonc5216/codex/releases/latest/download/SamAn-PC-Helper.exe';
export const HELPER_LAUNCH='saman-pc-helper://start';
let readyAt=0,launching=false;
export const helperReady=()=>Date.now()-readyAt<30000;
export async function connectHelper({fetchImpl=fetch}={}){try{const r=await fetchImpl(HELPER_URL+'/health',{cache:'no-store',signal:AbortSignal.timeout(2500)}),v=await r.json();if(!r.ok||v.app!=='saman-pc-helper'||v.protocol!==1)throw new Error();readyAt=Date.now();return v;}catch{throw new UserError('PC 도구가 꺼져 있거나 연결되지 않습니다. ‘PC 도구 실행’을 누르세요. 처음 사용하는 PC는 새 도구를 한 번 내려받아 실행해야 합니다. 실행 후에도 연결되지 않으면 브라우저의 로컬 네트워크 허용 상태를 확인하세요.','PC_HELPER_REQUIRED');}}
export async function localRequest(path,{body,file,name,download=false,signal,fetchImpl=fetch}={}){
 if(!helperReady())await connectHelper({fetchImpl});let response;
 try{response=await fetchImpl(HELPER_URL+path,{method:'POST',headers:{'X-Saman-Local':'1','X-Saman-Session':globalThis.sessionStorage?.getItem(PORTAL_SESSION)||'',...(file?{'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name||file.name)}:{'Content-Type':'application/json'})},body:file||JSON.stringify(body||{}),credentials:'omit',cache:'no-store',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(150000)]):AbortSignal.timeout(150000)});}catch{if(signal?.aborted)throw new UserError('조회 요청을 취소했습니다.','CANCELLED');readyAt=0;throw new UserError('이 PC의 처리 도구 연결이 끊겼습니다. PC 도구를 다시 실행하세요.','PC_HELPER_REQUIRED');}
 if(download&&response.ok)return response.blob();const value=await response.json();if(!response.ok)throw new UserError(value.error||'이 PC에서 처리하지 못했습니다.',response.status===401?'PC_HELPER_REQUIRED':'PC_PROCESSING_ERROR');readyAt=Date.now();return value;
}
export function processedFile(file,processing){const json=new TextEncoder().encode(JSON.stringify(processing)),head=new Uint8Array(4);new DataView(head.buffer).setUint32(0,json.length);return new Blob([head,json,file],{type:'application/vnd.saman.pc-processed'});}
export async function waitForHelper({attempts=60,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),fetchImpl=fetch}={}){
 for(let i=0;i<attempts;i++){try{return await connectHelper({fetchImpl});}catch(error){if(i===attempts-1)throw error;}await pause(1000);}
 throw new UserError('PC 도구 실행을 확인하지 못했습니다.','PC_HELPER_REQUIRED');
}
export function mountHelperLaunchControl(parent,{wait=waitForHelper}={}){
 if(!parent)return;const group=document.createElement('div');group.className='pc-helper-launch-control';
 const launch=document.createElement('a');launch.className='button orange';launch.href=HELPER_LAUNCH;launch.target='_top';launch.textContent='PC 도구 실행';launch.dataset.pcHelperLaunch='';
 const status=document.createElement('span');status.className='help pc-helper-launch-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
 launch.addEventListener('click',event=>{
  if(launching){event.preventDefault();status.textContent='PC 도구 실행을 확인하고 있습니다. 잠시 기다려 주세요.';return;}
  // 사용자가 누른 링크를 최상위 창에서 연다. iframe으로 실행파일을 표시하지 않는다.
  launching=true;launch.setAttribute('aria-disabled','true');launch.setAttribute('aria-busy','true');launch.textContent='실행 확인 중…';status.textContent='실행 확인창에서 ‘열기’를 선택하세요. 준비에 약 20초~1분이 걸릴 수 있습니다.';
  Promise.resolve().then(()=>wait()).then(value=>{status.textContent='PC 도구 연결 완료';window.dispatchEvent(new CustomEvent('saman:pc-helper-ready',{detail:{version:value.version}}));}).catch(()=>{
   status.textContent='연결되지 않았습니다. 처음 사용하는 PC는 새 도구를 한 번 내려받아 실행하세요.';
   const panel=document.querySelector('.pc-helper-panel');if(panel)panel.open=true;window.dispatchEvent(new CustomEvent('saman:pc-helper-required'));
  }).finally(()=>{launching=false;launch.removeAttribute('aria-disabled');launch.removeAttribute('aria-busy');launch.textContent='PC 도구 실행';});
 });group.append(launch,status);parent.append(group);return group;
}
export function mountHelperPanel(parent){
 if(!parent)return;const section=document.createElement('details');section.className='panel pc-helper-panel';const summary=document.createElement('summary');summary.textContent='PC 실행 도구 · 지방재정 조회·OCR·문서 분석';const p=document.createElement('p');p.className='help';p.textContent='Windows PC에서 새 도구를 한 번 내려받아 실행하면 웹 실행 버튼과 연결됩니다. 다음부터는 ‘PC 도구 실행’을 누르세요. PC를 켤 때 자동 실행되지는 않습니다.';const button=document.createElement('button');button.type='button';button.className='button quiet';button.textContent='PC 도구 연결 확인';const a=document.createElement('a');a.href=HELPER_DOWNLOAD;a.textContent='새 PC 도구 내려받기 · 최초 1회';a.className='button quiet';const status=document.createElement('p');status.className='help';status.setAttribute('role','status');button.addEventListener('click',async()=>{button.disabled=true;status.textContent='이 PC의 실행 도구를 확인합니다…';try{const v=await connectHelper();status.textContent='이 PC의 도구 연결 완료 · '+v.version;window.dispatchEvent(new CustomEvent('saman:pc-helper-ready'));}catch(e){status.textContent=e.message;section.open=true;}finally{button.disabled=false;}});section.append(summary,p);mountHelperLaunchControl(section);section.append(button,a,status);parent.prepend(section);window.addEventListener('saman:pc-helper-required',()=>{section.open=true;status.textContent='처음 사용하는 PC는 새 도구를 한 번 내려받아 실행한 뒤 ‘PC 도구 실행’을 누르세요. 이미 연결했다면 실행 확인창에서 ‘열기’를 선택하고 연결을 다시 확인하세요.';});return section;
}
export async function openLocalView(body){const win=window.open('about:blank','_blank');try{const value=await localRequest('/api/pc/view',{body});if(win)win.location.href=value.url;else throw new Error('팝업을 허용한 뒤 다시 열어주세요.');}catch(e){win?.close();throw e;}}
