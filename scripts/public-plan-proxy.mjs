import https from 'node:https';
import {readSession,keyVerifier} from '../portal-core.mjs';
import {noticeSearchText,noticeText} from '../core.mjs';
export function planUpstream(input){
  const {provider,start,end,month,page}=input,valid=value=>/^\d{4}-(0[1-9]|1[012])$/.test(value||'');
  if(!['lh','kwater'].includes(provider)||!valid(start)||!valid(end)||start>end||!Number.isInteger(page)||page<1||page>400)throw new Error('발주계획 조회 조건을 확인하세요.');
  const span=(Number(end.slice(0,4))-Number(start.slice(0,4)))*12+Number(end.slice(5))-Number(start.slice(5));if(span>2)throw new Error('발주계획은 시작 월을 포함한 3개월 이내로 조회하세요.');
  if(typeof input.key!=='string'||input.key.length>2000||!input.key.trim())throw new Error('기관 API 인증키를 확인하세요.');
  let key;try{key=decodeURIComponent(input.key.trim());}catch{throw new Error('인증키 형식을 확인하세요.');}
  const url=new URL(provider==='lh'?'https://apis.data.go.kr/B552555/OpenOrdergPlanLis/getOpenOrdergPlanLis':'https://apis.data.go.kr/B500001/ebid/ordg2/servc');
  if(provider==='kwater'&&(!valid(month)||month<start||month>end))throw new Error('발주계획 조회 월을 확인하세요.');
  url.search=new URLSearchParams({serviceKey:key,pageNo:String(page),numOfRows:'250',...(provider==='lh'?{orderExpectYmStart:start.replace('-',''),orderExpectYmEnd:end.replace('-','')}:{searchDt:month.replace('-',''),_type:'json'})});return {url,key};
}
export function publicText(url,{signal}={}){
  return new Promise((resolve,reject)=>{
    const request=https.get(url,{signal,headers:{'User-Agent':'Mozilla/5.0'}},response=>{
      const chunks=[];let bytes=0;response.on('data',chunk=>{bytes+=chunk.length;if(bytes>6*1024*1024){request.destroy(new Error('기관 응답 용량을 초과했습니다.'));return;}chunks.push(chunk);});
      response.on('error',reject);response.on('end',()=>{const raw=Buffer.concat(chunks);let text=new TextDecoder().decode(raw);if((text.match(/\ufffd/g)||[]).length>20)text=new TextDecoder('euc-kr').decode(raw);resolve({raw:text,status:response.statusCode});});
    });request.setTimeout(35000,()=>request.destroy(new Error('기관 응답 시간이 초과되었습니다.')));request.on('error',()=>reject(new Error('기관 서버에 연결하지 못했습니다.')));
  });
}
export function lhSearchUrl(title,month){
  if(typeof title!=='string'||!title.trim()||title.length>300||!/^\d{4}-(0[1-9]|1[012])$/.test(month||''))throw new Error('LH 발주계획 검색 조건을 확인하세요.');
  return 'https://ebid.lh.or.kr/ebid.op.op.cmd.OrderPlanListCmd.dev?'+new URLSearchParams({s_cstrtnJobGbCd:'20',s_orderExpectYr:month.slice(0,4),s_orderExpectMonth:month.slice(5),s_bsnsNm:title});
}
export async function resolveLhPlan(title,month,{requestImpl=publicText,signal}={}){
  const fallback=lhSearchUrl(title,month);
  try{
    const response=await requestImpl(new URL(fallback),{signal});if(response.status!==200)return fallback;
    const matches=new Map();
    for(const row of response.raw.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
      const detail=row[0].match(/fn_viewDetail\(\s*['"](\d{6,20})['"]\s*,\s*['"](\d{2})['"]\s*\)/);if(!detail)continue;
      const cells=[...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(cell=>noticeText(cell[1].replace(/<[^>]*>/g,' ')));
      if(cells.some(value=>noticeSearchText(value)===noticeSearchText(title)))matches.set(detail[1],detail[2]);
    }
    if(matches.size===1){const [number,kind]=[...matches][0];return 'https://ebid.lh.or.kr/ebid.op.op.cmd.OrderPlanDetailCmd.dev?'+new URLSearchParams({odrplanNum:number,cstrtnJobGb:kind});}
  }catch{}
  return fallback;
}
export function createPublicPlanHandler({portalConfig,requestImpl=publicText}){
  return async(req,res,url)=>{
    const send=(code,value)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end(JSON.stringify(value));};
    const controller=new AbortController();res.on('close',()=>{if(!res.writableEnded)controller.abort();});
    try{
      if(url.pathname==='/api/plans/lh-open'){
        if(req.method!=='GET'){send(405,{error:'GET 요청을 사용하세요.'});return;}
        const location=await resolveLhPlan(url.searchParams.get('title'),url.searchParams.get('month'),{requestImpl,signal:controller.signal});res.writeHead(302,{Location:location,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end();return;
      }
      if(url.pathname!=='/api/plans/query'){send(404,{error:'기관 조회 주소를 확인하세요.'});return;}
      if(req.method!=='POST'||req.headers['x-saman-local']!=='1'||!String(req.headers['content-type']||'').startsWith('application/json')){send(405,{error:'올바른 조회 화면을 사용하세요.'});return;}
      const session=await readSession(req.headers['x-saman-session']||'');if(!session||await keyVerifier(session.key)!==portalConfig.verifier){send(401,{error:'로그인 후 다시 조회하세요.'});return;}
      const chunks=[];let bytes=0;for await(const value of req){const chunk=Buffer.isBuffer(value)?value:Buffer.from(value);bytes+=chunk.length;if(bytes>8192)throw new Error('조회 조건이 너무 깁니다.');chunks.push(chunk);}
      const {url:upstream,key}=planUpstream(JSON.parse(Buffer.concat(chunks).toString('utf8'))),result=await requestImpl(upstream,{signal:controller.signal});
      let raw=result.raw;for(const secret of [key,encodeURIComponent(key)])if(secret)raw=raw.split(secret).join('[인증키 숨김]');send(200,{raw,status:result.status});
    }catch{send(400,{error:'기관 조회에 실패했습니다. 인증키·조회 월·기관 서버 상태를 확인하세요.'});}
  };
}
