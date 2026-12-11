import https from 'node:https';
import {validateContractQuery} from '../contracts-core.mjs';
import {lofinChunks,lofinForm,parseLofinResponse,normalizeLofin} from '../lofin-core.mjs';
const HOST='https://www.lofin365.go.kr',HOME=HOST+'/portal/LF3120302.do',LIST=HOST+'/lf/lnncGramStst/laf/exeSvi/retvLstCtrtSitu.do',DETAIL=HOST+'/lf/lnncGramStst/laf/exeSvi/retvCtrtSituDts.do';
function requestText(url,{body,cookie='',signal}={}){
  return new Promise((resolve,reject)=>{
    const request=https.request(url,{method:body?'POST':'GET',ciphers:'DEFAULT@SECLEVEL=1',rejectUnauthorized:true,signal,headers:{'User-Agent':'Mozilla/5.0',...(cookie?{Cookie:cookie}:{}),...(body?{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8','X-Requested-With':'XMLHttpRequest',Referer:HOME}: {})}},response=>{
      const chunks=[];let bytes=0;response.on('data',chunk=>{bytes+=chunk.length;if(bytes>20*1024*1024){request.destroy(new Error('지방재정365 응답이 너무 큽니다. 검색기간을 줄여 주세요.'));return;}chunks.push(chunk);});
      response.on('error',reject);response.on('end',()=>{if(response.statusCode!==200){reject(new Error('지방재정365 서버 응답 오류입니다. 잠시 후 다시 검색하세요.'));return;}resolve({html:Buffer.concat(chunks).toString('utf8'),cookies:(response.headers['set-cookie']||[]).map(value=>value.split(';')[0]).join('; ')});});
    });
    request.setTimeout(40000,()=>request.destroy(new Error('지방재정365 응답 시간이 초과되었습니다. 검색기간을 줄여 주세요.')));request.on('error',reject);request.end(body);
  });
}
export async function searchLofin(input,{signal,requestImpl=requestText}={}){
  const query=validateContractQuery(input),chunks=lofinChunks(query.start,query.end),all=new Map();let cursor=0,requests=0,fetched=0;
  if(chunks.length>120)throw new Error('지방재정365는 한 번에 최대 10년까지 검색하세요.');
  async function worker(){
    while(cursor<chunks.length){
      const chunk=chunks[cursor++],session=await requestImpl(HOME,{signal});let received=0;
      for(let page=1;;page++){
        if(signal?.aborted)throw new Error('계약검색을 취소했습니다.');if(++requests>400)throw new Error('조회량이 많습니다. 기간 또는 키워드를 좁혀 주세요.');
        const response=await requestImpl(LIST,{body:new URLSearchParams(lofinForm(query,chunk,page)).toString(),cookie:session.cookies,signal}),parsed=parseLofinResponse(response.html);let added=0;
        for(const item of parsed.items){const row=normalizeLofin(item);if(row.title&&row.date>=query.start&&row.date<=query.end){if(!all.has(row.id))added++;all.set(row.id,row);}}
        received+=parsed.items.length;fetched+=parsed.items.length;
        if(!parsed.items.length||(parsed.total!==null&&received>=parsed.total)||(parsed.total===null&&parsed.items.length<50))break;
        if(!added)throw new Error('지방재정365의 다음 페이지를 확인하지 못했습니다. 검색기간을 줄여 주세요.');
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(3,chunks.length)},()=>worker()));
  return {rows:[...all.values()].sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id)),total:all.size,fetched,truncated:false,chunks:chunks.length,requests};
}
export async function lofinDetail(searchParams,{signal,requestImpl=requestText}={}){
  const fields=['lafCd','inqDtaCd','inqDtaCd2','ctrtTrgtNm','inqYr'],form={};
  for(const name of fields){const value=searchParams.get(name)||'';if(!value||value.length>(name==='ctrtTrgtNm'?500:100))throw new Error('계약 상세 조회 값을 확인하세요.');form[name]=value;}
  if(!/^\d{4}$/.test(form.inqYr))throw new Error('계약 연도를 확인하세요.');
  const session=await requestImpl(HOME,{signal}),response=await requestImpl(DETAIL,{body:new URLSearchParams(form).toString(),cookie:session.cookies,signal});
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><base href="https://www.lofin365.go.kr/"><title>지방재정365 계약 상세</title><style>body{font:15px/1.65 "Malgun Gothic",sans-serif;padding:24px;color:#162820;background:#fff}table{border-collapse:collapse;width:100%;margin:16px 0}th,td{border:1px solid #b4c6ba;padding:9px;text-align:left}th{background:#edf4ef}</style></head><body>'+response.html+'</body></html>';
}
