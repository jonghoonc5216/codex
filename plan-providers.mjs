import {localRequest} from './local-helper.mjs?v=5.1.2';
import {serviceEndpoint} from './service-config.mjs?v=5.1.2';
import {UserError,noticeText,noticeSearchText,noticeMatcher,parseDate,parseResponse} from './core.mjs?v=5.1.2';
import {PORTAL_SESSION} from './portal-core.mjs?v=5.1.2';
export const PLAN_PROVIDERS=Object.freeze([
  {id:'g2b',label:'나라장터'},
  {id:'lh',label:'LH공사'},
  {id:'kwater',label:'수자원공사'}
]);
export const planProvider=id=>PLAN_PROVIDERS.find(provider=>provider.id===id)||PLAN_PROVIDERS[0];
export const planStateKey=id=>'saman.plans.web.v1.state'+(id==='g2b'?'':'.'+planProvider(id).id);
const pick=(row,...keys)=>keys.map(key=>row[key]).find(value=>value!==undefined&&value!==null&&value!=='')??'';
const monthText=value=>{const compact=String(value).replace(/\D/g,'');return /^\d{4}(0[1-9]|1[012])$/.test(compact)?compact.slice(0,4)+'-'+compact.slice(4):'';};
function number(value,multiplier=1){const text=String(value).replace(/[^\d.]/g,''),n=text?Math.round(Number(text)*multiplier):NaN;return Number.isSafeInteger(n)&&n>=0&&n<=1e15?n:null;}
// Public schemas do not always supply the official record ID. This stable local
// identity is never presented as an institution-issued reference number.
function identity(value){let hash=14695981039346656037n;for(const c of new TextEncoder().encode(value)){hash^=BigInt(c);hash=BigInt.asUintN(64,hash*1099511628211n);}return hash.toString(36);}
export function normalizePublicPlan(item,provider){
  if(!['lh','kwater'].includes(provider))throw new UserError('발주기관을 확인하세요.');
  const lh=provider==='lh',title=noticeText(pick(item,lh?'bsnsNm':'tndrPblancNm','title'));
  const kind=noticeText(pick(item,'cstrtnJobGbNm','cntrctDivNm','category'));
  if(lh&&kind&&!kind.includes('용역'))return null;
  const planMonth=monthText(pick(item,'planMonth',lh?'orderExpectYm':'ordgYearMonth'))||monthText(String(pick(item,'orderExpectYr'))+String(pick(item,'orderExpectMonth')).padStart(2,'0'));
  const department=noticeText(pick(item,'orderDeptChusilnm','requstDeptNm','department'));
  const official=noticeText(pick(item,lh?'odrplanNum':'ordgPlanNo','orderPlanNo',item.officialNumber===false?'_none':'number'));
  const numberValue=official||noticeText(item.number)||provider.toUpperCase()+'-'+identity([noticeSearchText(title),department,planMonth,kind].join('|'));
  const row={id:`plan:${provider}:${numberValue}`,number:numberValue,officialNumber:!!official,planProvider:provider,title,
    organization:lh?'한국토지주택공사':'한국수자원공사',announcer:'',department,
    category:kind.includes('기술')||/설계|감리|엔지니어링|건설사업관리/.test(title)?'기술용역':'일반용역',
    budget:item.budget!==undefined?number(item.budget):lh?(number(item.odrplanDesignAmt)??number(item.cstrtnSumAmt)):number(item.cntrwkam,1000000),
    date:parseDate(pick(item,'aprvlDt','date')),changedAt:parseDate(item.changedAt),deadline:'',planMonth,
    method:noticeText(pick(item,'odrplanCtrctMedNm','ctrmthdNm','method')),published:item.published===true,bidNumbers:'',
    kindCode:noticeText(pick(item,'cstrtnJobGb','kindCode'))||'20',link:noticeText(item.link)};
  row.link=providerPlanDetailUrl(row);return row;
}
export function providerPlanDetailUrl(row){
  const provider=row.planProvider;if(!['lh','kwater'].includes(provider))return null;
  const host=provider==='lh'?'ebid.lh.or.kr':'ebid.kwater.or.kr';
  try{const url=new URL(row.link);if(url.protocol==='https:'&&url.hostname===host&&!url.username&&!url.password)return url.href;}catch{}
  if(provider==='lh'){
    if(row.officialNumber!==false&&/^\d{6,20}$/.test(row.number||''))return 'https://ebid.lh.or.kr/ebid.op.op.cmd.OrderPlanDetailCmd.dev?'+new URLSearchParams({odrplanNum:row.number,cstrtnJobGb:/^\d{2}$/.test(row.kindCode||'')?row.kindCode:'20'});
    return '/api/plans/lh-open?'+new URLSearchParams({title:(row.title||'').slice(0,300),month:row.planMonth||''});
  }
  // No guessed detail identifiers: the public service schema lacks ordgPlanNo.
  return 'https://ebid.kwater.or.kr/';
}
export function parsePublicPlanResponse(raw,status=200,provider='lh'){
  let text=raw;
  if(!raw.trim().startsWith('{')){
    if(/<!DOCTYPE|<!ENTITY/i.test(raw)||typeof DOMParser==='undefined')throw new UserError('기관의 XML 응답을 처리하지 못했습니다. 브라우저에서 다시 조회하세요.','API_FORMAT');
    const doc=new DOMParser().parseFromString(raw,'application/xml');
    if(doc.querySelector('parsererror'))throw new UserError('기관 응답 형식이 올바르지 않습니다.','API_FORMAT');
    const read=name=>doc.getElementsByTagName(name)[0]?.textContent?.trim()||'';
    text=JSON.stringify({response:{header:{resultCode:read('resultCode')||read('returnReasonCode'),resultMsg:read('resultMsg')},body:{totalCount:read('totalCount'),items:[...doc.getElementsByTagName('item')].map(node=>Object.fromEntries([...node.children].map(child=>[child.tagName,child.textContent||''])))}}});
  }else{
    try{const data=JSON.parse(text),body=data.response?.body;if(body?.item&&!body.items)body.items={item:body.item};text=JSON.stringify(data);}catch{}
  }
  try{return parseResponse(text,status);}catch(error){
    if(['API_20','API_30'].includes(error.code))throw new UserError(`${planProvider(provider).label} 발주계획 API의 활용승인과 현재 선택 기관의 인증키를 확인하세요.`,error.code);
    throw error;
  }
}
export async function fetchPublicPlanRecords(config,key,forecast,{fetchImpl=fetch,signal,progress=()=>{},pauseMs=150}={}){
  const provider=config.plan_provider;if(!['lh','kwater'].includes(provider))throw new UserError('발주기관을 확인하세요.');
  if(!key.trim())throw new UserError('설정에서 선택 기관의 API 인증키를 입력하세요.','KEY_MISSING');
  const accept=noticeMatcher(config),all=new Map(),months=[];
  for(let month=forecast.start;month<=forecast.end;){months.push(month);const [y,m]=month.split('-').map(Number);month=new Date(Date.UTC(y,m,1)).toISOString().slice(0,7);}
  const chunks=provider==='lh'?[forecast.start]:months;let requests=0,index=0;
  for(const month of chunks){index++;let received=0;
    for(let page=1;;page++){
      if(signal?.aborted)throw new UserError('발주계획 조회를 취소했습니다.','CANCELLED');
      if(++requests>400)throw new UserError('기관 조회량이 많아 완료하지 못했습니다. 잠시 후 다시 시도하세요.','QUERY_LIMIT');
      if(requests>1&&pauseMs)await new Promise(resolve=>setTimeout(resolve,pauseMs));
      progress({requests,page,index,ranges:chunks.length,full:true});let response,data;
      try{if(fetchImpl===globalThis.fetch){data=await localRequest('/api/plans/query',{body:{provider,key:key.trim(),start:forecast.start,end:forecast.end,month,page},signal});response={ok:true};}else{response=await fetchImpl('/api/plans/query',{method:'POST',headers:{'Content-Type':'application/json','X-Saman-Local':'1','X-Saman-Session':globalThis.sessionStorage?.getItem(PORTAL_SESSION)||''},credentials:'same-origin',referrerPolicy:'no-referrer',cache:'no-store',body:JSON.stringify({provider,key:key.trim(),start:forecast.start,end:forecast.end,month,page}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(40000)]):AbortSignal.timeout(40000)});data=await response.json();}}
      catch(error){if(error instanceof UserError)throw error;throw new UserError(signal?.aborted?'발주계획 조회를 취소했습니다.':'기관 조회 서버에 연결하지 못했습니다. 업무 서버 실행 상태를 확인하세요.',signal?.aborted?'CANCELLED':'API_CONNECTION');}
      if(!response.ok)throw new UserError(data.error||'기관 조회 서버를 확인하세요.','API_RELAY');
      const parsed=parsePublicPlanResponse(data.raw,data.status,provider);
      for(const item of parsed.items){const row=normalizePublicPlan(item,provider);if(row&&row.title&&row.planMonth>=forecast.start&&row.planMonth<=forecast.end&&accept(row))all.set(row.id,row);}
      received+=parsed.items.length;if(!parsed.items.length||received>=parsed.total)break;
    }
  }
  if(signal?.aborted)throw new UserError('발주계획 조회를 취소했습니다.','CANCELLED');
  const rows=[...all.values()];Object.defineProperty(rows,'coverage',{value:{full:true,allPostings:true,start:'',end:'9999-12-31',forecast}});return rows;
}
