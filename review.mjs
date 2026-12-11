import {mountHelperPanel} from './local-helper.mjs?v=5.1.1';
import {hasWorkspaceBackend,SERVICE_REQUIRED,loadSharedService} from './service-config.mjs?v=5.1.1';
import {mountReviewSelections} from './review-selections.mjs?v=5.1.1';
import {mountReviewReferences} from './review-reference.mjs?v=5.1.1';
import {setPrivateMask} from './private-inputs.mjs?v=5.1.1';
import {requirePortalSession} from './portal.mjs?v=5.1.1';
import {REVIEW_FIELDS,DOCUMENT_KINDS,normalizeReviewAiKey,effectiveReview,reviewStatus} from './review-core.mjs?v=5.1.1';
import {reviewRequest,saveDownload,REVIEW_TOKEN} from './review-api.mjs?v=5.1.1';
import {unlockParticipation} from './participation-api.mjs?v=5.1.1';
import {PARTICIPATION_SOURCES} from './participation-core.mjs?v=5.1.1';
import {formatAnnouncementDate} from './core.mjs?v=5.1.1';
import {DOCUMENT_ACCEPT,DOCUMENT_FORMAT_HELP,documentFormat} from './document-formats.mjs?v=5.1.1';
await requirePortalSession('participation');await loadSharedService();
const $=id=>document.getElementById(id),id=new URL(location.href).searchParams.get('project'),money=new Intl.NumberFormat('ko-KR'),AI_KEY='saman.review.ai-key.v1';
const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
let references,sourceSelections;
let snapshot,baseline,busy=false,pendingDocument='',restored=false,locked=false,aiCredential='',aiEditMode=false,aiEdited=false;
function message(text,error=false){$('review-message').textContent=text;$('review-message').classList.toggle('error',error);}
function values(){return {fields:Object.fromEntries([...Object.keys(REVIEW_FIELDS),'decision'].map(key=>[key,$('field-'+key).value])),confirmation:$('review-confirmation').value};}
const dirty=()=>!!baseline&&JSON.stringify(values())!==JSON.stringify(baseline);
function patch(){const now=values(),overrides={};for(const [key,value]of Object.entries(now.fields))if(value!==baseline.fields[key]||restored)overrides[key]=value;return {...(Object.keys(overrides).length?{overrides}:{}),...(now.confirmation!==baseline.confirmation?{confirmation:now.confirmation}:{})};}
function notify(){if(window.opener)window.opener.postMessage({type:'saman:review-updated',project:id},location.origin);}
function error(error){if(error.code==='PC_HELPER_REQUIRED')window.dispatchEvent(new CustomEvent('saman:pc-helper-required'));message(error.message,true);if(error.code==='PARTICIPATION_LOCKED'){locked=true;$('review-locked').hidden=false;$('review-editor').hidden=true;sessionStorage.removeItem(REVIEW_TOKEN);}if(error.code==='REVIEW_CONFLICT')$('review-reload').classList.add('orange');}
const reviewActions={
  save:{button:'review-save',status:'review-save-status',title:'검토 저장',pending:'저장 중…'},
  complete:{button:'review-complete',status:'review-save-status',title:'검토 완료',pending:'완료 처리 중…'},
  analyze:{button:'analyze-local',status:'review-analysis-status',title:'문서 조건 정리·회사자료 대조',pending:'문서 정리·대조 중…'},
  experience:{button:'company-experience-run',status:'company-experience-action-status',title:'실적 대조',pending:'실적 대조 중…'}
};
const feedbackTime=()=>new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date());
function actionFeedback(action,state,title,detail,{version}={}){
  const when=feedbackTime(),meta=(state==='running'?'시작':'확인')+' '+when+(Number.isInteger(version)?' · 저장 버전 '+version:'');
  const status=$(action.status);status.dataset.state=state;status.textContent=title+'\n'+detail+'\n'+meta;
  const panel=$('review-action-feedback');panel.hidden=false;panel.dataset.state=state;
  $('review-action-title').textContent=title;$('review-action-detail').textContent=detail;$('review-action-time').textContent=meta;
  $('review-action-close').hidden=state==='running';
}
function actionResult(key,result){
  const action=reviewActions[key],value=result?.snapshot||result;
  if(result?.executed===false){actionFeedback(action,'warning',action.title+' 실행 대기',result.detail||'실행 조건을 확인하세요.');return;}
  if(!value?.data)throw new Error('처리 결과를 확인하지 못했습니다. 다시 불러오기로 저장 상태를 확인하세요.');
  if(key==='save'||key==='complete'){
    if(key==='complete'&&!value.data.completedAt)throw new Error('완료 상태가 저장되지 않았습니다. 검토확인을 확인하세요.');
    actionFeedback(action,'success',key==='complete'?'검토 완료':action.title+' 완료',key==='complete'?'검토확인과 완료 상태를 저장했습니다.':'검토내용을 공통 저장소에 저장했습니다.',value);return;
  }
  const experience=value.data.companyExperience,notes=experience?.notes||[],count=experience?.count;
  const detail=[key==='analyze'?'문서 조건과 회사자료 대조 결과를 저장했습니다.':'등록한 회사실적과 공고 조건을 대조하고 결과를 저장했습니다.',Number.isInteger(count)?'조건 일치 실적 후보 '+count+'건':'실적 집계 대기 · 아래 사유를 확인하세요.',...(!Number.isInteger(count)?notes:[])].join('\n');
  actionFeedback(action,Number.isInteger(count)?'success':'warning',action.title+' 실행 완료'+(!Number.isInteger(count)?' · 집계 대기':''),detail,value);
}
async function task(work,key){
  if(busy)return;busy=true;const action=reviewActions[key],button=action?$(action.button):null,label=button?.textContent;
  if(action){button.textContent=action.pending;button.setAttribute('aria-busy','true');actionFeedback(action,'running',action.title+' 진행 중','처리하고 있습니다. 잠시 기다려 주세요.');}
  controls();try{const result=await work();if(action)actionResult(key,result);}
  catch(e){error(e);if(action){const uncertain=/서버에 연결하지 못|응답을 읽지 못|처리 결과를 확인하지 못|시간이 초과/.test(e.message);actionFeedback(action,uncertain?'warning':'error',action.title+(uncertain?' 결과 확인 필요':' 실패'),e.message);}}
  finally{if(button){button.textContent=label;button.removeAttribute('aria-busy');}busy=false;controls();}
}
$('review-action-close').addEventListener('click',()=>{$('review-action-feedback').hidden=true;});
function controls(){for(const element of document.querySelectorAll('#review-editor button,#review-editor input,#review-editor select,#review-editor textarea'))element.disabled=busy;for(const zone of document.querySelectorAll('[data-drop-kind],[data-company-file-kind]')){const disabled=busy||locked||!snapshot;zone.classList.toggle('is-disabled',disabled);zone.setAttribute('aria-disabled',String(disabled));if(disabled)zone.classList.remove('is-dragging');}$('review-excel').disabled=busy||!snapshot||locked;$('review-reload').disabled=busy;}
function render(value){
  snapshot=value;restored=false;const data=value.data,fields=effectiveReview(data),row=value.project;$('review-editor').hidden=false;$('review-locked').hidden=true;locked=false;
  $('project-title').textContent=row.title;document.title=row.title+' · 수행검토결과';$('review-meta').textContent=`${PARTICIPATION_SOURCES[row.source]} · ${reviewStatus(data,value.documents.length)} · 버전 ${value.version}${data.updatedAt?' · '+formatAnnouncementDate(data.updatedAt)+' · '+data.updatedBy:''}`;
  const info=[['품명(사업명)',row.title],['배정예산액',row.budget===null?'미기재':money.format(row.budget)+' 원'],['공개·게시일시',formatAnnouncementDate(row.date)],['마감일시 / 예정월',row.source==='plans'?row.planMonth:formatAnnouncementDate(row.deadline)],['공고기관',row.announcer||'미제공'],['수요·발주기관',row.organization||'미제공'],['규격서 파일',value.documents.map(d=>d.name).join('\n')||'첨부 없음']];
  const dl=$('project-info');dl.replaceChildren();for(const [label,text]of info)dl.append(node('dt','',label),node('dd','',text||'미제공'));
  if(row.link){const dt=node('dt','','원문'),dd=node('dd'),a=node('a','','공고 원문 열기');a.href=row.link;a.target='_blank';a.rel='noopener noreferrer';dd.append(a);dl.append(dt,dd);}
  for(const [key,value]of Object.entries(fields)){$('field-'+key).value=value;if(key!=='decision')$('field-'+key).maxLength=20000;}
  $('review-confirmation').value=data.confirmation;$('review-ack').checked=false;$('completion-meta').textContent=data.completedAt?`완료 · ${data.completedBy} · ${formatAnnouncementDate(data.completedAt)}`:'검토확인 작성과 직접 확인 체크 후 완료하세요.';$('review-stale').hidden=!value.stale;
  const list=$('document-list');list.replaceChildren();for(const doc of value.documents){const li=node('li'),label=node('span','',`${DOCUMENT_KINDS[doc.kind]} · ${doc.name} · ${(doc.size/1024).toFixed(1)}KB · ${doc.status==='ready'?money.format(doc.characters)+'자 읽음':doc.error||'본문 확인 필요'}`);li.append(label);for(const [action,title]of [['text','본문 확인'],['download','다운로드'],['delete','삭제']]){const button=node('button','button quiet',title);button.type='button';button.addEventListener('click',()=>documentAction(doc,action));li.append(button);}list.append(li);}
  $('analysis-meta').textContent=data.analysis?`${data.analysis.engine==='local'?'문서 조건 정리(로컬)':'AI 검토 초안 · '+data.analysis.model} · ${formatAnnouncementDate(data.analysis.at)}`:'문서의 조건과 원문 근거를 찾습니다.';
  $('analysis-comparison-preview').textContent=data.analysis?.comparison?.text||'문서 조건 정리 후 표시됩니다.';$('review-condition-history').textContent=(data.conditionHistory||[]).map(h=>h.by+' · '+formatAnnouncementDate(h.at)+'\n'+Object.entries(h.fields).map(([key,value])=>(REVIEW_FIELDS[key]||key)+': '+value).join('\n')).join('\n\n')||'이전 작성 이력이 없습니다.';
  $('analysis-warnings').replaceChildren(...(data.analysis?.warnings||[]).map(text=>node('li','',text)));
  const evidence=$('analysis-evidence');evidence.replaceChildren();for(const e of data.analysis?.evidence||[]){const section=node('section');section.append(node('h3','',`${REVIEW_FIELDS[e.field]||'근거'} · ${e.documentName} · ${e.label}`),node('blockquote','',e.quote));evidence.append(section);}if(!evidence.children.length)evidence.append(node('p','help','문서를 올리고 문서 조건 정리를 누르면 근거가 표시됩니다.'));
  if(value.aiConfigured)$('ai-key').placeholder='입력하지 않으면 시험 서버에 연결한 AI 키 사용';baseline=values();references?.render(value);sourceSelections?.render(value);$('review-reload').classList.remove('orange');controls();
}
async function load(){if(!hasWorkspaceBackend()){$('review-service-needed').hidden=false;$('review-editor').hidden=true;$('review-locked').hidden=true;message(SERVICE_REQUIRED);return;}if(!id||!/^[a-f0-9-]{36}$/i.test(id))throw new Error('참여검토 목록에서 용역을 선택하세요.');render(await reviewRequest(id));await references.load();await references.ensureComparison();message('공통 검토내용과 등록 파일을 불러왔습니다.');}
async function save(complete=false){if(complete&&sourceSelections?.dirty())throw new Error('선택 구간을 바꿨습니다. 문서 조건 정리를 다시 실행하세요.');if(complete&&references?.criteriaDirty())throw new Error('수정한 실적 조건을 먼저 집계·저장하거나 다시 불러오세요.');if(!snapshot)throw new Error('검토내용을 먼저 불러오세요.');const body={version:snapshot.version,patch:patch(),...(complete?{acknowledge:$('review-ack').checked}:{})};const value=await reviewRequest(id+(complete?'/complete':''),{method:complete?'POST':'PATCH',body});render(value);notify();message(complete?'검토확인을 저장하고 완료했습니다.':'검토내용을 공통 저장소에 저장했습니다.');return value;}
async function saveChanges(){if(dirty()||restored)await save();}
function validateFile(file){if(!documentFormat(file.name))throw new Error(DOCUMENT_FORMAT_HELP+' 파일을 올려주세요.');if(!file.size||file.size>20*1024*1024)throw new Error('첨부파일은 0바이트보다 크고 20MB 이하로 올려주세요.');}
async function upload(file,kind){validateFile(file);await saveChanges();const value=await reviewRequest(id+'/documents?kind='+kind+'&version='+snapshot.version,{method:'POST',file,name:file.name});render(value);notify();message(value.duplicate?'이미 첨부한 동일한 문서입니다.':'문서를 첨부했습니다. 문서 조건 정리를 눌러 주세요.');return value;}
function documentAction(doc,action){if(action==='delete'){pendingDocument=doc.id;$('delete-document-name').textContent=doc.name+' 파일을 공통 자료에서 삭제할까요?';$('delete-document-dialog').showModal();return;}void task(async()=>{if(action==='download'){saveDownload(await reviewRequest(id+'/documents/'+doc.id,{download:true}),doc.name);return;}const result=await reviewRequest(id+'/documents/'+doc.id+'/text');$('document-text-title').textContent=doc.name;$('document-text-content').textContent=result.error||result.sections.map(s=>'['+s.label+(s.method==='ocr'?' · OCR '+s.confidence+'%'+(s.confidence<60?' · 인식률 낮음':''):'')+']\n'+s.text).join('\n\n');$('document-text-dialog').showModal();});}
function receiveFiles(files,kind){
  const selected=Array.from(files||[]);if(!selected.length)return;
  if(busy){message('파일을 첨부하거나 검토를 처리하는 중입니다. 완료된 후 다시 놓아주세요.',true);return;}
  if(locked||!snapshot){message('참여검토 잠금을 해제하고 검토내용을 불러온 뒤 첨부하세요.',true);return;}
  void task(async()=>{
    for(const file of selected)validateFile(file);if(selected.length>10)throw new Error('용역별 첨부파일은 최대 10개입니다.');let added=0,duplicates=0;
    try{for(const [index,file]of selected.entries()){message(`${DOCUMENT_KINDS[kind]} ${index+1}/${selected.length} 첨부 중 · ${file.name}`);const value=await upload(file,kind);value.duplicate?duplicates++:added++;}}
    catch(e){if(added)e.message=`${added}개는 첨부했습니다. 나머지 파일은 목록을 확인한 뒤 다시 추가하세요. ${e.message}`;throw e;}
    await references.ensureComparison();const unreadable=snapshot.documents.filter(doc=>doc.status!=='ready').length;message(`${DOCUMENT_KINDS[kind]} ${added}개 첨부 완료${duplicates?' · 동일 문서 '+duplicates+'개 제외':''}${unreadable?' · 본문 확인이 필요한 문서 '+unreadable+'개가 있습니다.':' · 문서 조건 정리를 눌러 주세요.'}`,!!unreadable);
  });
}
const fileDrag=event=>Array.from(event.dataTransfer?.types||[]).includes('Files')||!!event.dataTransfer?.files?.length;
for(const input of document.querySelectorAll('#document-inputs input')){input.accept=DOCUMENT_ACCEPT;input.addEventListener('change',()=>{receiveFiles(input.files,input.dataset.kind);input.value='';});}
for(const zone of document.querySelectorAll('[data-drop-kind]')){
  let depth=0;const clear=()=>{depth=0;zone.classList.remove('is-dragging');};
  zone.addEventListener('dragenter',event=>{if(!fileDrag(event))return;event.preventDefault();event.stopPropagation();depth++;if(!busy&&!locked&&snapshot)zone.classList.add('is-dragging');});
  zone.addEventListener('dragover',event=>{if(!fileDrag(event))return;event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect=busy||locked||!snapshot?'none':'copy';});
  zone.addEventListener('dragleave',()=>{depth=Math.max(0,depth-1);if(!depth)clear();});
  zone.addEventListener('drop',event=>{if(!fileDrag(event))return;event.preventDefault();event.stopPropagation();clear();receiveFiles(event.dataTransfer.files,zone.dataset.dropKind);});window.addEventListener('dragend',clear);
}
window.addEventListener('dragover',event=>{if(fileDrag(event)){event.preventDefault();event.dataTransfer.dropEffect='none';}});
window.addEventListener('drop',event=>{if(fileDrag(event)){event.preventDefault();message('파일을 과업지시서·제안요청서·공고서 중 해당하는 칸에 놓아주세요.',true);}});
$('paste-add').addEventListener('click',()=>void task(async()=>{const text=$('paste-text').value.trim();if(text.length<20)throw new Error('본문을 20자 이상 입력하세요.');const name=($('paste-name').value.trim()||DOCUMENT_KINDS[$('paste-kind').value]+' 본문').replace(/\.txt$/i,'')+'.txt';await upload(new File([text],name,{type:'text/plain'}),$('paste-kind').value);$('paste-text').value='';$('paste-name').value='';}));
async function compare({automatic=false}={}){await saveChanges();message('공고 조건과 등록한 회사실적을 대조하고 있습니다.');render(await reviewRequest(id+'/analyze-local',{method:'POST',body:{version:snapshot.version,selections:sourceSelections.value(),useLatestReferences:true,refreshFields:false}}));notify();message('회사자료 대조를 저장했습니다. 아래 조건 일치 후보와 확인할 사항을 확인하세요.');}
for(const kind of ['local','ai'])$('analyze-'+kind).addEventListener('click',()=>void task(async()=>{await saveChanges();message(kind==='local'?'문서에서 조건과 원문 근거를 찾고 있습니다.':'AI 검토 초안을 작성하고 있습니다.');if(kind==='ai')rememberKey();const value=await reviewRequest(id+'/analyze-'+kind,{method:'POST',body:{version:snapshot.version,...(kind==='ai'?{apiKey:aiCredential,model:$('ai-model').value.trim()}:{selections:sourceSelections.value(),useLatestReferences:$('review-latest-references').checked,refreshFields:$('review-refresh-fields').checked})}});render(value);notify();message('검토 초안을 정리했습니다. 원문 근거와 확인할 사항을 읽고 검토확인을 작성하세요.');return value;},kind==='local'?'analyze':undefined));
$('review-save').addEventListener('click',()=>void task(()=>save(),'save'));$('review-complete').addEventListener('click',()=>void task(()=>save(true),'complete'));
$('review-reload').addEventListener('click',()=>{if(hasUnsaved())$('reload-dialog').showModal();else void task(load);});$('reload-cancel').addEventListener('click',()=>$('reload-dialog').close());$('reload-confirm').addEventListener('click',()=>{$('reload-dialog').close();references.reset();sourceSelections.reset();void task(load);});
$('review-excel').addEventListener('click',()=>void task(async()=>{await saveChanges();message('용역별 검토표를 엑셀로 작성합니다.');saveDownload(await reviewRequest('export',{method:'POST',body:{ids:[id]},download:true}),'수행검토결과_'+snapshot.project.title.replace(/[<>:"/\\|?*]/g,'_').slice(0,80)+'.xlsx');message('총괄표와 월별 검토표를 엑셀로 저장했습니다.');}));
$('document-text-close').addEventListener('click',()=>$('document-text-dialog').close());$('delete-document-cancel').addEventListener('click',()=>$('delete-document-dialog').close());$('delete-document-confirm').addEventListener('click',()=>{$('delete-document-dialog').close();void task(async()=>{await saveChanges();render(await reviewRequest(id+'/documents/'+pendingDocument,{method:'DELETE',body:{version:snapshot.version}}));pendingDocument='';notify();message('첨부파일을 삭제했습니다.');});});
$('restore-analysis').addEventListener('click',()=>{if(!snapshot?.data.analysis)return message('먼저 문서 조건 정리를 실행하세요.',true);const draft=snapshot.data.analysis;for(const key of Object.keys(REVIEW_FIELDS))if(key!=='jointVenture')$('field-'+key).value=draft.fields[key]||'';$('field-decision').value=draft.decision;restored=true;message('분석 초안으로 되돌렸습니다. 저장하면 반영됩니다. 공동도급은 유지됩니다.');});
function rememberKey(){const next=aiEditMode&&aiEdited?normalizeReviewAiKey($('ai-key').value):aiCredential;aiCredential=next;try{if($('ai-remember').checked&&next)localStorage.setItem(AI_KEY,next);else localStorage.removeItem(AI_KEY);}catch{message('브라우저에 AI 키를 저장하지 못했습니다. 현재 창에서만 사용합니다.',true);}}
function resetAiInput(){aiEditMode=false;aiEdited=false;$('ai-key').value='';$('ai-key').readOnly=true;setPrivateMask($('ai-key'));$('ai-edit-key').textContent='AI 키 변경';$('ai-key').placeholder=aiCredential?'저장된 AI 키 사용 중 · 변경할 때만 입력':'AI 키 변경을 눌러 입력하세요.';}
$('ai-edit-key').addEventListener('click',()=>{if(aiEditMode)return resetAiInput();aiEditMode=true;aiEdited=false;$('ai-key').value='';$('ai-key').readOnly=false;setPrivateMask($('ai-key'));$('ai-edit-key').textContent='변경 취소';$('ai-key').focus();});
$('ai-key').addEventListener('input',()=>{if(aiEditMode)aiEdited=true;});
$('ai-remember').addEventListener('change',()=>{try{rememberKey();}catch(e){message(e.message,true);}});
$('ai-forget').addEventListener('click',()=>{try{localStorage.removeItem(AI_KEY);}catch{}aiCredential='';resetAiInput();$('ai-remember').checked=false;message('저장한 AI 키를 삭제했습니다.');});
$('review-unlock-form').addEventListener('submit',event=>{event.preventDefault();const button=$('review-unlock-form').querySelector('button');button.disabled=true;void task(async()=>{try{const grant=await unlockParticipation($('review-unlock-code').value);sessionStorage.setItem(REVIEW_TOKEN,grant.token);const current=await reviewRequest(id);locked=false;$('review-locked').hidden=true;if(snapshot&&dirty()){$('review-editor').hidden=false;message(current.version===snapshot.version?'잠금을 해제했습니다. 작성 중인 입력을 유지합니다.':'잠금을 해제했습니다. 다른 사용자의 수정이 있으니 현재 입력을 확인한 후 다시 불러오세요.',current.version!==snapshot.version);}else{render(current);await references.load();await references.ensureComparison();message('잠금을 해제하고 등록한 회사파일과 실적 대조 결과를 불러왔습니다.');}}finally{$('review-unlock-code').value='';button.disabled=false;}});});
try{const saved=localStorage.getItem(AI_KEY);if(saved){aiCredential=saved;$('ai-remember').checked=true;}}catch{}resetAiInput();
window.addEventListener('beforeunload',event=>{if(hasUnsaved()){event.preventDefault();event.returnValue='';}});
setInterval(()=>{if(busy||document.hidden||!snapshot||locked)return;void reviewRequest(id).then(value=>{if(value.version===snapshot.version)return;if(hasUnsaved())message('다른 사용자가 검토를 수정했습니다. 현재 입력은 유지됩니다. 다시 불러와 확인하세요.',true);else{render(value);message('다른 사용자의 변경내용을 반영했습니다.');}}).catch(error);},10000);
references=mountReviewReferences({run:task,saveChanges,getSnapshot:()=>snapshot,renderSnapshot:render,notify,message,compare});
sourceSelections=mountReviewSelections({run:task,getSnapshot:()=>snapshot,message});
mountHelperPanel($('review-editor'));window.addEventListener('saman:pc-helper-ready',()=>{if(!busy&&snapshot)void task(()=>references.ensureComparison());});
const hasUnsaved=()=>dirty()||references.dirty()||sourceSelections.dirty();
await task(load);
