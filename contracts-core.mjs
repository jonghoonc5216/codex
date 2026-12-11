import {UserError,clean,parseDate} from './core.mjs?v=5.1.0';
export const CONTRACT_SEARCH_URL='https://www.g2b.go.kr/fi/fiu/fiua/UntySrch/srchCtrtSttus.do';
export const LOFIN_URL='https://www.lofin365.go.kr/portal/LF3120302.do';
export const REGIONS=['전국','서울','부산','대구','인천','광주','대전','울산','세종','경기','강원','충북','충남','전북','전남','경북','경남','제주'];
const ALIASES={경기:['경기','경기도'],강원:['강원'],충북:['충북','충청북도'],충남:['충남','충청남도'],전북:['전북','전라북도'],전남:['전남','전라남도'],경북:['경북','경상북도'],경남:['경남','경상남도']};
export const KINDS={'전체':'','공사':'조070004','용역':'조070002 조070003','물품':'조070001','외자':''};
export function contractText(value){
  let text=String(value??'');
  const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
  for(let pass=0;pass<6;pass++){
    const decoded=text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(entity,code)=>{
      if(code[0]!=='#')return named[code.toLowerCase()];
      const point=code[1].toLowerCase()==='x'?parseInt(code.slice(2),16):Number(code.slice(1));
      return point>0&&point<=0x10ffff&&!(point>=0xd800&&point<=0xdfff)?String.fromCodePoint(point):'\ufffd';
    });
    if(decoded===text)break;
    text=decoded;
  }
  return clean(text.replace(/<!--[\s\S]*?-->|<\/?[a-z][^>]*>/gi,''));
}
const plain=contractText;
export function restoreContractRows(rows){
  return rows.filter(row=>row&&typeof row.title==='string'&&typeof row.link==='string').map(row=>{
    const restored={...row};
    for(const field of ['title','agency','company','kind','method','region'])restored[field]=plain(row[field]);
    return restored;
  });
}
const amount=value=>{const digits=String(value??'').replace(/[,\s]/g,'');return digits&&Number.isFinite(Number(digits))?Math.floor(Number(digits)):null;};
export function regionMatches(row,region){return !region||region==='전국'||(ALIASES[region]||[region]).some(name=>[row.region,row.agency,row.title,row.company].join(' ').includes(name));}
export function contractDetailUrl(item){
  const params={oderPlanNo:'',ctrtDmndRcptNo:'',ctrtDmndRcptOrd:'',bidPbancNo:plain(item.ctrtSrchItm03)==='0'?'':plain(item.ctrtSrchItm03),bfSpecRegNo:'',bidPbancOrd:plain(item.bizOrd)||'00',scsbdMthdCd:'',bidPrgrsOrd:'',bidClsfNo:'',bidPgst:'',ctrtNo:plain(item.bizNo||item.ctrtSrchItm16),ctrtChgOrd:plain(item.bizOrd)||'00',untyInspIgiNo:'',untyPyprNo:'',prcmBsneSeCd:plain(item.prcmBsneAreaCd),dlvdmRcptDt:'',dlvdmRcptNo:'',dlreqDt:'',dlreqNo:'',dlvdmReqYn:plain(item.dlvdmReqYn)||'N',dlreqChgOrd:'',srchName:'ctrtCrst',single:'true'};
  return 'https://www.g2b.go.kr/link/FIUA027_01/?'+new URLSearchParams(params);
}
export function normalizeContract(item){
  const agency=[plain(item.pbancInstUntyGrpNm),plain(item.dmstUntyGrpNm)].filter((v,i,a)=>v&&a.indexOf(v)===i).join(' / ');
  const row={id:plain(item.bizNo||item.ctrtSrchItm16)+'-'+(plain(item.bizOrd)||'00'),number:plain(item.bizNo||item.ctrtSrchItm16),kind:plain(item.prcmBsneAreaNm),agency,title:plain(item.bizNm),date:parseDate(plain(item.ctrtSrchItm01||item.bizYmd))?.slice(0,10)||'',amount:amount(item.ctrtAmt),company:plain(item.ctrtSrchItm14),method:plain(item.bidCtrtMthdNm),link:contractDetailUrl(item),region:''};
  row.region=REGIONS.slice(1).find(region=>regionMatches(row,region))||'';return row;
}
export function validateContractQuery(input){
  const result={keyword:clean(input.keyword),exclude:clean(input.exclude),region:input.region||'전국',kind:input.kind||'용역',start:input.start,end:input.end};
  if(!result.keyword)throw new UserError('계약명에 포함할 키워드를 입력하세요.');
  if(result.keyword.length>100||result.exclude.length>300)throw new UserError('키워드 길이를 확인하세요.');
  for(const day of [result.start,result.end])if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day)throw new UserError('시작일과 종료일을 확인하세요.');
  if(result.end<result.start)throw new UserError('종료일은 시작일 이후여야 합니다.');
  if(!REGIONS.includes(result.region)||!Object.hasOwn(KINDS,result.kind))throw new UserError('지역과 구분을 확인하세요.');
  return result;
}
export function contractRequest(query,page){return {dlSrchParamM:{currentPage:String(page),recordCountPerPage:'100',untySrchSeCd:'',srchSeCd:'',bizNm:query.keyword,bizNo:'',mindCd:'',mindNm:'',prcmMaagSeCd:'',bizYmdDiv:'',bizYmd:'',startBizYmd:query.start.replaceAll('-',''),endBizYmd:query.end.replaceAll('-',''),pbancInstUntyGrpNo:'',pbancInstUntyGrpNm:'',dmstUntyGrpNo:'',dmstUntyGrpNm:'',prcmBsneAreaCd:KINDS[query.kind],frcpYn:query.kind==='외자'?'Y':'N',laseYn:'N',rsrvYn:'N',ctrtTyCd:'',bidCtrtMthdCd:''},paginationInfo:{pageType:'P',currentPage:page}};}
export async function fetchContracts(input,{fetchImpl=fetch,signal,progress=()=>{}}={}){
  const query=validateContractQuery(input),all=new Map();let total=0,fetched=0,pages=1;
  for(let page=1;page<=pages;page++){
    progress({page,pages,total});let response,data;
    try{response=await fetchImpl(CONTRACT_SEARCH_URL,{method:'POST',headers:{'Content-Type':'application/json; charset=UTF-8'},body:JSON.stringify(contractRequest(query,page)),credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(35000)]):AbortSignal.timeout(35000)});data=await response.json();}
    catch{throw new UserError(signal?.aborted?'계약검색을 취소했습니다.':'나라장터 계약검색 연결에 실패했습니다. 인터넷 연결이나 사이트 점검 여부를 확인하세요.');}
    if(!response.ok||Number(data.ErrorCode)<0||!Array.isArray(data.dlTotalSrchL))throw new UserError('나라장터에서 계약검색 요청을 처리하지 못했습니다. 잠시 후 다시 검색하세요.');
    const items=data.dlTotalSrchL;total=Number(String(data.dlSetParamM?.totalSize||items.length).replaceAll(',',''))||0;pages=Math.min(10,Math.max(1,Math.ceil(total/100)));fetched+=items.length;
    for(const item of items){const r=normalizeContract(item);if(r.title&&r.date>=query.start&&r.date<=query.end&&regionMatches(r,query.region))all.set(r.id||JSON.stringify([r.agency,r.title,r.date,r.amount,r.company]),r);}
    if(!items.length)break;
  }
  return {rows:[...all.values()],total,fetched,truncated:total>fetched};
}
export function filterContracts(rows,filters={},exclude=''){
  const minimum=String(filters.amount||'').trim().replaceAll(',','');
  if(minimum&&!/^\d+(?:\.\d+)?$/.test(minimum))throw new UserError('계약금액 필터는 백만원 단위로 입력하세요. 예: 10, 200');
  const threshold=Number(minimum||0)*1000000,excludes=exclude.split(/[,，]/).map(v=>v.trim().toLowerCase()).filter(Boolean);
  return rows.filter(r=>(!threshold||(r.amount??0)>=threshold)&&['region','agency','title','date','company','method'].every(field=>!filters[field]||String(r[field]||'').toLowerCase().includes(filters[field].trim().toLowerCase()))&&!excludes.some(word=>r.title.toLowerCase().includes(word)));
}
export function normalizeCompany(value){return plain(value).replace(/^(?:\(\s*주\s*\)|㈜|주식회사)\s*/,'').trim()||'(업체명 없음)';}
export function companySummary(rows){
  const grouped=new Map();for(const row of rows){const company=normalizeCompany(row.company),v=grouped.get(company)||{company,total:0,count:0};v.total+=row.amount??0;v.count++;grouped.set(company,v);}
  return [...grouped.values()].sort((a,b)=>b.total-a.total||a.company.localeCompare(b.company,'ko')).slice(0,20).map((r,i)=>({rank:i+1,...r}));
}
export function subtractMonths(day,months){const [year,month,date]=day.split('-').map(Number),d=new Date(Date.UTC(year,month-1-months,1)),last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();d.setUTCDate(Math.min(date,last));return d.toISOString().slice(0,10);}
