const encoder=new TextEncoder(),decoder=new TextDecoder();
export const PORTAL_SESSION='saman.portal.v1.session';
export const PORTAL_REMEMBER='saman.portal.v1.remembered-session';
export const PORTAL_LOGS='saman.portal.v1.encrypted-usage';
export const SESSION_HOURS=12;
export const REMEMBER_HOURS=30*24;
export const ACTIONS=new Set(['login','logout','open','recheck','year-search','contract-search','export']);
export const TOOL_IDS=new Set(['portal','prespec','bids','plans','participation','contracts']);
export function toBase64(bytes){const data=new Uint8Array(bytes);let text='';for(let start=0;start<data.length;start+=32768)text+=String.fromCharCode(...data.subarray(start,start+32768));return btoa(text);}
export const fromBase64=value=>Uint8Array.from(atob(value),letter=>letter.charCodeAt(0));
export function displayName(value){
  const name=String(value??'').replace(/[\u0000-\u001f\u007f]/g,'').trim();
  if(!name||name.length>60)throw new Error('이름(아이디)을 1~60자로 입력해 주세요.');
  return name;
}
export async function passwordKey(password,salt,iterations=100000){
  const material=await crypto.subtle.importKey('raw',encoder.encode(String(password)),'PBKDF2',false,['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:fromBase64(salt),iterations},material,256));
}
export async function keyVerifier(key){return toBase64(await crypto.subtle.digest('SHA-256',key));}
export async function verifyAccessCode(code,config){
  if(!/^\d{4}$/.test(String(code)))return null;
  const key=await passwordKey(code,config.salt,config.iterations);
  return await keyVerifier(key)===config.verifier?key:null;
}
export async function encryptRecord(value,key){
  const iv=crypto.getRandomValues(new Uint8Array(12)),aes=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']);
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode('saman-portal-v1')},aes,encoder.encode(JSON.stringify(value)));
  return {v:1,iv:toBase64(iv),data:toBase64(data)};
}
export async function decryptRecord(value,key){
  if(value?.v!==1)throw new Error('기록 형식을 확인해 주세요.');
  const aes=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['decrypt']);
  const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:fromBase64(value.iv),additionalData:encoder.encode('saman-portal-v1')},aes,fromBase64(value.data));
  return JSON.parse(decoder.decode(bytes));
}
export function validEvent(value){
  return !!value&&typeof value.id==='string'&&/^[\da-f-]{36}$/i.test(value.id)&&ACTIONS.has(value.action)&&TOOL_IDS.has(value.tool)&&Number.isFinite(Date.parse(value.at));
}
export async function makeSession(name,key,token='',now=Date.now(),remember=false){
  const value={name:displayName(name),id:crypto.randomUUID(),expires:now+(remember?REMEMBER_HOURS:SESSION_HOURS)*3600000,token,remember:remember===true};
  return {key:toBase64(key),proof:await encryptRecord(value,key)};
}
export async function readSession(serialized,now=Date.now()){
  try{const stored=JSON.parse(serialized),key=fromBase64(stored.key),session=await decryptRecord(stored.proof,key);if(key.length!==32||!Number.isFinite(session.expires)||session.expires<=now||session.expires>now+(session.remember===true?REMEMBER_HOURS:SESSION_HOURS)*3600000||displayName(session.name)!==session.name||typeof session.id!=='string')return null;return {...session,key};}catch{return null;}
}
