import {spawn} from 'node:child_process';
import {writeFile,mkdir,open,appendFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {publishSharedEndpoint} from './github-publish.mjs';
import {superviseChild,quickTunnelUrl} from './shared-child-supervisor.mjs';
const app=fileURLToPath(new URL('../',import.meta.url)),owner=resolve(process.env.SAMAN_OWNER_HOME||resolve(app,'..')),runtime=resolve(owner,'runtime');
await mkdir(runtime,{recursive:true});
try{const h=await fetch('http://127.0.0.1:4191/health',{signal:AbortSignal.timeout(1000)}).then(r=>r.json());if(h.app==='saman-shared-store'){console.log('공동 저장 서버가 이미 실행 중입니다.');process.exit(0);}}catch{}
let stopping=false,stateQueue=Promise.resolve(),publishTimer=null,publishing=false,pendingUrl='',publishedUrl='';
const state={owner:process.pid,startedAt:new Date().toISOString(),mode:'manual-supervised'};
function event(type,details={}){void appendFile(resolve(runtime,'events.log'),JSON.stringify({at:new Date().toISOString(),type,...details})+'\n').catch(()=>{});}
function saveState(){const snapshot=JSON.stringify({...state,heartbeatAt:new Date().toISOString()});stateQueue=stateQueue.then(()=>writeFile(resolve(runtime,'processes.json'),snapshot)).catch(e=>event('state-error',{message:e.message}));return stateQueue;}
const storeLog=await open(resolve(runtime,'shared.log'),'a'),tunnelLog=await open(resolve(runtime,'tunnel.log'),'a');
const store=superviseChild({start:()=>spawn(process.execPath,[resolve(app,'scripts/shared-store.mjs')],{cwd:app,windowsHide:true,stdio:['ignore',storeLog.fd,storeLog.fd],env:{...process.env,SAMAN_SHARED_DATA:resolve(owner,'data')}}),onChange:child=>{state.server=child?.pid||null;void saveState();},onExit:info=>event('store-exit',{code:info.code,signal:info.signal,message:info.error?.message}),delay:1000});
async function publish(){
 if(stopping||publishing||!pendingUrl||pendingUrl===publishedUrl)return;
 publishing=true;const url=pendingUrl;
 try{const health=await fetch(url+'/health',{signal:AbortSignal.timeout(8000)}).then(r=>r.json());if(health.app!=='saman-shared-store'||health.protocol!==1)throw new Error('공동 저장 서버의 외부 연결 준비를 기다립니다.');if(!process.argv.includes('--no-publish'))await publishSharedEndpoint(url);publishedUrl=url;state.publishedUrl=url;await saveState();event('endpoint-published',{url});console.log('공동 저장소 연결 준비 완료: '+url);}
 catch(e){event('publish-error',{message:e.message});await writeFile(resolve(runtime,'publish-error.txt'),'웹 연결 주소 갱신에 실패하여 15초 후 다시 시도합니다. GitHub 인증 상태를 확인하세요.');}
 finally{publishing=false;if(!stopping&&pendingUrl!==publishedUrl)publishTimer=setTimeout(()=>void publish(),pendingUrl===url?15000:0);}
}
let tunnel;
tunnel=superviseChild({start:()=>{
 const child=spawn(resolve(owner,'bin/cloudflared.exe'),['tunnel','--url','http://127.0.0.1:4191','--http-host-header','127.0.0.1:4191','--protocol','http2','--no-autoupdate'],{cwd:owner,windowsHide:true,stdio:['ignore','pipe','pipe']});
 let text='';const output=chunk=>{void tunnelLog.write(chunk).catch(()=>{});if(tunnel.child!==child||stopping)return;text=(text+chunk.toString('utf8')).slice(-8000);const address=quickTunnelUrl(text);if(address&&address!==pendingUrl){pendingUrl=address;state.endpointUrl=pendingUrl;void writeFile(resolve(runtime,'endpoint.json'),JSON.stringify({url:pendingUrl,at:new Date().toISOString()})).then(()=>{void saveState();void publish();}).catch(e=>event('endpoint-write-error',{message:e.message}));}};
 child.stdout.on('data',output);child.stderr.on('data',output);return child;
},onChange:child=>{state.tunnel=child?.pid||null;void saveState();},onExit:info=>event('tunnel-exit',{code:info.code,signal:info.signal,message:info.error?.message}),delay:5000});
async function stop(signal){if(stopping)return;stopping=true;clearTimeout(publishTimer);event('owner-stop',{signal});tunnel.stop();store.stop();await saveState();await storeLog.close().catch(()=>{});await tunnelLog.close().catch(()=>{});process.exit(0);}
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>void stop(signal));
process.on('uncaughtException',e=>{event('owner-fatal',{message:e.message});console.error(e.message);tunnel.stop();store.stop();process.exit(1);});
event('owner-start');await saveState();store.start();
// 저장 서버의 정체가 확인되기 전에는 외부 연결을 만들지 않는다.
while(!stopping){try{const h=await fetch('http://127.0.0.1:4191/health',{signal:AbortSignal.timeout(1000)}).then(r=>r.json());if(h.app==='saman-shared-store'&&h.protocol===1)break;}catch{}await new Promise(r=>setTimeout(r,500));}
if(!stopping)tunnel.start();setInterval(()=>void saveState(),15000).unref();
