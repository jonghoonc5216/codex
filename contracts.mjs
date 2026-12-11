import {mountHelperPanel,openLocalView} from './local-helper.mjs?v=5.1.0';
import {hasWorkspaceBackend,serviceEndpoint} from './service-config.mjs?v=5.1.0';
import {kstDay,DEFAULT_BRAND,UserError} from './core.mjs?v=5.1.0';
import {REGIONS,KINDS,fetchContracts,filterContracts,companySummary,subtractMonths,restoreContractRows,contractText} from './contracts-core.mjs?v=5.1.0';
import {makeXlsx} from './xlsx.mjs?v=5.1.0';
import {requirePortalSession,trackToolUsage} from './portal.mjs?v=5.1.0';
import {fetchLofinContracts} from './lofin-core.mjs?v=5.1.0';
await requirePortalSession('contracts');
trackToolUsage('contracts');
const $=id=>document.getElementById(id),PREFIX='saman.prespec.web.v2.',STORE='saman.contract.web.v1.cache';
const money=new Intl.NumberFormat('ko-KR'),node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
let rows=[],shown=[],ranked=[],selection='',filters={},sort={field:'date',direction:-1},controller=null,toastTimer;
for(const value of REGIONS)$('contract-region').append(new Option(value,value));
for(const value of Object.keys(KINDS))$('contract-kind').append(new Option(value,value));$('contract-kind').value='용역';
for(let years=1;years<=10;years++)$('contract-preset').append(new Option(`${years}년전`,String(years)));
$('contract-end').value=kstDay();$('contract-start').value=subtractMonths(kstDay(),6);
function status(message,error=false){$('contract-status').textContent=message;$('contract-status').classList.toggle('error',error);}
function toast(message){clearTimeout(toastTimer);$('contract-toast').textContent=message;$('contract-toast').hidden=false;toastTimer=setTimeout(()=>$('contract-toast').hidden=true,5000);}
function query(){return {source:$('contract-source').value,keyword:$('contract-keyword').value,exclude:$('contract-exclude').value,region:$('contract-region').value,kind:$('contract-kind').value,start:$('contract-start').value,end:$('contract-end').value};}
function saveCache(){try{localStorage.setItem(STORE,JSON.stringify({rows,query:query(),filters,sort}));}catch{toast('브라우저 저장 공간이 부족합니다. 현재 결과는 화면에서 계속 확인할 수 있습니다.');}}
try{const cached=JSON.parse(localStorage.getItem(STORE)||'null');if(cached&&Array.isArray(cached.rows)){rows=restoreContractRows(cached.rows);const q=cached.query||{};for(const [id,key]of [['contract-source','source'],['contract-keyword','keyword'],['contract-exclude','exclude'],['contract-region','region'],['contract-kind','kind'],['contract-start','start'],['contract-end','end']])if(typeof q[key]==='string')$(id).value=q[key];filters=Object.fromEntries(Object.entries(cached.filters||{}).map(([key,value])=>[key,contractText(value)]));sort=cached.sort||sort;$('contract-preset').value='manual';}}catch{status('이전 검색 자료를 읽지 못했습니다. 새로 검색해 주세요.',true);}
for(const input of document.querySelectorAll('[data-contract-filter]'))input.value=filters[input.dataset.contractFilter]||'';
function openContract(row){if(row.source==='lofin'){void openLocalView({kind:'lofin',query:Object.fromEntries(new URL(row.link,'http://localhost').searchParams)}).catch(e=>{toast(e.message);window.dispatchEvent(new CustomEvent('saman:pc-helper-required'));});return;}try{const lofin=row.source==='lofin'&&row.link.startsWith('/api/lofin/detail?'),url=new URL(lofin?serviceEndpoint(row.link):row.link,location.href),localDetail=lofin;if(!localDetail&&(url.protocol!=='https:'||url.hostname!=='www.g2b.go.kr'))throw new Error();window.open(url.href,'_blank','noopener,noreferrer');}catch{toast('계약 상세 주소를 확인할 수 없습니다.');}}
function selectContract(id){
  selection=shown.some(r=>r.id===id)?id:'';
  for(const row of $('contract-rows').children)row.classList.toggle('selected',row.dataset.contractId===selection);
  $('contract-selection').textContent=selection?'선택 계약: '+shown.find(r=>r.id===selection).title:'선택한 계약 없음';
  $('contract-open-button').disabled=!selection;
}
function render(){
  try{shown=filterContracts(rows,filters,$('contract-exclude').value);}catch(error){status(error.message,true);return;}
  const direction=sort.direction===1?1:-1,field=['region','agency','title','date','amount','company','method'].includes(sort.field)?sort.field:'date';
  shown.sort((a,b)=>direction*(field==='amount'?(a.amount??0)-(b.amount??0):String(a[field]||'').localeCompare(String(b[field]||''),'ko')));
  const fragment=document.createDocumentFragment();
  shown.forEach((r,index)=>{const tr=node('tr',r.id===selection?'selected':'');tr.tabIndex=0;tr.dataset.contractId=r.id;for(const [field,cls]of [['seq',''],['region',''],['kind',''],['agency',''],['title',''],['date',''],['amount','numeric'],['company',''],['method','']]){const value=field==='seq'?String(index+1):field==='amount'?(r.amount===null?'미제공':money.format(r.amount)+' 원'):r[field]||'—';tr.append(node('td',cls,value));}tr.addEventListener('click',()=>selectContract(r.id));tr.addEventListener('dblclick',()=>openContract(r));tr.addEventListener('keydown',event=>{if(event.key==='Enter')openContract(r);});fragment.append(tr);});
  $('contract-rows').replaceChildren(fragment);$('contract-count').textContent=shown.length===rows.length?`${money.format(rows.length)}건`:`${money.format(shown.length)} / ${money.format(rows.length)}건`;
  $('contract-empty').hidden=!!shown.length;$('contract-empty').textContent=rows.length?'현재 필터에 맞는 계약이 없습니다.':'검색한 계약 목록이 여기에 표시됩니다.';
  if(!shown.some(r=>r.id===selection))selection='';
  $('contract-selection').textContent=selection?'선택 계약: '+shown.find(r=>r.id===selection).title:'선택한 계약 없음';
  $('contract-open-button').disabled=!selection;$('contract-export-button').disabled=!shown.length;
  ranked=companySummary(shown);const companies=document.createDocumentFragment();
  for(const r of ranked){const tr=node('tr');tr.tabIndex=0;tr.append(node('td','',r.rank),node('td','',r.company),node('td','numeric',money.format(r.total)),node('td','numeric',r.count));const choose=()=>{filters.company=r.company;document.querySelector('[data-contract-filter="company"]').value=r.company;render();saveCache();};tr.addEventListener('click',choose);tr.addEventListener('keydown',event=>{if(event.key==='Enter')choose();});companies.append(tr);}
  $('company-rows').replaceChildren(companies);$('company-export-button').disabled=!ranked.length;
}
function busy(value){$('contract-search-button').disabled=value;$('contract-source').disabled=value;$('contract-cancel-button').hidden=!value;}
$('contract-search-form').addEventListener('submit',async event=>{event.preventDefault();if(controller)return;controller=new AbortController();busy(true);const lofin=$('contract-source').value==='lofin',name=lofin?'지방재정365':'나라장터';status(`${name} 계약현황을 조회하고 있습니다.${lofin?' 기간을 나누어 전체 페이지를 확인합니다.':''}`);try{const result=await (lofin?fetchLofinContracts:fetchContracts)(query(),{signal:controller.signal,progress:({page,pages})=>status(lofin?`지방재정365 조회 중 · ${pages}개 기간의 목록과 다음 페이지를 확인하고 있습니다.`:`나라장터 계약현황 조회 중 · ${page} / ${pages}페이지`)});rows=result.rows;selection='';render();saveCache();status(`${name} 검색 완료 · 조건에 맞는 계약 ${money.format(rows.length)}건${result.truncated?` · 전체 검색 결과 ${money.format(result.total)}건 중 ${money.format(result.fetched)}건을 확인했습니다. 기간·키워드를 좁히면 더 정확하게 조회할 수 있습니다.`:''}`);}catch(error){status(error instanceof UserError?error.message:'계약검색에 실패했습니다. 잠시 후 다시 검색하세요.',true);}finally{controller=null;busy(false);}});
$('contract-cancel-button').addEventListener('click',()=>controller?.abort());
$('contract-open-button').addEventListener('click',()=>{const row=shown.find(r=>r.id===selection);if(row)openContract(row);});
$('contract-preset').addEventListener('change',()=>{const value=$('contract-preset').value;if(value==='manual')return;$('contract-start').value=subtractMonths($('contract-end').value||kstDay(),value==='6m'?6:Number(value)*12);});
$('contract-start').addEventListener('input',()=>$('contract-preset').value='manual');
for(const input of document.querySelectorAll('[data-contract-filter]'))input.addEventListener('input',()=>{filters[input.dataset.contractFilter]=input.value;render();saveCache();});
$('contract-exclude').addEventListener('input',()=>{render();saveCache();});
$('contract-reset-filters').addEventListener('click',()=>{filters={};for(const input of document.querySelectorAll('[data-contract-filter]'))input.value='';$('contract-exclude').value='';render();saveCache();});
for(const button of document.querySelectorAll('[data-sort]'))button.addEventListener('click',()=>{sort={field:button.dataset.sort,direction:sort.field===button.dataset.sort?-sort.direction:1};render();saveCache();});
function download(rows,name){const url=URL.createObjectURL(new Blob([makeXlsx(rows)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})),link=node('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}
$('contract-export-button').addEventListener('click',()=>download([['순번','지역','구분','발주기관/지자체','계약명/내용','계약일자','계약금액(원)','업체명','계약방법','상세주소'],...shown.map((r,i)=>[i+1,r.region,r.kind,r.agency,r.title,r.date,r.amount??'',r.company,r.method,r.link])],`계약검색_목록_${kstDay()}.xlsx`));
$('company-export-button').addEventListener('click',()=>download([['순위','업체명','합계금액(원)','계약 건수'],...ranked.map(r=>[r.rank,r.company,r.total,r.count])],`계약검색_상위20개사_${kstDay()}.xlsx`));
function showSource(){const lofin=$('contract-source').value==='lofin',needsServer=false;$('contract-lofin-service-note').hidden=!needsServer;$('contract-search-form').hidden=needsServer;$('contract-data-view').hidden=needsServer;$('contract-list-title').textContent=(lofin?'지방재정365':'나라장터')+' 계약 목록';$('contract-source-help').textContent=lofin?(needsServer?'서버 연결 전에는 지방재정365 공식 홈페이지를 이용하세요.':'이 PC의 실행 도구로 계약현황을 조회합니다. 도구가 꺼져 있으면 연결 확인을 눌러주세요.'):'나라장터 계약검색은 API 키 없이 사용할 수 있습니다.';}
$('contract-source').addEventListener('change',()=>{rows=[];filters={};selection='';for(const input of document.querySelectorAll('[data-contract-filter]'))input.value='';showSource();render();saveCache();status('검색 조건을 입력하고 계약현황 검색을 누르세요.');});
$('contract-info-button').addEventListener('click',()=>$('contract-info').showModal());$('contract-info-close').addEventListener('click',()=>$('contract-info').close());
async function brand(){let label=DEFAULT_BRAND;try{const value=JSON.parse(localStorage.getItem(PREFIX+'brand')||'null');if(value&&typeof value.label==='string'&&value.label.length<=80){const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(PREFIX+'brand:'+value.label));if([...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,'0')).join('')===value.checksum)label=value.label;}}catch{}$('contract-brand').textContent=label;}
window.addEventListener('storage',event=>{if(event.key===PREFIX+'brand')brand();});
mountHelperPanel(document.querySelector('main'));await brand();showSource();render();
