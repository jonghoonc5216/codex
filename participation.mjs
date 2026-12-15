import {hasWorkspaceBackend,loadSharedService} from './service-config.mjs?v=5.2.4';
import './private-inputs.mjs?v=5.2.4';
import {requirePortalSession,trackToolUsage} from './portal.mjs?v=5.2.4';
import {PARTICIPATION_SOURCES} from './participation-core.mjs?v=5.2.4';
import {unlockParticipation,listParticipation,changeParticipation,lockParticipation} from './participation-api.mjs?v=5.2.4';
import {noticeSearchText,kstDay,formatAnnouncementDate} from './core.mjs?v=5.2.4';
import {REVIEW_DECISIONS} from './review-core.mjs?v=5.2.4';
import {REVIEW_TOKEN,reviewRequest,saveDownload} from './review-api.mjs?v=5.2.4';
import {mountSharedOwnerLaunchControl} from './shared-owner-launch.mjs?v=5.2.4';
await requirePortalSession('participation');await loadSharedService();trackToolUsage('participation');
const $=id=>document.getElementById(id),money=new Intl.NumberFormat('ko-KR'),clock=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hour12:false});
const node=(tag,cls,text)=>{const element=document.createElement(tag);if(cls)element.className=cls;if(text!==undefined)element.textContent=text;return element;};
let token='',rows=[],shown=[],selected=new Set(),filter='all',refreshBusy=false,mutationBusy=false,pendingDelete=[];const windows=new Map();
if(!hasWorkspaceBackend()){$('participation-service-needed').hidden=false;$('participation-ready').hidden=true;}
mountSharedOwnerLaunchControl($('shared-owner-control'),{onReady:()=>{$('participation-service-needed').hidden=true;$('participation-error').textContent='';$('participation-code').focus();}});
function status(message,error=false){$('review-status').textContent=message;$('review-status').classList.toggle('error',error);}
function lockView(message=''){token='';sessionStorage.removeItem(REVIEW_TOKEN);rows=[];shown=[];selected.clear();$('review-rows').replaceChildren();$('participation-access').hidden=false;$('participation-ready').hidden=true;$('participation-code').value='';$('participation-error').textContent=message;if($('review-delete-dialog').open)$('review-delete-dialog').close();}
function openReview(row){sessionStorage.setItem(REVIEW_TOKEN,token);const child=window.open('./review.html?project='+encodeURIComponent(row.id),'saman-review-'+row.id,'popup,width=1380,height=950,resizable=yes,scrollbars=yes');if(child){windows.set(row.id,child);child.focus();}else status('팝업이 차단되었습니다. 이 시험판 주소의 팝업을 허용한 뒤 수행검토결과를 다시 누르세요.',true);}
function render(){
  const source=$('review-source').value,search=noticeSearchText($('review-search').value);
  shown=rows.filter(row=>(!source||row.source===source)&&(filter==='all'||(filter==='completed'?row.review?.status==='완료':row.review?.status!=='완료'))&&(!search||[row.title,row.organization,row.number,row.addedBy].some(value=>noticeSearchText(value).includes(search))));
  const available=new Set(shown.map(row=>row.id));selected=new Set([...selected].filter(id=>available.has(id)));
  const stats=[['review-stat-total',rows.length],['review-stat-pending',rows.filter(row=>row.review?.status!=='완료').length],['review-stat-completed',rows.filter(row=>row.review?.status==='완료').length]];
  for(const [id,count]of stats)$(id).replaceChildren(document.createTextNode(money.format(count)),node('small','','건'));
  $('review-count').textContent=shown.length===rows.length?`${rows.length}건`:`${shown.length} / ${rows.length}건`;
  const fragment=document.createDocumentFragment();
  for(const row of shown){
    const tr=node('tr',(row.review?.status==='완료'?'':'row-unread')+(selected.has(row.id)?' selected':''));tr.dataset.id=row.id;tr.tabIndex=0;
    const select=node('td'),checkbox=node('input');checkbox.type='checkbox';checkbox.checked=selected.has(row.id);checkbox.setAttribute('aria-label',row.title+' 선택');checkbox.addEventListener('change',()=>{checkbox.checked?selected.add(row.id):selected.delete(row.id);render();});select.append(checkbox);
    const sourceCell=node('td');sourceCell.append(node('span','badge source-badge source-'+row.source,PARTICIPATION_SOURCES[row.source]||row.source));
    const completed=row.review?.status==='완료',decision=REVIEW_DECISIONS[row.review?.decision]||'미확인',review=node('td'),button=node('button','button review-result-button'+(completed?' review-completed':''),completed?'완료':'수행검토결과');button.type='button';button.title=completed?'완료된 수행검토결과 열기 · '+decision:'검토상태: '+(row.review?.status||'미검토');button.addEventListener('click',()=>openReview(row));review.append(button,node('small','review-state',completed?'참여 여부: '+decision:row.review?.status||'미검토'));
    const title=node('td'),link=node(row.link?'a':'span','record-title',row.title);if(row.link){link.href=row.link;link.target='_blank';link.rel='noopener noreferrer';}
    title.append(link,node('span','record-subtitle',`${row.category||'용역'} · ${row.source==='plans'?'게시':'공고'} 일시 ${formatAnnouncementDate(row.date)} / 참여검토 추가 ${formatAnnouncementDate(row.addedAt)} · ${row.addedBy}`));
    tr.append(select,sourceCell,review,title,node('td','',row.organization||'—'),node('td','numeric',row.budget===null?'미기재':money.format(row.budget)+' 원'),node('td','deadline',row.source==='plans'?(row.planMonth||'미제공'):formatAnnouncementDate(row.deadline)),node('td','number-cell',row.officialNumber===false?'기관 번호 미제공':row.number||'—'));
    tr.addEventListener('dblclick',event=>{if(!event.target.closest('a,input,button'))openReview(row);});tr.addEventListener('keydown',event=>{if(event.key==='Enter'&&event.target===tr)openReview(row);});tr.addEventListener('click',event=>{if(!event.target.closest('a,input,button')){selected.has(row.id)?selected.delete(row.id):selected.add(row.id);render();}});fragment.append(tr);
  }
  $('review-rows').replaceChildren(fragment);$('review-empty').hidden=!!shown.length;$('review-selection').textContent=selected.size?`${selected.size}건 선택됨`:'선택한 항목 없음';$('review-select-all').checked=!!shown.length&&selected.size===shown.length;$('review-select-all').indeterminate=selected.size>0&&selected.size<shown.length;
  const busy=refreshBusy||mutationBusy;$('review-refresh').disabled=busy;$('review-delete').disabled=busy||!selected.size;$('review-export').disabled=busy||!shown.length;$('review-select-all').disabled=!shown.length||busy;$('review-export').textContent=selected.size?'선택 용역 엑셀 저장':'목록 엑셀 저장';
}
async function refresh(){
  if(!token||refreshBusy)return false;const activeToken=token;refreshBusy=true;render();
  try{const result=await listParticipation(activeToken);if(token!==activeToken)return false;if(!result.unchanged){rows=result.rows;}render();$('review-stat-sync').textContent=clock.format(new Date());status(`공통 목록 ${rows.length}건 · 변경사항은 재확인을 눌러 확인하세요.`);return true;}catch(error){if(token===activeToken&&error.code==='PARTICIPATION_LOCKED')lockView(error.message);status(error.message,true);throw error;}finally{refreshBusy=false;render();}
}
async function remove(ids){if(!token||mutationBusy||!ids.length)return;mutationBusy=true;render();try{await changeParticipation(token,'delete',ids);selected.clear();await refresh();status('선택한 사업과 첨부 검토자료를 공통 목록에서 삭제했습니다.');}catch(error){if(error.code==='PARTICIPATION_LOCKED')lockView(error.message);status(error.message,true);}finally{mutationBusy=false;render();}}
$('participation-form').addEventListener('submit',async event=>{event.preventDefault();const button=event.submitter||$('participation-form').querySelector('button');button.disabled=true;$('participation-error').textContent='';try{const result=await unlockParticipation($('participation-code').value);token=result.token;sessionStorage.setItem(REVIEW_TOKEN,token);$('participation-code').value='';if(await refresh()){$('participation-access').hidden=true;$('participation-ready').hidden=false;}}catch(error){$('participation-error').textContent=error.message;$('participation-code').value='';$('participation-code').focus();}finally{button.disabled=false;}});
$('participation-lock').addEventListener('click',async()=>{const activeToken=token;lockView();if(activeToken)await lockParticipation(activeToken).catch(()=>{});$('participation-code').focus();});$('review-refresh').addEventListener('click',()=>void refresh().catch(()=>{}));
$('review-select-all').addEventListener('change',()=>{selected=$('review-select-all').checked?new Set(shown.map(row=>row.id)):new Set();render();});for(const id of ['review-source','review-search'])$(id).addEventListener(id==='review-search'?'input':'change',()=>{selected.clear();render();});
for(const button of document.querySelectorAll('[data-review-filter]'))button.addEventListener('click',()=>{filter=button.dataset.reviewFilter;selected.clear();for(const item of document.querySelectorAll('[data-review-filter]'))item.classList.toggle('active',item===button);render();});
$('review-delete').addEventListener('click',()=>{pendingDelete=[...selected];$('review-delete-message').textContent=`선택한 사업 ${pendingDelete.length}건과 첨부파일·검토내용을 공통 목록에서 삭제하시겠습니까?`;$('review-delete-dialog').showModal();});$('review-delete-cancel').addEventListener('click',()=>$('review-delete-dialog').close());$('review-delete-confirm').addEventListener('click',()=>{$('review-delete-dialog').close();void remove(pendingDelete);pendingDelete=[];});
$('review-export').addEventListener('click',async()=>{mutationBusy=true;render();try{status('총괄표와 월별 용역 검토표를 엑셀로 작성하고 있습니다.');const ids=selected.size?[...selected]:shown.map(row=>row.id);saveDownload(await reviewRequest('export',{method:'POST',body:{ids},token,download:true}),'참여검토_수행검토결과_'+kstDay()+'.xlsx');status('총괄표와 월별 검토표를 엑셀로 저장했습니다.');}catch(error){if(error.code==='PARTICIPATION_LOCKED')lockView(error.message);status(error.message,true);}finally{mutationBusy=false;render();}});
window.addEventListener('message',event=>{
  if(event.origin!==location.origin||mutationBusy||!token)return;
  if(event.source===window.parent&&event.data?.type==='saman:participation-refresh')status('추가된 사업은 재확인을 눌러 목록에 반영하세요.');
  if(event.data?.type==='saman:review-updated'&&windows.get(event.data.project)===event.source)status('검토결과가 저장되었습니다. 재확인을 눌러 완료 상태와 참여 여부를 확인하세요.');
});
window.addEventListener('pagehide',()=>{$('participation-code').value='';});
