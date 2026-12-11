import {parseKeywords,noticeSearchText,migrateConfig,validateConfig} from './core.mjs?v=5.1.2';
export const CONFIG_KEY='saman.prespec.web.v2.config';
export const PUBLIC_DATA_SERVICES=Object.freeze([
  {id:'prespec',label:'사전규격정보',url:'https://www.data.go.kr/data/15129437/openapi.do'},
  {id:'bids',label:'입찰공고',url:'https://www.data.go.kr/data/15129394/openapi.do'},
  {id:'g2b',label:'나라장터',url:'https://www.data.go.kr/data/15129462/openapi.do'},
  {id:'lh',label:'LH공사',url:'https://www.data.go.kr/data/15159013/openapi.do'},
  {id:'kwater',label:'한국수자원공사',url:'https://www.data.go.kr/data/15102588/openapi.do'}
]);
export function readPreferences(defaults,{storage=localStorage,onRecovery=()=>{}}={}){
  const raw=storage.getItem(CONFIG_KEY);let saved,recovered=false;
  try{saved=JSON.parse(raw||'null');}catch{storage.setItem(CONFIG_KEY+'.recovery.'+Date.now(),raw);saved=defaults;recovered=true;}
  const source=saved||defaults,migrated=migrateConfig(source,defaults),config=validateConfig(migrated,defaults);
  if(recovered||JSON.stringify(source)!==JSON.stringify(migrated))storage.setItem(CONFIG_KEY,JSON.stringify(config));if(recovered)onRecovery();return config;
}
export function appendKeywordItems(current,input){const existing=parseKeywords(current),seen=new Set(existing.map(noticeSearchText)),added=[],duplicates=[];for(const item of parseKeywords(input)){const key=noticeSearchText(item);if(seen.has(key)){duplicates.push(item);continue;}seen.add(key);existing.push(item);added.push(item);}return {value:existing.join(', '),added,duplicates};}
