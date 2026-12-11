import {UserError} from './core.mjs?v=5.1.2';
export const COMMON_API_KEY='saman.public-data.api-key.v1';
export const LEGACY_COMMON_API_KEY='saman.prespec.web.v2.api-key';
export const LEGACY_API_KEYS=Object.freeze(['prespec','bids','plans.g2b','plans.lh','plans.kwater'].map(name=>LEGACY_COMMON_API_KEY+'.'+name));
export function normalizeApiKey(value){
  let key=String(value??'').trim().replace(/[\s\u200b-\u200d\u2060\ufeff]/g,'');if(!key)return '';
  if((key.startsWith('"')&&key.endsWith('"'))||(key.startsWith("'")&&key.endsWith("'")))key=key.slice(1,-1);
  try{for(let pass=0;pass<2&&/%[\da-f]{2}/i.test(key);pass++)key=decodeURIComponent(key);}catch{throw new UserError('인증키 형식을 확인하세요. 공공데이터포털의 일반 인증키만 붙여넣으세요.','KEY_FORMAT');}
  if(key.length<16||key.length>2000||!/^[-\w+/=.]+$/.test(key)||/^https?:/i.test(key)||/^serviceKey=/i.test(key))throw new UserError('인증키 형식을 확인하세요. 접근번호나 주소 대신 공공데이터포털의 일반 인증키를 입력하세요.','KEY_FORMAT');return key;
}
function entry(storage,slot,mode){
  const raw=storage?.getItem(slot);if(!raw)return null;let key=raw,at=0;
  try{const value=JSON.parse(raw);if(value?.version===1&&typeof value.key==='string'&&Number.isFinite(value.at)){key=value.key;at=value.at;}}catch{}
  if(!String(key).trim())return null;let invalid=false;try{key=normalizeApiKey(key);}catch{invalid=true;}return {key,at,mode,invalid};
}
function choose(session,local,slot){const tab=entry(session,slot,'session'),saved=entry(local,slot,'local'),selected=!tab?saved:!saved?tab:saved.at>tab.at?saved:tab;return selected?{...selected,conflict:!!tab&&!!saved&&tab.key!==saved.key}:null;}
function legacyCredential(session,local){
  const values=LEGACY_API_KEYS.map(slot=>choose(session,local,slot)),shared=choose(session,local,LEGACY_COMMON_API_KEY);
  const primary=values[0]||(local?.getItem(LEGACY_API_KEYS[0]+'.scope')==='menu'?null:shared);
  const candidates=[...values,primary].filter(Boolean),valid=candidates.filter(value=>!value.invalid);
  const selected=primary&&!primary.invalid?primary:valid.sort((a,b)=>b.at-a.at)[0]||primary||candidates[0];
  return selected?{...selected,legacyConflict:new Set(valid.map(value=>value.key)).size>1}:null;
}
export function readCredential({session=globalThis.sessionStorage,local=globalThis.localStorage}={}){
  const current=choose(session,local,COMMON_API_KEY),legacy=current||local?.getItem(COMMON_API_KEY+'.scope')==='shared'?null:legacyCredential(session,local),value=current||legacy;
  return value?{...value,slot:COMMON_API_KEY,scope:current?'shared':'legacy',remember:value.mode==='local'}:{key:'',at:0,slot:COMMON_API_KEY,scope:'none',mode:'none',remember:false,conflict:false,invalid:false,legacyConflict:false};
}
export function saveCredentialForm({value,remember,baseline,explicit=false,session=globalThis.sessionStorage,local=globalThis.localStorage,now=Date.now()}){
  const current=readCredential({session,local}),typed=explicit?normalizeApiKey(value):'',changed=!!typed;
  // Autofill (even a trusted input event) is not permission to replace a key.
  if(!changed&&remember===baseline?.remember&&current.scope!=='legacy')return current;
  if(changed&&baseline&&current.key!==baseline.key&&typed!==current.key)throw new UserError('다른 화면에서 공통 인증키가 변경되었습니다. 환경설정을 다시 열어 확인하세요.','KEY_CONFLICT');
  const key=changed?typed:current.key;if(!key)return current;if(!changed&&current.invalid)throw new UserError('기존 인증키 형식을 확인하고 인증키 변경으로 올바른 키를 입력하세요.','KEY_FORMAT');
  const record=JSON.stringify({version:1,key,at:Math.max(now,current.at+1)});
  if(remember){local.setItem(COMMON_API_KEY,record);session.removeItem(COMMON_API_KEY);}else{session.setItem(COMMON_API_KEY,record);local.removeItem(COMMON_API_KEY);}
  // A closed tab-only common key must not revive an older service-specific key.
  local.setItem(COMMON_API_KEY+'.scope','shared');return readCredential({session,local});
}
export const isCredentialStorageKey=key=>key===null||[COMMON_API_KEY,COMMON_API_KEY+'.scope',LEGACY_COMMON_API_KEY,...LEGACY_API_KEYS,...LEGACY_API_KEYS.map(slot=>slot+'.scope')].includes(key);
export function credentialStatus(value){
  if(!value.key)return '공통 인증키 없음 · 이 브라우저에서 한 번 입력하면 다섯 서비스에 함께 사용합니다.';
  return `다섯 서비스 공통 키 · ${value.remember?'이 브라우저에 저장':'이 탭에 저장'}${value.invalid?' · 인증키 형식 확인 필요':''}${value.conflict?' · 탭과 브라우저의 저장값 차이 감지':''}${value.scope==='legacy'?' · 이전 저장값 사용 중, 설정 저장 시 공통 저장소로 통합':''}${value.legacyConflict?' · 이전 메뉴별 키가 다릅니다. 저장 키 보기로 공통 사용 키를 확인하세요.':''}`;
}
