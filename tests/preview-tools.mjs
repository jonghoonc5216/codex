// Development-only synthetic data. This server and fixtures are excluded from build.mjs.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const config=JSON.parse(await readFile(resolve(root,'assets/defaults.json'),'utf8'));
Object.assign(config,{search_keywords:['공원'],exclude_keywords:[],min_budget_amount:10000000,auto_enabled:false});config.notification.business_hours_only=false;config.notification.weekdays_only=false;
const files=['index.html', 'prespec.html', 'bids.html', 'contracts.html', 'styles.css', 'workspace.css', 'login.css', 'app.mjs', 'core.mjs', 'xlsx.mjs', 'tools.mjs', 'shell.mjs', 'bids.mjs', 'bid-search.mjs', 'contracts-core.mjs', 'contracts.mjs', 'portal.mjs', 'portal-core.mjs', 'assets/saman-logo-transparent.png', 'assets/saman-logo-white.svg', 'assets/saman-symbol.svg', 'assets/portal-config.json', 'assets/defaults.json'];
const allowed=new Set(files),types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.ico':'image/x-icon','.png':'image/png','.svg':'image/svg+xml'};
function setup(tool){return `
const prefix='saman.prespec.web.v2.';
if(!sessionStorage.getItem('saman.workspace.qa-ready')){
 localStorage.setItem(prefix+'config',${JSON.stringify(JSON.stringify(config))});
 sessionStorage.setItem(prefix+'api-key','synthetic-workspace-qa-key');sessionStorage.setItem('saman.workspace.qa-ready','1');
 for(const store of [prefix+'state','saman.bid.web.v1.state'])localStorage.removeItem(store);localStorage.removeItem('saman.contract.web.v1.cache');
}
const actualFetch=window.fetch.bind(window);let calls=0;
const contractFixtures=Array.from({length:30},(_,i)=>({bizNo:'QA-C'+i,bizOrd:'00',bizNm:i%2?'2027 서울국제&lt;b&gt;정원&lt;/b&gt;박람회 행사대행 및 기본계획 수립 용역&#40;장기계속, 1차&#41;':'&#x27;&lt;b&gt;정원&lt;/b&gt;의 삶, 남해&#x27; 종합계획 수립 및 실시설계 용역',pbancInstUntyGrpNm:'서울특별시 공원여가사업소',dmstUntyGrpNm:'서울특별시 공원여가사업소',prcmBsneAreaNm:'기술용역',ctrtSrchItm01:'20261201',ctrtSrchItm14:i%2?'주식회사 한국종합기술':'&#40;주&#41;삼안',ctrtAmt:i===0?1586318000:370500000-i*1000000,bidCtrtMthdNm:'제한경쟁'}));
if(${JSON.stringify(tool)}==='contracts'&&!sessionStorage.getItem('saman.contract.qa-legacy-seeded')){
 const rows=contractFixtures.map(r=>({id:r.bizNo+'-00',number:r.bizNo,kind:r.prcmBsneAreaNm,agency:r.pbancInstUntyGrpNm,title:r.bizNm,date:'2026-12-01',amount:r.ctrtAmt,company:r.ctrtSrchItm14,method:r.bidCtrtMthdNm,region:'서울',link:'https://www.g2b.go.kr/link/FIUA027_01/?ctrtNo='+r.bizNo}));
 localStorage.setItem('saman.contract.web.v1.cache',JSON.stringify({rows,query:{keyword:'정원',exclude:'',region:'전국',kind:'용역',start:'2026-06-01',end:'2026-12-01'},filters:{amount:'50'},sort:{field:'date',direction:-1}}));
 sessionStorage.setItem('saman.contract.qa-legacy-seeded','1');
}
window.fetch=async(resource,options)=>{
 const url=new URL(String(resource),location.href);
 if(url.origin==='https://apis.data.go.kr'){
  calls++;
  const bids=url.pathname.includes('BidPublicInfo');
  const a=bids?{bidNtceNo:'QA-BID-100',bidNtceOrd:'000',bidNtceNm:'공원 입찰 설계 (시험 자료)',bidNtceDt:'2026-12-01 06:15:00',bidClseDt:'2026-12-10 18:00:00',asignBdgtAmt:70000000}:{bfSpecRgstNo:'QA-SPEC-100',prdctClsfcNoNm:'공원 사전규격 (시험 자료)',rgstDt:'2026-12-01 06:15:00',opninRgstClseDt:'2026-12-08 18:00:00',asignBdgtAmt:70000000};
  const b=bids?{...a,bidNtceNo:'QA-BID-101',bidNtceNm:'공원 새 입찰 (시험 자료)'}:{...a,bfSpecRgstNo:'QA-SPEC-101',prdctClsfcNoNm:'공원 새 사전규격 (시험 자료)'};
  if(bids)b.bidNtceDt='2026-12-01 10:15:00';
  const baseline=bids?[a,{...a,bidNtceNo:'QA-BID-102',bidNtceNm:'공원 환경영향평가 용역 (시험 자료)',bidNtceDt:'2026-12-01 07:15:00'},{...a,bidNtceNo:'QA-BID-103',bidNtceNm:'공원 환경 영향 검토 (시험 자료)',bidNtceDt:'2026-12-01 08:15:00'},{...a,bidNtceNo:'QA-BID-104',bidNtceNm:'공원 조성 설계 (시험 자료)',bidNtceDt:'2026-12-01 09:15:00'}]:[a];
  const items=calls===1?baseline:[...baseline,b];document.documentElement.dataset.qaApiCalls=String(calls);
  return new Response(JSON.stringify({response:{header:{resultCode:'00'},body:{items,totalCount:items.length}}}),{status:200});
 }
 if(url.origin==='https://www.g2b.go.kr'){
  const rows=contractFixtures;
  return new Response(JSON.stringify({ErrorCode:0,dlSetParamM:{totalSize:rows.length},dlTotalSrchL:rows}));
 }
 return actualFetch(resource,options);
};
await import('/${tool==='contracts'?'contracts':'app'}.mjs?v=4.5.2-local.1');
`;}
http.createServer(async(req,res)=>{
 try{
  const name=new URL(req.url,'http://localhost').pathname.slice(1)||'index.html';res.setHeader('Cache-Control','no-store');
  if(name.startsWith('__qa/')){const tool=name.slice(5).replace('.mjs','');if(!['prespec','bids','contracts'].includes(tool))throw new Error();res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(setup(tool));return;}
  if(!allowed.has(name)){res.writeHead(404);res.end('Not found');return;}
  let contents=await readFile(resolve(root,name));
  if(['prespec.html','bids.html','contracts.html'].includes(name)){const tool=name.replace('.html',''),module=tool==='contracts'?'contracts':'app';contents=contents.toString('utf8').replace(`src="./${module}.mjs?v=4.5.2-local.1"`,`src="/__qa/${tool}.mjs"`);}
  res.setHeader('Content-Type',types[extname(name)]);res.end(contents);
 }catch{res.writeHead(500);res.end('QA preview failed');}
}).listen(4176,'127.0.0.1',()=>console.log('Local QA: http://127.0.0.1:4176 (synthetic program data)'));
