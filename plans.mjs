import {UserError,noticeText,noticeMatcher,filterNoticeRecords,parseDate,parseResponse,kstDay,offsetDay} from './core.mjs?v=5.0.0';
import {normalizePublicPlan,providerPlanDetailUrl,fetchPublicPlanRecords} from './plan-providers.mjs?v=5.0.0';
export const PLAN_API_URL='https://apis.data.go.kr/1230000/ao/OrderPlanSttusService/getOrderPlanSttusListServc';
export const PLAN_GUIDE='https://www.data.go.kr/data/15129462/openapi.do';
const pick=(row,...keys)=>keys.map(key=>row[key]).find(value=>value!==undefined&&value!==null&&value!=='')??'';
const validMonth=value=>/^\d{4}-(0[1-9]|1[0-2])$/.test(value||'');
export function offsetMonth(month,offset){
  const [year,m]=month.split('-').map(Number);return new Date(Date.UTC(year,m-1+offset,1)).toISOString().slice(0,7);
}
export function futurePlanRange(config,now=new Date()){
  const months=Number(config.plan_months??3),current=kstDay(now).slice(0,7),start=config.plan_start_month||current;
  if(!validMonth(start)||start<offsetMonth(current,-12)||start>offsetMonth(current,36))throw new UserError('발주예정 시작 월은 최근 1년부터 앞으로 3년 사이로 선택하세요.');
  if(![1,3,6,12].includes(months))throw new UserError('발주예정 기간은 1·3·6·12개월 중 선택하세요.');
  return {start,end:offsetMonth(start,months-1),months};
}
export const planQuerySignature=(config,now=new Date())=>JSON.stringify([config.plan_provider||'g2b',futurePlanRange(config,now),config.search_keywords,config.exclude_keywords,config.min_budget_amount,config.business_categories]);
export function planDetailUrl(record){
  const publicUrl=providerPlanDetailUrl(record);if(publicUrl)return publicUrl;
  try{const url=new URL(record.link);if(url.protocol==='https:'&&['www.g2b.go.kr','g2b.go.kr'].includes(url.hostname)&&!url.username&&!url.password)return url.href;}catch{}
  return 'https://www.g2b.go.kr/link/PRPA015_01/single/?'+new URLSearchParams({oderPlanNo:record.number||''});
}
export function normalizePlan(item){
  if(['lh','kwater'].includes(item.planProvider))return normalizePublicPlan(item,item.planProvider);
  const number=noticeText(pick(item,'orderPlanUntyNo','number')),title=noticeText(pick(item,'bizNm','title'));
  const year=String(pick(item,'orderYear','year','planMonth')).replace(/\D/g,'').slice(0,4);
  const rawMonth=String(pick(item,'orderMnth','planMonth')).replace(/\D/g,''),month=rawMonth.length>=6?rawMonth.slice(4,6):rawMonth.padStart(2,'0');
  const amount=String(pick(item,'sumOrderAmt','orderContrctAmt','budget')).replace(/[^\d.]/g,'');
  const row={id:'plan:'+number,number,title,organization:noticeText(pick(item,'orderInsttNm','organization')),announcer:noticeText(pick(item,'totlmngInsttNm','announcer')),
    category:noticeText(pick(item,'bsnsDivNm','category'))||'일반용역',budget:amount&&Number.isFinite(Number(amount))?Math.floor(Number(amount)):null,
    date:parseDate(pick(item,'nticeDt','date')),changedAt:parseDate(pick(item,'chgDt','changedAt')),deadline:'',planMonth:/^\d{4}$/.test(year)&&Number(month)>=1&&Number(month)<=12?`${year}-${month}`:'',
    method:noticeText(pick(item,'cntrctMthdNm','method')),department:noticeText(pick(item,'deptNm','department')),
    published:String(pick(item,'ntceNticeYn')).toUpperCase()==='Y'||item.published===true,bidNumbers:noticeText(pick(item,'bidNtceNoList','bidNumbers')),link:noticeText(pick(item,'orderPlanDtlUrl','link'))};
  row.link=planDetailUrl(row);return row;
}
// The API requires posting dates as well as forecast months. This discovery
// window is independent of the user-facing future horizon.
export function planPostedRange(config,now=new Date()){
  const end=kstDay(now),month=offsetMonth(end.slice(0,7),-24),day=Math.min(Number(end.slice(8)),new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).getUTCDate());
  return {start:offsetDay(`${month}-${String(day).padStart(2,'0')}`,1),end};
}
export function planFetchWindow(config,state,now=new Date(),forceFull=false){
  const range=planPostedRange(config,now),fullAt=Date.parse(state.plan_full_refresh_at),last=Date.parse(state.last_success_at);
  const full=forceFull||state.plan_query!==planQuerySignature(config,now)||!Number.isFinite(fullAt)||+now-fullAt>=7*86400000||fullAt>+now||!Number.isFinite(last)||last>+now;
  return {...range,full,start:full?range.start:[range.start,offsetDay(kstDay(new Date(last)),-3)].sort().at(-1),forecast:futurePlanRange(config,now)};
}
export function visiblePlanRecords(records,config,{months=config.plan_months??3,startMonth=config.plan_start_month,hidePublished=false,now=new Date()}={}){
  const range=futurePlanRange({plan_months:months,plan_start_month:startMonth},now);
  return filterNoticeRecords(records,config).filter(row=>row.planMonth>=range.start&&row.planMonth<=range.end&&(!hidePublished||!row.published))
    .sort((a,b)=>b.planMonth.localeCompare(a.planMonth)||(Date.parse(b.changedAt||b.date)||0)-(Date.parse(a.changedAt||a.date)||0)||String(b.number).localeCompare(String(a.number),'en',{numeric:true}));
}
export function prunePlans(state,now=new Date(),{startMonth}={}){
  const next=structuredClone(state),current=kstDay(now).slice(0,7),month=validMonth(startMonth)&&startMonth<current?startMonth:current;
  // Old versions conflated deleted and expired IDs. Restore those only when
  // explicitly requested, so an upgrade never undoes intentional deletion.
  if(next.plan_retention_revision!==1){next.plan_deleted_keys=[...new Set([...(next.plan_deleted_keys||[]),...next.known_keys.filter(id=>!next.records[id])])];next.plan_retention_revision=1;}
  next.events=next.events.filter(e=>next.records[e.key]&&(!validMonth(next.records[e.key].planMonth)||next.records[e.key].planMonth>=month));
  const active=new Set(next.events.map(e=>e.key));next.records=Object.fromEntries(Object.entries(next.records).filter(([id])=>active.has(id)));
  for(const row of Object.values(next.records))delete row.prespecMatch;
  return next;
}
export function removePlanSelected(state,ids,now=new Date()){
  const next=structuredClone(state),selected=new Set(ids);next.plan_deleted_keys ||= [];next.plan_deleted_keys=[...new Set([...next.plan_deleted_keys,...selected])];
  next.events=next.events.filter(e=>!selected.has(e.key));for(const id of selected)delete next.records[id];return next;
}
export function mergePlans(state,incoming,now=new Date(),{includeExisting=false,coverage}={}){
  const next=prunePlans(state,now,{startMonth:coverage?.forecast?.start}),known=new Set(next.known_keys),deleted=new Set(next.plan_deleted_keys),active=new Set(next.events.map(e=>e.key));
  const baseline=!!next.initial_sync_pending,newKeys=[];let added=0,loaded=0;
  if(coverage?.full){
    const returned=new Set(incoming.map(r=>r.id));
    next.events=next.events.filter(e=>{const row=next.records[e.key],posted=Number.isFinite(Date.parse(row.date))?kstDay(new Date(row.date)):'';if(row.planMonth>=coverage.forecast.start&&row.planMonth<=coverage.forecast.end&&(coverage.allPostings||posted>=coverage.start&&posted<=coverage.end)&&!returned.has(e.key)){delete next.records[e.key];active.delete(e.key);return false;}return true;});
  }
  for(const row of incoming){
    const cutoff=coverage?.forecast?.start&&coverage.forecast.start<kstDay(now).slice(0,7)?coverage.forecast.start:kstDay(now).slice(0,7);
    if(!validMonth(row.planMonth)||row.planMonth<cutoff)continue;
    if(includeExisting)deleted.delete(row.id);
    if(deleted.has(row.id))continue;
    if(!active.has(row.id)){
      const silent=baseline||includeExisting||known.has(row.id)||(coverage?.full&&(!state.last_success_at||Date.parse(row.date)<=Date.parse(state.last_success_at)));
      next.events.push({key:row.id,detected_at:now.toISOString(),read:silent});active.add(row.id);loaded++;
      if(!silent){added++;newKeys.push(row.id);}
    }
    known.add(row.id);const {prespecMatch,...current}=row;next.records[row.id]=current;
  }
  Object.assign(next,{known_keys:[...known],plan_deleted_keys:[...deleted],initial_sync_pending:false,last_success_at:now.toISOString(),last_query_count:incoming.length,failures:0,last_error:''});
  if(coverage?.full)next.plan_full_refresh_at=now.toISOString();
  return {state:next,added,baseline,loaded,newKeys};
}
export async function fetchPlanRecords(config,key,state,{fetchImpl=fetch,now=new Date(),progress=()=>{},signal,pauseMs=150,forceFull=false}={}){
  if(['lh','kwater'].includes(config.plan_provider))return fetchPublicPlanRecords(config,key,futurePlanRange(config,now),{fetchImpl,progress,signal,pauseMs});
  if(!key.trim())throw new UserError('설정에서 공공데이터포털 API 인증키를 입력하세요.','KEY_MISSING');
  let decoded;try{decoded=decodeURIComponent(key.trim());}catch{throw new UserError('인증키 형식을 확인하세요.','KEY_FORMAT');}
  const range=planFetchWindow(config,state,now,forceFull),accept=noticeMatcher(config),all=new Map();
  // For inqryDiv=1 the detailed service guide requires BOTH posting dates and
  // forecast months. Removing a screen filter must never remove API parameters.
  // Do not probe without dates: some gateways return API_HTTP rather than a
  // parameter-specific error, and a missing body is not a successful empty list.
  let requests=0,index=0;const ranges=Math.ceil((Date.parse(range.end)-Date.parse(range.start)+86400000)/(28*86400000));
  for(let day=range.start;day<=range.end;day=offsetDay(day,28)){
    const end=offsetDay(day,27)>range.end?range.end:offsetDay(day,27);let received=0;index++;
    for(let page=1;;page++){
      if(signal?.aborted)throw new UserError('발주계획 조회를 취소했습니다.','CANCELLED');
      if(requests>=400)throw new UserError('발주계획 조회량이 많아 완료하지 못했습니다. 잠시 후 다시 시도하세요.','QUERY_LIMIT');
      if(requests&&pauseMs)await new Promise(resolve=>setTimeout(resolve,pauseMs));
      const url=new URL(PLAN_API_URL);url.search=new URLSearchParams({serviceKey:decoded,type:'json',inqryDiv:'1',orderBgnYm:range.forecast.start.replace('-',''),orderEndYm:range.forecast.end.replace('-',''),inqryBgnDt:day.replaceAll('-','')+'0000',inqryEndDt:end.replaceAll('-','')+'2359',pageNo:String(page),numOfRows:'250'});
      progress({requests:++requests,page,day,end,index,ranges,full:range.full});let response;
      try{response=await fetchImpl(url,{credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(35000)]):AbortSignal.timeout(35000)});}catch{throw new UserError(signal?.aborted?'발주계획 조회를 취소했습니다.':'발주계획 API 연결에 실패했습니다. 잠시 후 다시 확인하세요.',signal?.aborted?'CANCELLED':'API_CONNECTION');}
      let parsed;try{parsed=parseResponse(await response.text(),response.status);}catch(error){
        if(['API_20','API_30'].includes(error.code))throw new UserError('발주계획현황서비스의 활용신청·승인 상태와 인증키를 확인하세요.',error.code);
        if(error.code==='API_HTTP')throw new UserError('나라장터 발주계획 서버에서 정상적인 목록을 받지 못했습니다. 기존 목록은 유지됩니다. 잠시 후 재확인하세요.',error.code);
        throw error;
      }
      for(const item of parsed.items){const row=normalizePlan(item);if(row.number&&row.planMonth>=range.forecast.start&&row.planMonth<=range.forecast.end&&accept(row)){
        const old=all.get(row.id);if(!old||(Date.parse(row.changedAt||row.date)||0)>=(Date.parse(old.changedAt||old.date)||0))all.set(row.id,row);
      }}
      received+=parsed.items.length;if(!parsed.items.length||received>=parsed.total)break;
    }
  }
  if(signal?.aborted)throw new UserError('발주계획 조회를 취소했습니다.','CANCELLED');
  const rows=[...all.values()];Object.defineProperty(rows,'coverage',{value:{...range,queryMode:'posted-required'}});return rows;
}
