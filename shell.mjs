import './private-inputs.mjs?v=5.1.2';
import {TOOLS,WORKSPACE_VERSION} from './tools.mjs?v=5.1.2';
import {portalSettings,currentPortalSession,loginPortal,logoutPortal,recordUsage} from './portal.mjs?v=5.1.2';
const frames=new Map(),readyFrames=new Set();let active='';let pending=null,pendingSettings=false;
let session=null;
const navigation=document.getElementById('tool-navigation'),stage=document.getElementById('tool-stage');
const allowed=new Map(TOOLS.map(tool=>[tool.id,tool]));
const icons={prespec:'M6 3h9l4 4v14H6z M14 3v5h5 M9 12h7 M9 16h7',bids:'M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16 M8 14h8',plans:'M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16 M8 15l3 3 5-5',participation:'M7 10V7a5 5 0 0 1 10 0v3 M5 10h14v11H5z M12 14v3',contracts:'M5 3h14v18H5z M8 8h8 M8 12h8 M8 16h5'};
for(const tool of TOOLS){const button=document.createElement('button');button.type='button';button.className='tool-button';button.dataset.tool=tool.id;button.setAttribute('aria-label',tool.name);const icon=document.createElementNS('http://www.w3.org/2000/svg','svg'),path=document.createElementNS('http://www.w3.org/2000/svg','path');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true');icon.classList.add('tool-icon');path.setAttribute('d',icons[tool.id]);icon.append(path);const label=document.createElement('span');label.textContent=tool.name;button.append(icon,label);button.addEventListener('click',()=>selectTool(tool.id,true));navigation.append(button);}
function selectTool(id,updateHash=false){
  if(!session)return;
  const tool=allowed.get(id)||TOOLS[0];active=tool.id;
  if(!frames.has(active)){const frame=document.createElement('iframe');frame.className='tool-frame';frame.title=tool.name;frame.src='./'+tool.file+'?v='+WORKSPACE_VERSION;frame.dataset.tool=active;frames.set(active,frame);stage.append(frame);}
  for(const [name,frame]of frames)frame.hidden=name!==active;
  for(const button of navigation.querySelectorAll('button')){const selected=button.dataset.tool===active;button.classList.toggle('active',selected);button.setAttribute('aria-pressed',String(selected));}
  document.title=''+tool.name+' · 삼안 업무 도구';
  if(updateHash&&location.hash!=='#'+active)history.replaceState(null,'','#'+active);
  logUsage(active,'open');
}
function logUsage(tool,action){recordUsage(session,tool,action).catch(()=>{document.getElementById('portal-usage-status').textContent='사용기록 저장 또는 전송에 실패했습니다. 저장 공간·연결을 확인하세요.';});}
window.addEventListener('hashchange',()=>selectTool(location.hash.slice(1)));
window.addEventListener('message',event=>{
  if(event.origin===location.origin&&['saman:tool-ready','saman:open-settings','saman:preferences-changed'].includes(event.data?.type)){
    const data=event.data,frame=frames.get(data.tool);if(!session||!frame||frame.contentWindow!==event.source)return;
    if(data.type==='saman:preferences-changed'&&data.tool==='prespec'){for(const [tool,target]of frames)if(tool!=='prespec')target.contentWindow?.postMessage({type:'saman:refresh-preferences'},location.origin);return;}
    if(data.type==='saman:tool-ready')readyFrames.add(data.tool);
    if(data.type==='saman:open-settings'&&['bids','plans'].includes(data.tool)){pendingSettings=true;selectTool('prespec',true);}
    if(pendingSettings&&readyFrames.has('prespec')){frames.get('prespec').contentWindow.postMessage({type:'saman:open-common-settings'},location.origin);pendingSettings=false;}return;
  }

  if(event.origin===location.origin&&event.data?.type==='saman:participation-changed'){
    const source=frames.get(event.data.tool);if(source?.contentWindow===event.source)frames.get('participation')?.contentWindow.postMessage({type:'saman:participation-refresh'},location.origin);return;
  }
  if(event.origin===location.origin&&event.data?.type==='saman:usage'){
    const data=event.data,frame=frames.get(data.tool);if(session&&frame?.contentWindow===event.source&&['recheck','year-search','contract-search','export'].includes(data.action))logUsage(data.tool,data.action);return;
  }
  if(event.origin!==location.origin||event.data?.type!=='saman:new-notices')return;
  const data=event.data,frame=frames.get(data.tool);
  if(!frame||frame.contentWindow!==event.source||!allowed.has(data.tool)||!Number.isSafeInteger(data.count)||data.count<1||data.count>100000)return;
  const titles=Array.isArray(data.titles)?data.titles.filter(v=>typeof v==='string').slice(0,3):[];
  pending=data.tool;
  document.getElementById('workspace-alarm-message').textContent=`${allowed.get(data.tool).name}에서 신규 공고 ${data.count.toLocaleString('ko-KR')}건을 찾았습니다.`;
  const list=document.getElementById('workspace-alarm-list');list.replaceChildren(...titles.map(title=>{const li=document.createElement('li');li.textContent=title.slice(0,1000);return li;}));
  const dialog=document.getElementById('workspace-alarm');if(!dialog.open)dialog.showModal();
});
document.getElementById('workspace-alarm-close').addEventListener('click',()=>document.getElementById('workspace-alarm').close());
document.getElementById('workspace-alarm-view').addEventListener('click',()=>{if(pending){selectTool(pending,true);frames.get(pending).contentWindow.postMessage({type:'saman:show-unread'},location.origin);}document.getElementById('workspace-alarm').close();});
async function showWorkspace(value){
  session=value;document.getElementById('portal-login').hidden=true;document.getElementById('portal-workspace').hidden=false;document.body.classList.remove('portal-login-body');document.getElementById('portal-user-name').textContent=value.name+' 님';
  const config=await portalSettings();document.getElementById('portal-usage-status').textContent=config.apiUrl?'사용기록 통합 집계 연결됨':'통합 집계 연결 전 · 이 브라우저에 기록';
  selectTool(location.hash.slice(1));
}
function showLogin(){session=null;active='';frames.clear();readyFrames.clear();pendingSettings=false;stage.replaceChildren();document.getElementById('portal-workspace').hidden=true;document.getElementById('portal-login').hidden=false;document.body.classList.add('portal-login-body');document.getElementById('portal-phone').value='';document.getElementById('portal-login-error').textContent='';document.title='국토본부 입찰 업무도구';document.getElementById('portal-name').focus();}
document.getElementById('portal-login-form').addEventListener('submit',async event=>{event.preventDefault();const button=document.getElementById('portal-login-button');button.disabled=true;document.getElementById('portal-login-error').textContent='';try{await showWorkspace(await loginPortal(document.getElementById('portal-name').value,document.getElementById('portal-phone').value,document.getElementById('portal-remember').checked));document.getElementById('portal-phone').value='';}catch(error){document.getElementById('portal-login-error').textContent=error.message;}finally{button.disabled=false;}});
document.getElementById('portal-logout').addEventListener('click',async()=>{try{await logoutPortal();}finally{document.getElementById('workspace-alarm').close();showLogin();}});
setInterval(async()=>{if(session&&!await currentPortalSession())showLogin();},60000);
try{const config=await portalSettings();if(config.apiUrl)document.getElementById('portal-collection-status').textContent='이름과 사용기록을 부서 통합 집계 서버에 보관합니다.';const existing=await currentPortalSession();if(existing){await showWorkspace(existing);if(existing.restored)logUsage('portal','login');}else showLogin();}catch(error){document.getElementById('portal-login-error').textContent=error.message;document.getElementById('portal-login-button').disabled=true;}
