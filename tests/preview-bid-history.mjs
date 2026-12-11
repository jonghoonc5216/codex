// Local-only regression fixture. No real API key or external API calls are used.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {normalizeBid} from '../bids.mjs';
import {initialState,kstDay,offsetDay} from '../core.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),today=kstDay(),now=new Date().toISOString();
const config=JSON.parse(await readFile(resolve(root,'assets/defaults.json'),'utf8'));
Object.assign(config,{search_keywords:['공원'],exclude_keywords:['환경영향'],min_budget_amount:50000000,auto_enabled:false});
const raw=Array.from({length:61},(_,i)=>({bidNtceNo:'QA-'+String(i).padStart(3,'0'),bidNtceOrd:'000',bidNtceNm:`공원 ${i>=54?'환경 영향평가':'조성 설계'} ${i} (시험 자료)`,bidNtceDt:today+' 09:'+String(i%60).padStart(2,'0')+':00',bidClseDt:offsetDay(today,-1)+' 18:00:00',asignBdgtAmt:70000000}));
const state={...initialState(),initial_sync_pending:false,last_success_at:now,last_query_count:54};
for(const item of raw){const r=normalizeBid(item);state.records[r.id]=r;state.events.push({key:r.id,detected_at:now,read:true});state.known_keys.push(r.id);}
const files=['index.html', 'prespec.html', 'bids.html', 'contracts.html', 'styles.css', 'workspace.css', 'login.css', 'app.mjs', 'core.mjs', 'xlsx.mjs', 'tools.mjs', 'shell.mjs', 'bids.mjs', 'bid-search.mjs', 'contracts-core.mjs', 'contracts.mjs', 'portal.mjs', 'portal-core.mjs', 'assets/saman-logo-transparent.png', 'assets/saman-logo-white.svg', 'assets/saman-symbol.svg', 'assets/portal-config.json', 'assets/defaults.json'];
const allowed=new Set(files),types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.ico':'image/x-icon','.png':'image/png','.svg':'image/svg+xml'};
const setup=`
if(!sessionStorage.getItem('bid-history.qa.ready')){
 localStorage.setItem('saman.prespec.web.v2.config',${JSON.stringify(JSON.stringify(config))});
 localStorage.setItem('saman.bid.web.v1.state',${JSON.stringify(JSON.stringify(state))});
 sessionStorage.setItem('saman.prespec.web.v2.api-key','synthetic-annual-qa');sessionStorage.setItem('bid-history.qa.ready','1');
}
const actualFetch=window.fetch.bind(window);let mainCalls=0,yearCalls=0;
window.fetch=async(resource,options)=>{
 const url=new URL(String(resource),location.href);
 if(url.origin!=='https://apis.data.go.kr')return actualFetch(resource,options);
 if(options?.signal?.aborted)throw new DOMException('Aborted','AbortError');
 let items;
 if(url.pathname.includes('PPSSrch')){
  document.documentElement.dataset.qaYearCalls=String(++yearCalls);
  const year=url.searchParams.get('inqryBgnDt').slice(0,4),day=v=>v.slice(0,4)+'-'+v.slice(4,6)+'-'+v.slice(6,8),start=day(url.searchParams.get('inqryBgnDt')),end=day(url.searchParams.get('inqryEndDt'));
  const row=(no,title,date)=>({bidNtceNo:no,bidNtceOrd:'000',bidNtceNm:title,bidNtceDt:date+' 09:00:00',bidClseDt:date+' 18:00:00',asignBdgtAmt:70000000});
  items=[row('YEAR-1','교량 기본계획 (시험 자료)',year+'-01-02'),row('YEAR-2','교량 설계 (시험 자료)',year+'-12-01'),row('YEAR-3','교량 환경 영향평가 (시험 자료)',year+'-06-10'),row('AND-1','남해 지방정원 조성 용역 (시험 자료)',year+'-01-02'),row('AND-2','남해 공원 설계 (시험 자료)',year+'-01-02'),row('AND-3','다른 지역 지방정원 조성 (시험 자료)',year+'-01-02'),row('AND-4','지방정원 조성 남해 설계 (시험 자료)',year+'-12-01')].filter(r=>r.bidNtceDt.slice(0,10)>=start&&r.bidNtceDt.slice(0,10)<=end&&r.bidNtceNm.includes(url.searchParams.get('bidNtceNm')));
 }else{document.documentElement.dataset.qaMainCalls=String(++mainCalls);items=${JSON.stringify(raw)};}
 return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items,totalCount:items.length}}}));
};
await import('/app.mjs?v=4.5.2-local.1');`;
http.createServer(async(req,res)=>{
  try{
    const name=new URL(req.url,'http://localhost').pathname.slice(1)||'index.html';res.setHeader('Cache-Control','no-store');
    if(name==='__qa.mjs'){res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(setup);return;}
    if(!allowed.has(name)){res.writeHead(404);res.end('Not found');return;}
    let data=await readFile(resolve(root,name));if(name==='bids.html')data=data.toString('utf8').replace('src="./app.mjs?v=4.5.2-local.1"','src="/__qa.mjs"');
    res.setHeader('Content-Type',types[extname(name)]);res.end(data);
  }catch{res.writeHead(500);res.end('QA preview failed');}
}).listen(4177,'127.0.0.1',()=>console.log('Bid QA: http://127.0.0.1:4177/#bids (61 saved / 54 eligible synthetic notices)'));
