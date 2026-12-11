import {EMPTY_REVIEW_CONDITION} from '../review-core.mjs';
import {ReviewError} from './review-store.mjs';
const flat=s=>String(s||'').replace(/\s+/g,' ').trim();
const title={qualifications:/(?:입찰|제안|공모|응모|신청)?\s*(?:참가|참여|신청)\s*자격/,similarServices:/유사\s*(?:용역|실적)|(?:사업\s*)?수행\s*실적|용역\s*실적|실적\s*(?:인정|평가|조건)/,previousWork:/전차\s*(?:용역|사업|수행)/};
const majorWords='입찰|참가|참여|제안|제출|유사|수행실적|사업수행|평가|계약|공동|낙찰|과업|기술|사업책임|분야별|분야책임|보증|기타|문의';
const stripMarker=s=>s.replace(/^\s*(?:(?:\d+(?:\.\d+)*[.．)）]|[가-하][.．)）]|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+[.．]?)\s*)/,'');
const stopHeading=s=>/^(?:입찰\s*(?:등록|보증|무효|일시|방식|방법)|제안서\s*(?:제출|접수|작성|평가)|제출\s*(?:서류|방법|기한)|가격\s*제안|낙찰|계약\s*(?:방법|체결|조건|절차)|평가\s*(?:방법|일정|절차)|추진\s*일정|사업\s*개요|과업\s*(?:개요|내용|범위|일정)|기타\s*사항|문의처)/.test(stripMarker(s));
const headingRank=s=>/^\s*[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+[.．\s]/.test(s)?0:/^\s*\d+(?:\.\d+)*[.．](?!\d)/.test(s)?1:/^\s*[가-하][.．)]/.test(s)?2:/^\s*\d+[)）]/.test(s)?3:null;
export function reviewUnits(text){
  const cuts=new Set([0,text.length]);for(const m of text.matchAll(/[\r\n\u000b\u2028]+/g)){cuts.add(m.index);cuts.add(m.index+m[0].length);}
  for(const m of text.matchAll(new RegExp('(?:\\d{1,2}[.．)）]\\s*|[가-하][.．)）]\\s*)(?=(?:'+majorWords+'))','g')))cuts.add(m.index);
  for(const m of text.matchAll(/다[.]\s+(?=[가-힣0-9○ㅇ□■※-])/g))cuts.add(m.index+m[0].length);
  const points=[...cuts].sort((a,b)=>a-b),units=[];for(let i=0;i<points.length-1;i++){let start=points[i],end=points[i+1];while(start<end&&/\s/.test(text[start]))start++;while(end>start&&/\s/.test(text[end-1]))end--;if(start<end)units.push({start,end,text:text.slice(start,end)});}return units;
}
function compact(text){return text.replace(/[\uF09F\uF0A7\uF09E\uF076\uF0B7]/g,'·').replace(/[\t ]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();}
function disciplines(text){const found=[];const patterns=[['도로·공항',/도로\s*[·ㆍ・/·,및과]*\s*공항|도로공항/],['조경',/조경/],['도시계획',/도시\s*계획/],['도시',/도시(?!\s*계획)/],['교통',/교통/],['수자원개발',/수자원\s*개발/],['수자원',/수자원(?!\s*개발)/],['토질·지질',/토질\s*[·ㆍ/및]*\s*지질/],['토목구조',/토목\s*구조/],['상하수도',/상\s*[·ㆍ/]*\s*하수도/],['환경',/환경/],['건축',/건축/]];for(const [name,re]of patterns)if(re.test(text))found.push(name);return [...new Set(found)].map(v=>v+'분야');}
const roleRe=()=>/분야\s*(?:별\s*)?책임\s*(?:기술[인자]|연구[원자]|자)?|분\s*책|사업\s*(?:총괄\s*)?책임\s*(?:기술[인자]|연구[원자]|자)?|총괄\s*책임\s*(?:기술[인자]|연구[원자]|자)?|책임\s*연구원|사\s*책/g;
export function validateLocalSelections(value,documents){
  if(value===undefined)return [];if(!Array.isArray(value)||value.length>20)throw new ReviewError('직접 선택 구간은 최대 20개입니다.');let total=0;const perField={};
  return value.map(item=>{const doc=documents.find(d=>d.id===item.documentId&&d.status==='ready'),section=doc?.sections.find(s=>s.id===item.sectionId);if(!['qualifications','similarServices','sachek','bunchaek','previousWork'].includes(item.field)||!section||!Number.isInteger(item.start)||!Number.isInteger(item.end)||item.start<0||item.end<=item.start||item.end>section.text.length||item.end-item.start>6000)throw new ReviewError('선택한 문서 구간을 다시 확인하세요. 구간별 최대 6,000자입니다.');total+=item.end-item.start;perField[item.field]=(perField[item.field]||0)+item.end-item.start;if(total>24000||perField[item.field]>18000)throw new ReviewError('선택 구간은 합계 24,000자·같은 항목 18,000자 이내입니다.');return {field:item.field,documentId:item.documentId,sectionId:item.sectionId,start:item.start,end:item.end};});
}
export function koreanAmount(value){
  let s=String(value).replace(/[\s,원]/g,'');if(!/[억만천백십]/.test(s))return /^\d+(?:\.\d+)?$/.test(s)?Number(s):null;
  function small(x){let sum=0,pos=0;for(const m of x.matchAll(/(\d+(?:\.\d+)?)(천|백|십)?/g)){sum+=Number(m[1])*({천:1000,백:100,십:10}[m[2]]||1);pos=m.index+m[0].length;}return pos===x.length?sum:null;}
  let amount=0;for(const [unit,factor]of [['억',100000000],['만',10000]]){const at=s.indexOf(unit);if(at>=0){const n=small(s.slice(0,at));if(n===null)return null;amount+=n*factor;s=s.slice(at+1);}}const tail=s?small(s):0;return tail===null?null:amount+tail;
}
export function experienceRule(text){
  const s=flat(text)===EMPTY_REVIEW_CONDITION?'':flat(text),years=s.match(/최근\s*(\d+)\s*년/),months=s.match(/최근\s*(\d+)\s*개월/),amount=[...s.matchAll(/(\d[\d,]*(?:\.\d+)?(?:\s*[억천백십만]\s*\d*)*)\s*원\s*이상/g)].map(m=>koreanAmount(m[1])).filter(v=>v!==null),required=s.match(/(\d+)\s*건\s*이상/),topics=[];
  for(const topic of ['관광','정원','공원','경관','도시재생','산림','도로','교통','수자원'])if(new RegExp(topic+'\\s*(?:관련|분야)').test(s))topics.push(topic);
  const examples=[];for(const m of s.matchAll(/[（(]([^()（）]{5,600})[)）]/g)){if(!/계획|구상|조사|설계|진흥|활성화/.test(m[1])||/업종코드|조문|증빙/.test(m[1]))continue;for(const word of m[1].split(/[,，、·]|\s+또는\s+/)){const v=word.replace(/\s*등\s*$/,'').trim();if(v.length>=2&&v.length<=60)examples.push(v);}}
  if(!topics.length&&!examples.length)for(const word of ['관광','지방정원','국가정원','정원','근린공원','공원','경관계획','산림','수자원'])if(s.includes(word)){examples.push(word);break;}
  const reason=[];if(amount.length>1&&new Set(amount).size>1)reason.push('서로 다른 최소 금액이 있어 적용 조건 확인 필요');if(/계약일|착수일/.test(s)&&!/준공|완료|이행/.test(s))reason.push('준공일 외의 날짜 기준으로 엑셀 증빙 확인 필요');if(/학술/.test(s))reason.push('학술용역 분류 증빙 확인 필요');if(/단일\s*계약/.test(s))reason.push('단일계약 증빙 확인 필요');if(/부가세\s*(?:제외|별도)|공동.*지분|지분.*금액/.test(s))reason.push('금액의 부가세·지분 기준 확인 필요');
  return {years:years?Number(years[1]):null,months:months?Number(months[1]):null,minAmount:amount.length===1?amount[0]:amount.every(v=>v===amount[0])?amount[0]??null:null,amountBasis:/지분\s*(?:계약\s*)?금액/.test(s)?'share':'total',required:required?Number(required[1]):null,publicOnly:/정부기관|국가기관|지방자치단체|공기업|공공기관|투자기관/.test(s)&&!/민간.*포함/.test(s),singleContract:/단일\s*계약/.test(s),topics,keywords:[...new Set(examples)].slice(0,20),uncertainties:reason,raw:s};
}
function substantiveExperience(section){
  const text=section.text,units=reviewUnits(text),found=[];
  for(const match of text.matchAll(/최근\s*\d+\s*(?:년|개월)|유사\s*(?:용역|실적)\s*(?:은|의\s*범위|인정\s*범위)/g)){
    if(/^최근\s*\d+\s*(?:년|개월)간?\s*(?:해당|최근\s*연도순)/.test(text.slice(match.index,match.index+70)))continue;
    let start=match.index,end=Math.min(text.length,start+1800);const nextHeading=units.find(u=>u.start>start&&(stopHeading(u.text)||/^\s*(?:【?\s*별지|별표|구\s*분$|연\s*도$|용\s*역\s*명$|용역개요|계약금액$|발주처$|비고$|신청인$|경영상태|참여연구진|조직\s*및)/.test(u.text)||headingRank(u.text)!==null&&headingRank(u.text)<=1||roleRe().test(u.text)));if(nextHeading)end=Math.min(end,nextHeading.start);
    let candidate=text.slice(start,end);const terminal=candidate.match(/(?:이행|수행|준공|완료)\s*건수|총\s*계약\s*금액/);if(terminal)end=start+terminal.index+terminal[0].length;
    else {const lineEnd=text.indexOf('\n',start);if(lineEnd>start&&lineEnd<end&&text.slice(start,lineEnd).length>100)end=lineEnd;}
    candidate=text.slice(start,end).trim();const rule=experienceRule(candidate);if(rule.minAmount===null||(!rule.keywords.length&&!rule.topics.length)||candidate.length>1800)continue;
    const key=JSON.stringify([rule.years,rule.months,rule.minAmount,rule.topics,rule.keywords]);const old=found.find(v=>v.key===key);if(old){if(/이행\s*건수/.test(candidate)&&!/이행\s*건수/.test(old.text))Object.assign(old,{start,end,text:candidate});continue;}found.push({key,start,end,text:candidate});
  }return found.slice(0,4);
}
export function analyzeLocalConditions(documents,profile,{selections}={}){
  const valid=documents.filter(d=>d.status==='ready');if(!valid.length)throw new ReviewError('읽을 수 있는 공고서·과업지시서·제안요청서를 먼저 올리세요.');
  const selected=validateLocalSelections(selections,documents),autoSkipped=valid.reduce((sum,d)=>sum+d.sections.reduce((n,s)=>n+s.text.length,0),0)>200000;if(autoSkipped&&!selected.length)throw new ReviewError('문서가 20만 자를 넘습니다. 문서 구간 직접 선택으로 필요한 부분을 지정하세요.');
  const evidence=[],warnings=[],fields={sachek:'',bunchaek:'',qualifications:'',similarServices:'',previousWork:''},limited=new Set();
  const add=(field,doc,section,start,end,manual=false)=>{let quote=section.text.slice(start,end).trim();if(quote.length<2)return;if(quote.length>6000){limited.add(field);return;}if(evidence.some(e=>e.field===field&&flat(e.quote)===flat(quote)))return;if(evidence.filter(e=>e.field===field).length>=6){limited.add(field);return;}evidence.push({field,documentId:doc.id,documentName:doc.name,sectionId:section.id,label:section.label,quote,start,end,manual});};
  for(const doc of (autoSkipped?[]:[...valid]).sort((a,b)=>({notice:0,rfp:1,task:2}[a.kind]??3)-({notice:0,rfp:1,task:2}[b.kind]??3)))for(const section of doc.sections){
    const units=reviewUnits(section.text);
    for(const [field,pattern]of Object.entries(title))for(let i=0;i<units.length;i++){
      const line=units[i];if(!pattern.test(line.text)||/\.{4,}|…{2,}/.test(line.text)||stopHeading(line.text))continue;
      // A cross-reference inside another sentence does not open a whole new section.
      const heading=stripMarker(line.text).replace(/^[○ㅇ□■●◦※\s|\[\]():：-]+/,''),match=heading.match(pattern);if(!match||match.index!==0||/^(?:을|를|에|이|가|은|는|등록|제한|규정)/.test(heading.slice(match[0].length).trim()))continue;let end=line.end;const rank=headingRank(line.text);
      for(let j=i+1;j<Math.min(units.length,i+45);j++){const next=units[j],nextRank=headingRank(next.text),legalChild=field==='qualifications'&&/법|등록|학술|연구용역|엔지니어링|기술사|건설\s*부문|정부출연/.test(next.text.slice(0,250))&&!stopHeading(next.text);if((rank!==null&&nextRank!==null&&nextRank<=rank&&!legalChild)||stopHeading(next.text)||Object.entries(title).some(([key,p])=>key!==field&&p.test(next.text)&&next.text.search(p)<20)||roleRe().test(next.text))break;if(next.end-line.start>6000){limited.add(field);break;}end=next.end;}
      add(field,doc,section,line.start,end);
    }
    // Isolated legal/experience sentences still produce a bounded excerpt when headings were lost.
    if(!evidence.some(e=>e.field==='qualifications'&&e.documentId===doc.id))for(const unit of units)if(/학술\s*[·ㆍ\s]*연구용역|엔지니어링산업\s*진흥법|기술사법|정부출연연구기관/.test(unit.text)&&unit.text.length<=3000)add('qualifications',doc,section,unit.start,unit.end);
    if(!evidence.some(e=>e.field==='similarServices'&&e.documentId===doc.id))for(const unit of units)if(/최근\s*\d+\s*(?:년|개월)|단일\s*계약/.test(unit.text)&&/실적|용역|이행\s*건수/.test(unit.text)&&unit.text.length<=3000)add('similarServices',doc,section,unit.start,unit.end);
    const definitions=substantiveExperience(section);if(definitions.length){for(let n=evidence.length-1;n>=0;n--)if(evidence[n].field==='similarServices'&&evidence[n].documentId===doc.id&&evidence[n].sectionId===section.id)evidence.splice(n,1);for(const part of definitions)add('similarServices',doc,section,part.start,part.end);limited.delete('similarServices');}
    for(let i=0;i<units.length;i++){
      const unit=units[i],roles=[...unit.text.matchAll(roleRe())];for(let j=0;j<roles.length;j++){
        const m=roles[j],field=/분야|분\s*책/.test(m[0])?'bunchaek':'sachek';let start=unit.start+m.index,end=j+1<roles.length?unit.start+roles[j+1].index:unit.end;
        if(j===0&&!disciplines(section.text.slice(start,end)).length&&disciplines(unit.text.slice(Math.max(0,m.index-35),m.index)).length)start=unit.start+Math.max(0,m.index-35);
        if(!disciplines(section.text.slice(start,end)).length&&roles.length===1)for(let n=i+1;n<Math.min(units.length,i+3);n++){if(stopHeading(units[n].text)||roleRe().test(units[n].text)||Object.values(title).some(p=>p.test(units[n].text)))break;if(units[n].end-start>800)break;end=units[n].end;if(disciplines(section.text.slice(start,end)).length)break;}
        const quote=section.text.slice(start,end);if(field==='bunchaek'&&!disciplines(quote).length&&/표를?\s*추가|서식|이력사항|작성할\s*수/.test(quote))continue;
        if(end-start<=1500)add(field,doc,section,start,end);
      }
    }
  }
  for(const field of [...new Set(selected.map(s=>s.field))]){for(let i=evidence.length-1;i>=0;i--)if(evidence[i].field===field)evidence.splice(i,1);for(const s of selected.filter(s=>s.field===field)){const doc=documents.find(d=>d.id===s.documentId),section=doc.sections.find(v=>v.id===s.sectionId);add(field,doc,section,s.start,s.end,true);}}
  for(const field of ['qualifications','similarServices','previousWork']){const snippets=evidence.filter(e=>e.field===field),parts=[];let size=0;for(const e of snippets){const text=compact(e.quote);if(size+text.length+2>18000){limited.add(field);break;}parts.push(text);size+=text.length+2;}fields[field]=parts.join('\n\n');}
  for(const field of ['sachek','bunchaek']){const found=evidence.filter(e=>e.field===field),names=[...new Set(found.flatMap(e=>disciplines(e.quote)))];fields[field]=names.length?names.join(found.some(e=>/또는|중\s*1|택\s*1/.test(e.quote))?' 또는 ':', '):!autoSkipped&&!limited.has(field)&&documents.every(d=>d.status==='ready')?EMPTY_REVIEW_CONDITION:'원문 확인 필요';}
  for(const field of limited)warnings.push(({qualifications:'참가자격',similarServices:'유사용역',sachek:'사책',bunchaek:'분책'}[field]||field)+' 구간이 길거나 여러 곳에 있습니다. 문서 구간 직접 선택으로 누락·범위를 확인하세요.');
  for(const doc of documents)if(doc.status!=='ready')warnings.push(doc.name+': 본문을 읽지 못해 정리에서 제외했습니다.');
  if(!documents.some(d=>d.kind==='notice'&&d.status==='ready'))warnings.push('공고서가 없습니다. 최신 공고서의 참가자격·정정 조건을 확인하세요.');
  if(!profile?.licenses)warnings.push('회사 등록면허 자료가 없습니다. 엔지니어링 수첩 등을 등록하세요.');
  if(!fields.qualifications)warnings.push('참가자격 조건을 찾지 못했습니다. 문서 구간을 직접 선택하세요.');
  if(!fields.similarServices)warnings.push('유사용역 조건을 찾지 못했습니다. 조건이 없다는 뜻은 아닙니다.');
  if(selected.length)warnings.push('직접 선택한 구간을 우선 사용했습니다. 다른 구간의 예외·추가 조건도 확인하세요.');
  if(autoSkipped)warnings.push('큰 문서이므로 직접 선택한 구간만 정리했습니다. 선택하지 않은 항목은 별도 확인하세요.');
  if(!autoSkipped&&documents.every(d=>d.status==='ready'))for(const field of ['qualifications','similarServices'])if(!fields[field]&&!limited.has(field))fields[field]=EMPTY_REVIEW_CONDITION;
  const rule=experienceRule(fields.similarServices),rules=evidence.filter(e=>e.field==='similarServices').map(e=>({...experienceRule(e.quote),documentName:e.documentName,sectionId:e.sectionId})).filter(r=>r.raw),signatures=new Set(rules.filter(r=>r.minAmount!==null&&(r.years!==null||r.months!==null)).map(r=>JSON.stringify([r.years,r.months,r.minAmount,r.amountBasis]))),periods=new Set([...rule.raw.matchAll(/최근\s*(\d+)\s*(년|개월)/g)].map(m=>m[1]+m[2]));
  if(signatures.size>1||periods.size>1){rule.conflicts=rules;rule.uncertainties.push('본문·별지 또는 문서 간의 기간·금액 기준이 서로 다릅니다. 적용할 원문 구간을 직접 선택하세요.');warnings.push('유사용역 조건이 상충합니다. 서로 다른 조건을 임의로 합치지 않았습니다. 본문·별지의 적용 우선순위를 확인하세요.');}
  fields.result='회사 자료 대조 대기';
  return {engine:'local',localVersion:3,decision:'needs_confirmation',fields,evidence,warnings,selections:selected,conditions:{experience:rule,incomplete:autoSkipped||limited.size>0}};
}
