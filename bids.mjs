import {UserError,clean,parseDate,noticeMatcher,filterNoticeRecords,noticeText,noticeSearchText,kstDay,offsetDay,parseResponse,prune} from './core.mjs?v=5.1.1';
export const BID_API_URL='https://apis.data.go.kr/1230000/ad/BidPublicInfoService02/getBidPblancListInfoServc02';
export const BID_SEARCH_URL='https://apis.data.go.kr/1230000/ad/BidPublicInfoService02/getBidPblancListInfoServcPPSSrch02';
export const BID_GUIDE='https://www.data.go.kr/data/15129394/openapi.do';
export const bidRecentRange=(now=new Date())=>({start:offsetDay(kstDay(now),-6),end:kstDay(now)});
export function pruneBidState(state,now=new Date()){
  const next=prune(state,1,now),range=bidRecentRange(now);
  next.events=next.events.filter(e=>{const row=next.records[e.key];return row&&Number.isFinite(Date.parse(row.date))&&row.date.slice(0,10)>=range.start&&row.date.slice(0,10)<=range.end;});
  const active=new Set(next.events.map(e=>e.key));next.records=Object.fromEntries(Object.entries(next.records).filter(([id])=>active.has(id)));return next;
}
export const bidSearchTerms=value=>[...new Set(clean(value).split(/[,，]/).map(clean).filter(Boolean))];
const searchText=noticeSearchText;
const pick=(item,...keys)=>clean(keys.map(k=>item[k]).find(v=>v!==undefined&&v!==null&&v!==''));
export function bidDetailUrl(record){
  try{const url=new URL(record.link);if(['www.g2b.go.kr','g2b.go.kr'].includes(url.hostname)&&['http:','https:'].includes(url.protocol)&&!url.username&&!url.password){url.protocol='https:';return url.href;}}catch{}
  return 'https://www.g2b.go.kr/link/PNPE027_01/single/?'+new URLSearchParams({bidPbancNo:record.number||'',bidPbancOrd:record.order||'000'});
}
export function normalizeBid(item){
  const number=pick(item,'bidNtceNo','number'),order=pick(item,'bidNtceOrd','order')||'000';
  const title=noticeText(pick(item,'bidNtceNm','title')),category=pick(item,'srvceDivNm','bsnsDivNm','category');
  const amount=pick(item,'asignBdgtAmt','presmptPrce','budget').replace(/[^\d.]/g,'');
  const record={id:`bid:${number}:${order}`,number,order,title,organization:pick(item,'dminsttNm','organization'),announcer:pick(item,'ntceInsttNm','announcer'),
    category:/기술/.test(category)?'기술용역':/일반/.test(category)?'일반용역':/설계|감리|엔지니어링|건설사업관리/.test(title)?'기술용역':'일반용역',
    budget:amount&&Number.isFinite(Number(amount))?Math.floor(Number(amount)):null,date:parseDate(pick(item,'bidNtceDt','rgstDt','date')),deadline:parseDate(pick(item,'bidClseDt','deadline')),link:pick(item,'bidNtceDtlUrl','bidNtceUrl','link')};
  record.link=bidDetailUrl(record);return record;
}
export function visibleBidRecords(records,config,{recentDays=0,now=new Date()}={}){
  const timestamp=value=>{const time=Date.parse(value);return Number.isFinite(time)?time:-Infinity;};
  const today=kstDay(now),first=offsetDay(today,1-recentDays);
  return filterNoticeRecords(records,config).filter(record=>!recentDays||(Number.isFinite(Date.parse(record.date))&&record.date.slice(0,10)>=first&&record.date.slice(0,10)<=today)).sort((a,b)=>{
    const left=timestamp(a.date),right=timestamp(b.date);
    if(left!==right)return right-left;
    return String(b.number||'').localeCompare(String(a.number||''),'en',{numeric:true})
      ||String(b.order||'').localeCompare(String(a.order||''),'en',{numeric:true})
      ||String(b.id||'').localeCompare(String(a.id||''),'en',{numeric:true});
  });
}
export function bidYearQuery(input,now=new Date()){
  const keyword=clean(input.keyword),year=Number(input.year),current=Number(kstDay(now).slice(0,4));
  if(!keyword||keyword.length>100||!bidSearchTerms(keyword).length)throw new UserError('검색할 단어 또는 용역명을 1~100자로 입력하세요.');
  if(!Number.isInteger(year)||year<1995||year>current)throw new UserError(`조회 연도는 1995~${current}년으로 입력하세요.`);
  return {keyword,year,start:`${year}-01-01`,end:year===current?kstDay(now):`${year}-12-31`};
}
export function bidPeriodQuery(input,now=new Date()){
  if(input.months===undefined)return bidYearQuery(input,now);
  const keyword=clean(input.keyword),months=Number(input.months),end=String(input.end||kstDay(now)),today=kstDay(now);
  if(!keyword||keyword.length>100||!bidSearchTerms(keyword).length)throw new UserError('검색할 단어 또는 용역명을 1~100자로 입력하세요.');
  if(![1,3,6,12].includes(months))throw new UserError('조회기간은 1·3·6·12개월 중에서 선택하세요.');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(end)||!Number.isFinite(Date.parse(end))||new Date(end).toISOString().slice(0,10)!==end||end>today||end<'1995-01-01')throw new UserError('조회 종료일을 오늘 이전의 올바른 날짜로 입력하세요.');
  const [year,month,day]=end.split('-').map(Number),startMonth=new Date(Date.UTC(year,month-1-months,1));
  const last=new Date(Date.UTC(startMonth.getUTCFullYear(),startMonth.getUTCMonth()+1,0)).getUTCDate();
  startMonth.setUTCDate(Math.min(day,last));
  return {keyword,months,year:Number(end.slice(0,4)),start:offsetDay(startMonth.toISOString().slice(0,10),1),end};
}
async function fetchBidRange(config,key,{start,end},{fetchImpl=fetch,progress=()=>{},signal,keyword='',keywordTerms=[],pauseMs=150}={}){
  if(!key.trim())throw new UserError('설정에서 공공데이터포털 API 인증키를 입력하세요.','KEY_MISSING');
  let decoded;try{decoded=decodeURIComponent(key.trim());}catch{throw new UserError('인증키 형식을 확인하세요.','KEY_FORMAT');}
  const required=(keywordTerms.length?keywordTerms:keyword?[keyword]:[]).map(searchText),accept=noticeMatcher(config);
  const all=new Map(),ranges=Math.floor((Date.parse(end)-Date.parse(start))/86400000/7)+1;let requests=0,index=0;
  for(let day=start;day<=end;day=offsetDay(day,7)){
    const segmentEnd=offsetDay(day,6)>end?end:offsetDay(day,6);index++;
    let received=0;
    for(let page=1;;page++){
      if(signal?.aborted)throw new UserError('조회를 취소했습니다.','CANCELLED');
      if(requests>=400)throw new UserError('조회 결과가 많습니다. 더 구체적인 단어 또는 용역명으로 검색하세요.');
      if(requests&&pauseMs>0)await new Promise(resolve=>setTimeout(resolve,pauseMs));
      const url=new URL(keyword?BID_SEARCH_URL:BID_API_URL);url.search=new URLSearchParams({serviceKey:decoded,type:'json',inqryDiv:'1',inqryBgnDt:day.replaceAll('-','')+'0000',inqryEndDt:segmentEnd.replaceAll('-','')+'2359',pageNo:String(page),numOfRows:'999',...(keyword?{bidNtceNm:keyword}:{})});
      progress({requests:++requests,page,day,end:segmentEnd,index,ranges,loaded:all.size});let response;
      try{response=await fetchImpl(url,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(35000)]):AbortSignal.timeout(35000),credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'});}catch{throw new UserError(signal?.aborted?'조회를 취소했습니다.':'입찰공고 API 연결에 실패했습니다. 인터넷·방화벽을 확인하세요.',signal?.aborted?'CANCELLED':'API_CONNECTION');}
      let parsed;
      try{parsed=parseResponse(await response.text(),response.status);}catch(error){if(['API_20','API_30'].includes(error.code))throw new UserError('입찰공고정보서비스의 활용신청·승인 상태와 인증키를 확인하세요. 설정에서 해당 서비스 신청 화면을 열 수 있습니다.',error.code);throw error;}
      for(const item of parsed.items){const r=normalizeBid(item);if(r.number&&r.date?.slice(0,10)>=start&&r.date.slice(0,10)<=end&&accept(r)&&required.every(term=>searchText(r.title).includes(term)))all.set(r.id,r);}
      received+=parsed.items.length;
      if(!parsed.items.length||received>=parsed.total)break;
    }
  }
  return [...all.values()];
}
export async function fetchBidRecords(config,key,state,options={}){
  return fetchBidRange(config,key,bidRecentRange(options.now),options);
}
export async function fetchBidYear(config,key,input,options={}){
  const query=bidPeriodQuery(input,options.now),filters=bidYearFilters(config,input.applyFilters!==false);
  const terms=bidSearchTerms(query.keyword);
  const candidates=await fetchBidRange(options.keepCandidates?bidYearFilters(config,false):filters,key,query,{...options,keyword:terms[0],keywordTerms:terms});
  return {...query,records:visibleBidRecords(candidates,filters),...(options.keepCandidates?{candidates}: {})};
}
export const bidYearFilters=(config,applyFilters=true)=>({...config,search_keywords:[],business_categories:[],exclude_keywords:applyFilters?config.exclude_keywords:[],min_budget_amount:applyFilters?config.min_budget_amount:0});
