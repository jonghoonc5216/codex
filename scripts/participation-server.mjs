import {randomBytes} from 'node:crypto';
import {readSession,keyVerifier} from '../portal-core.mjs';
import {verifyParticipationCode} from '../participation-core.mjs';
class AccessError extends Error{constructor(message,status=401){super(message);this.status=status;}}
export function createParticipationHandler({store,portalConfig,now=Date.now,reviews,reviewHandler}){
  const tokens=new Map(),failures=new Map();
  async function sessionFor(req){const raw=req.headers['x-saman-session'];if(typeof raw!=='string'||raw.length>4096)throw new AccessError('로그인 후 다시 사용하세요.');const session=await readSession(raw,now());if(!session||await keyVerifier(session.key)!==portalConfig.verifier)throw new AccessError('로그인 후 다시 사용하세요.');return session;}
  function requireToken(req,session){const token=req.headers['x-participation-token'],grant=tokens.get(token);if(!grant||grant.session!==session.id||grant.expires<=now()){if(grant&&grant.expires<=now())tokens.delete(token);throw new AccessError('참여검토 비밀번호를 다시 입력하세요.');}return token;}
  async function jsonBody(req){if(req.headers['x-saman-local']!=='1'||!String(req.headers['content-type']||'').startsWith('application/json'))throw new AccessError('올바른 화면에서 다시 요청하세요.',405);const chunks=[];let bytes=0;for await(const value of req){const chunk=Buffer.isBuffer(value)?value:Buffer.from(value);bytes+=chunk.length;if(bytes>1500000)throw new Error('선택한 자료가 너무 큽니다. 나누어 추가하세요.');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  return async(req,res,url)=>{
    const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
    try{
      for(const [token,grant]of tokens)if(grant.expires<=now())tokens.delete(token);
      const session=await sessionFor(req),path=url.pathname;
      if(path==='/api/participation/unlock'&&req.method==='POST'){
        const body=await jsonBody(req),previous=failures.get(session.id);if(previous&&previous.count>=5&&now()-previous.at<60000)throw new AccessError('비밀번호 입력 횟수를 초과했습니다. 1분 후 다시 입력하세요.',429);
        if(!await verifyParticipationCode(body.code)){failures.set(session.id,{count:previous&&now()-previous.at<60000?previous.count+1:1,at:now()});throw new AccessError('비밀번호가 올바르지 않습니다.',403);}
        failures.delete(session.id);const token=randomBytes(32).toString('base64url'),expires=Math.min(now()+3600000,session.expires);tokens.set(token,{session:session.id,expires});send(200,{token,expiresAt:new Date(expires).toISOString()});return;
      }
      if(path==='/api/participation/unlock'&&req.method==='DELETE'){const token=requireToken(req,session);tokens.delete(token);send(200,{locked:true});return;}
      if(path.startsWith('/api/participation/reviews/')&&reviewHandler){requireToken(req,session);await reviewHandler(req,res,url,session,send);return;}
      if(path==='/api/participation/records'){
        if(req.method==='POST'){const body=await jsonBody(req);send(200,store.add(body.source,body.records,session.name));return;}
        requireToken(req,session);
        if(req.method==='GET'){const raw=url.searchParams.get('since'),since=raw!==null&&/^\d+$/.test(raw)?Number(raw):undefined;const result=store.snapshot(since);if(result.rows&&reviews){const meta=reviews.listMeta();result.rows=result.rows.map(row=>({...row,review:meta.get(row.id)||{status:'미검토',version:0}}));}send(200,result);return;}
        if(req.method==='PATCH'){const body=await jsonBody(req);send(200,store.change(body.action,body.ids));return;}
      }
      send(405,{error:'지원하지 않는 참여검토 요청입니다.'});
    }catch(error){send(error.status||400,{error:error instanceof SyntaxError?'요청 내용을 확인하세요.':error.message||'참여검토 요청을 처리하지 못했습니다.'});}
  };
}
