import {verifyAccessCode} from './portal-core.mjs?v=5.0.0';
import {UserError,noticeText,noticeSearchText,detailUrl} from './core.mjs?v=5.0.0';
import {bidDetailUrl} from './bids.mjs?v=5.0.0';
import {planDetailUrl} from './plans.mjs?v=5.0.0';
const ACCESS={"salt": "aChGA4UUbJP4E9UYA6EGkg==", "iterations": 100000, "verifier": "E+UzHRkLzdDLQZ/Niy7gb9PjBUT/HDTbw9k+ss8sw04="};
export const verifyParticipationCode=async code=>!!await verifyAccessCode(code,ACCESS);
export const PARTICIPATION_SOURCES=Object.freeze({prespec:'사전규격',bids:'입찰공고',plans:'발주계획'});
export const participationTitleKey=noticeSearchText;
export function participationDuplicateKey(source,title){
  if(!Object.hasOwn(PARTICIPATION_SOURCES,source)||!participationTitleKey(title))throw new UserError('참여검토 사업의 구분과 사업명을 확인하세요.');
  return JSON.stringify([source,participationTitleKey(title)]);
}
export function participationCandidate(record,source){
  if(!Object.hasOwn(PARTICIPATION_SOURCES,source)||!record||typeof record!=='object')throw new UserError('참여검토로 보낼 사업의 출처를 확인하세요.');
  const title=noticeText(record.title);if(!participationTitleKey(title))throw new UserError('사업명이 없는 항목은 추가할 수 없습니다.');
  const budget=record.budget??null;if(budget!==null&&(!Number.isSafeInteger(budget)||budget<0||budget>1e15))throw new UserError('사업 예산금액을 확인하세요.');
  const date=value=>typeof value==='string'&&value.length<=64&&Number.isFinite(Date.parse(value))?value:'';
  return {source,sourceId:noticeText(record.id||record.sourceId),title,organization:noticeText(record.organization),announcer:noticeText(record.announcer),number:noticeText(record.number),category:noticeText(record.category),budget,date:date(record.date),deadline:date(record.deadline),planMonth:/^\d{4}-(0[1-9]|1[012])$/.test(record.planMonth||'')?record.planMonth:'',method:noticeText(record.method),...(source==='plans'?{planProvider:['lh','kwater'].includes(record.planProvider)?record.planProvider:'g2b',officialNumber:record.officialNumber!==false,kindCode:/^\d{2}$/.test(record.kindCode||'')?record.kindCode:'20'}:{}),link:source==='bids'?bidDetailUrl(record):source==='plans'?planDetailUrl(record):detailUrl(noticeText(record.number))};
}
