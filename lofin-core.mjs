import {localRequest} from './local-helper.mjs?v=5.1.1';
import {serviceEndpoint} from './service-config.mjs?v=5.1.1';
import {UserError,offsetDay} from './core.mjs?v=5.1.1';
import {contractText,validateContractQuery} from './contracts-core.mjs?v=5.1.1';
export const LOFIN_REGIONS={'전국':'','서울':'11','부산':'26','대구':'27','인천':'28','광주':'29','대전':'30','울산':'31','세종':'32','경기':'41','강원':'42','충북':'43','충남':'44','전북':'45','전남':'46','경북':'47','경남':'48','제주':'49'};
export const LOFIN_KINDS={'전체':'','공사':'1','용역':'2','물품':'3','외자':'4'};
export function lofinChunks(start,end){
  const result=[];for(let day=start;day<=end;day=offsetDay(day,31))result.push({start:day,end:offsetDay(day,30)>end?end:offsetDay(day,30)});return result;
}
export function lofinForm(query,chunk,page=1){return {menuUrl:'/lf/lnncGramStst/laf/exeSvi/retvLstCtrtSitu.do',menuNm:'계약현황',menuParaCn:'STST',menuId:'LF3120302',uprMenuId:'LF3120300',crtrLvl:'',curPage:String(page),pageSize:'100',inqCap:LOFIN_REGIONS[query.region],srchCndDvSubCd:LOFIN_KINDS[query.kind],srchCndDvCd:'',divCode:'0',srchCrstCn:query.keyword,inqBgngYmd:chunk.start,inqEndYmd:chunk.end,subCode:''};}
export function parseLofinResponse(html){
  const marker=/\b(?:var|let|const)\s+list\s*=\s*\[/g.exec(html);if(!marker)throw new UserError('지방재정365 조회 응답 형식이 변경되었거나 서버가 요청을 처리하지 못했습니다.');
  const start=marker.index+marker[0].lastIndexOf('[');let quoted=false,escape=false,depth=0,end=-1;
  for(let index=start;index<html.length;index++){
    const char=html[index];
    if(quoted){if(escape)escape=false;else if(char==='\\')escape=true;else if(char==='"')quoted=false;continue;}
    if(char==='"'){quoted=true;continue;}if(char==='[')depth++;if(char===']'&&!--depth){end=index+1;break;}
  }
  let items;try{items=JSON.parse(html.slice(start,end));}catch{throw new UserError('지방재정365 목록을 해석하지 못했습니다. 잠시 후 다시 검색하세요.');}
  if(!Array.isArray(items))throw new UserError('지방재정365 목록 형식을 확인해 주세요.');
  const totalMatch=html.match(/\b(?:let|var|const)\s+(?:totalCount|totalCnt|totCnt)\s*=\s*(?:Number\(\s*)?["']?([\d,]+)/);
  return {items,total:totalMatch?Number(totalMatch[1].replaceAll(',','')):null};
}
export function normalizeLofin(item){
  const text=key=>contractText(item[key]),digits=String(item.smzCtrtYmd||'').replace(/\D/g,'').slice(0,8),amount=Number(String(item.ctrtTotTottAmt??'').replaceAll(',',''));
  const detail={lafCd:text('lafCd'),inqDtaCd:text('ctrtLdgrMngNo'),inqDtaCd2:text('dataCrtYmd'),ctrtTrgtNm:text('ctrtTrgtNm'),inqYr:digits.slice(0,4)};
  return {id:'lofin:'+detail.lafCd+':'+(detail.inqDtaCd||text('ctrtTrgtNm'))+':'+digits+':'+text('cltNm'),number:detail.inqDtaCd,source:'lofin',region:text('zonNm'),kind:text('ctrtKndNm'),agency:text('lafNm'),title:text('ctrtTrgtNm'),date:digits.length===8?`${digits.slice(0,4)}-${digits.slice(4,6)}-${digits.slice(6,8)}`:'',amount:item.ctrtTotTottAmt!==''&&item.ctrtTotTottAmt!==null&&item.ctrtTotTottAmt!==undefined&&Number.isFinite(amount)?Math.floor(amount):null,company:text('cltNm'),method:text('ctrtMthNm'),subcontract:text('sbcYn'),link:'/api/lofin/detail?'+new URLSearchParams(detail)};
}
export async function fetchLofinContracts(input,{fetchImpl=fetch,signal,progress=()=>{}}={}){
  const query=validateContractQuery(input);progress({page:0,pages:lofinChunks(query.start,query.end).length});
  let response;try{if(fetchImpl===globalThis.fetch){return await localRequest('/api/lofin/contracts',{body:query,signal});}response=await fetchImpl('/api/lofin/contracts',{method:'POST',headers:{'Content-Type':'application/json','X-Saman-Local':'1'},body:JSON.stringify(query),signal,cache:'no-store',credentials:'omit'});}catch(error){if(error instanceof UserError)throw error;throw new UserError(signal?.aborted?'계약검색을 취소했습니다.':'지방재정365 조회 연결에 실패했습니다. 서버 연결 상태를 확인하세요.');}
  if([404,405].includes(response.status))throw new UserError('지방재정365 목록 조회에는 중계 서버 연결이 필요합니다. 현재 서버 연결 상태를 확인하세요.');
  let result;try{result=await response.json();}catch{throw new UserError('지방재정365 목록 조회에는 중계 서버 연결이 필요합니다. 현재 서버 연결 상태를 확인하세요.');}
  if(!response.ok||!Array.isArray(result.rows))throw new UserError(result.error||'지방재정365 조회에 실패했습니다.');return result;
}
