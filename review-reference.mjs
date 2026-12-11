import {helperReady} from './local-helper.mjs?v=5.1.0';
import {reviewRequest,saveDownload} from './review-api.mjs?v=5.1.0';
import {EXPERIENCE_SCOPES,experienceSummary} from './experience-core.mjs?v=5.1.0';
import {COMPANY_DOCUMENT_KINDS} from './company-core.mjs?v=5.1.0';
import {DOCUMENT_ACCEPT,documentFormat} from './document-formats.mjs?v=5.1.0';
const $=id=>document.getElementById(id),el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
export function mountReviewReferences({run,saveChanges,getSnapshot,renderSnapshot,notify,message,compare}){
  const host=el('section',undefined,'panel reference-panel');host.innerHTML=`
  <h2>회사 기준 · 엔지니어링 수첩·신용평가·신인도 갱신</h2>
  <p class="help">(주)삼안 · 경기도 과천시</p>
  <div id="company-file-inputs" class="company-files-grid"></div>
  <p id="reference-current" class="help" role="status">등록한 회사 파일을 불러옵니다.</p>
  <section class="company-experience-panel"><h3>회사실적 / 유사용역 대조 결과</h3><div class="reference-actions"><button id="company-experience-run" class="button primary" aria-describedby="company-experience-action-status" type="button">실적 대조 실행</button><button id="company-experience-conditions" class="button quiet" type="button">유사용역 조건 확인</button><span id="company-experience-status" class="help" role="status"></span></div><p id="company-experience-action-status" class="action-status"></p><pre id="company-experience-auto" class="reference-preview">회사실적 엑셀과 공고서·제안요청서를 등록하면 조건을 찾아 자동 대조합니다.</pre></section>
  <details><summary>유사용역·사책·분책 실적 검토 <span class="help">팀원 프로그램 집계 방식 · 조건 직접 입력</span></summary>
    <p class="help">문서 조건 정리의 자동 대조 결과는 위에서 확인합니다. 별도의 기술자별 실적 검토와 조건 보정이 필요할 때 아래 직접 입력 기능을 사용하세요. 한 행의 쉼표 키워드는 OR, 같은 구분의 여러 조건은 모두 충족해야 합니다. 용역명·법령·법령 세부를 검색하며 기술자별 같은 용역명은 조건별 한 건으로 집계합니다.</p>
    <div class="reference-filters"><label>공고 기준일<input id="experience-date" type="date"></label><label>최근 N년 (미입력: 전체)<input id="experience-years" type="number" min="0" max="100" step="1" placeholder="예: 5"></label><label>최근 N년 제외 (선택)<input id="experience-min-years" type="number" min="0" max="100" step="1" placeholder="예: 5 (10~5년)"></label><label>최소 총계약 (백만원)<input id="experience-total" type="text" inputmode="decimal" placeholder="미입력: 제한 없음"></label><label>최소 삼안지분 (백만원)<input id="experience-share" type="text" inputmode="decimal" placeholder="미입력: 제한 없음"></label><label>회사 실적 구분<select id="experience-company"><option value="">회사 구분 선택</option></select></label><label>사책 후보<select id="experience-sachek"><option value="">후보 미지정</option></select></label><label>분책 후보<select id="experience-bunchaek"><option value="">후보 미지정</option></select></label></div>
    <div id="experience-conditions"></div><p class="help">조건을 입력한 행만 사용합니다. 필요 건수 미입력은 건수만 집계합니다. 금액 두 칸을 입력하면 두 조건을 모두 적용합니다. 기간·금액은 모든 조건에 공통 적용됩니다.</p>
    <button id="experience-evaluate" class="button primary" type="button">조건별 실적 집계·저장</button><button id="experience-copy" class="button quiet" type="button">집계 요약을 검토결과에 추가</button><p id="experience-applied" class="help"></p><div id="experience-result"></div>
  </details>
`;
  document.querySelector('.evidence-panel').before(host);
  let catalog,lastExperience='',criteriaBaseline='';
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
  const collect=()=>({date:$('experience-date').value,years:$('experience-years').value,minYearsAgo:$('experience-min-years').value,minTotal:$('experience-total').value,minShare:$('experience-share').value,company:$('experience-company').value,sachek:$('experience-sachek').value,bunchaek:$('experience-bunchaek').value,requirements:[...$('experience-conditions').children].filter(row=>row.querySelector('[data-key="keywords"]').value.trim()).map(row=>Object.fromEntries([...row.querySelectorAll('[data-key]')].map(n=>[n.dataset.key,n.value])))});
  const criteriaDirty=()=>!!criteriaBaseline&&criteriaBaseline!==JSON.stringify(collect());
  const currentRef=kind=>catalog?.versions.find(r=>r.id===catalog.active[kind])||catalog?.versions.find(r=>r.kind===kind);
  function documentAction(doc,action){void run(async()=>{if(action==='reprocess'){await saveChanges();await refresh();message('이미지 PDF를 로컬 OCR로 다시 읽고 있습니다. 잠시 기다려 주세요.');paintCatalog(await reviewRequest('reference/reprocess',{method:'POST',body:{documentId:doc.id,revision:catalog.revision}}));$('review-latest-references').checked=true;notify();await ensureComparison();message('파일을 다시 읽었습니다. 추출한 회사 기준과 대조 결과를 확인하세요.');return;}if(action==='download'){saveDownload(await reviewRequest('reference/company-documents/'+doc.id,{download:true}),doc.name);return;}const value=await reviewRequest('reference/company-documents/'+doc.id+'/text');$('document-text-title').textContent=doc.name;$('document-text-content').textContent=value.error||value.sections.map(s=>'['+s.label+(s.method==='ocr'?' · OCR '+s.confidence+'%'+(s.confidence<60?' · 인식률 낮음':''):'')+']\n'+s.text).join('\n\n');$('document-text-dialog').showModal();});}
  function paintFiles(){
    const company=currentRef('company'),experience=currentRef('experience');
    for(const kind of [...Object.keys(COMPANY_DOCUMENT_KINDS),'experience']){
      const list=$('company-files-'+kind);list.replaceChildren();
      if(kind==='experience'){
        if(experience){const li=el('li');li.append(el('span',experience.name+' · '+experience.rowCount+'행 등록됨'));const button=el('button','원본 저장','button quiet');button.type='button';button.addEventListener('click',()=>void run(async()=>saveDownload(await reviewRequest('reference/'+experience.id+'/download',{download:true}),experience.name)));li.append(button);list.append(li);}else list.append(el('li','등록된 파일 없음','help'));
      }else{
        const docs=(company?.documents||[]).filter(d=>d.kind===kind);if(!docs.length)list.append(el('li','등록된 파일 없음','help'));
        for(const doc of docs){const li=el('li');li.append(el('span',doc.name+' · '+(doc.status==='ready'?(doc.ocrPages?'OCR '+doc.ocrPages+'쪽 읽음':'텍스트 읽음'):doc.error||'본문 확인 필요')));for(const [action,label]of [['text','본문 확인'],['reprocess','다시 읽기'],['download','원본 저장']]){const button=el('button',label,'button quiet');button.type='button';button.addEventListener('click',()=>documentAction(doc,action));li.append(button);}const p=doc.facts?.profile||{},lines=[];if(kind==='engineering')lines.push('등록면허·업종: '+(p.licenses?p.licenses.replace(/\s+등$/,'')+' 등':'추출값 확인 필요'));if(kind==='credit')lines.push('기업신용평가 '+(p.creditRating||'등급 확인 필요'),...(p.creditValidUntil?['유효기간: '+(p.creditValidFrom?p.creditValidFrom+' ~ ':'')+p.creditValidUntil]:[]));if(kind==='reputation')lines.push('신인도: '+(p.reputation||'추출값 확인 필요'));li.append(el('strong',lines.join('\n'),'company-fact-summary'),el('small',doc.facts?.warning||'원문 확인이 필요합니다.','help'));list.append(li);}
      }
    }
    $('reference-current').textContent='파일을 선택하면 자동 등록됩니다. 다른 파일로 교체해도 이전 검토자료는 보관됩니다.';
  }
  function paintCatalog(value){const first=!catalog;catalog=value;const current=collect(),experience=currentRef('experience');options($('experience-company'),experience?.companies||[],'회사 구분 선택');for(const role of ['sachek','bunchaek'])options($('experience-'+role),experience?.technicians||[],'후보 미지정');if(!current.company&&experience?.companies.includes('삼안'))$('experience-company').value='삼안';if(!criteriaBaseline||(first&&!criteriaDirty()))seedCriteria(getSnapshot()?.data.experience?.criteria);else if(current.company!==$('experience-company').value&&current.requirements.length===0)criteriaBaseline=JSON.stringify(collect());paintFiles();paintComparisonStatus();}
  async function refresh(){paintCatalog(await reviewRequest('reference'));}
  function uploadFiles(files,kind){
    const selected=Array.from(files||[]);if(!selected.length)return;
    const zone=document.querySelector('[data-company-file-kind="'+kind+'"]');if(zone?.getAttribute('aria-disabled')==='true'){message('파일을 처리하는 중입니다. 완료 후 다시 놓아주세요.',true);return;}
    void run(async()=>{
      if(kind==='experience'&&selected.length!==1)throw new Error('회사실적 엑셀은 한 번에 한 파일씩 등록하세요.');if(selected.length>15)throw new Error('회사 증빙은 최대 15개입니다.');
      for(const file of selected){if(kind==='experience'?!/\.xlsx$/i.test(file.name):!documentFormat(file.name))throw new Error(kind==='experience'?'회사실적 원본 XLSX 파일을 선택하세요.':'지원하는 회사 증빙 문서 파일을 선택하세요.');if(!file.size||file.size>(kind==='experience'?10:20)*1024*1024)throw new Error(kind==='experience'?'회사실적 엑셀은 10MB 이하로 올려주세요.':'회사 증빙은 파일별 20MB 이하로 올려주세요.');}
      await saveChanges();await refresh();let registered=0;
      try{for(const [index,file]of selected.entries()){message((kind==='experience'?'회사실적 엑셀':COMPANY_DOCUMENT_KINDS[kind])+' 등록 중 · '+file.name);const params=new URLSearchParams({kind,revision:String(catalog.revision),replace:index===0?'1':'0'});const value=await reviewRequest('reference/upload?'+params,{method:'POST',file});paintCatalog(value);if(!value.upload.duplicate)registered++;}}
      catch(e){if(registered)e.message=registered+'개 파일은 등록했습니다. 나머지는 파일 목록을 확인하고 다시 추가하세요. '+e.message;throw e;}
      $('review-latest-references').checked=true;notify();await ensureComparison();message(registered?'파일을 등록했습니다. 추출한 회사 기준과 아래 실적 대조 결과를 확인하세요.':'이미 등록한 동일한 파일입니다. 최신 자료로 다시 대조할 수 있습니다.');
    });
  }
  for(const [kind,label]of Object.entries({...COMPANY_DOCUMENT_KINDS,experience:'회사실적 엑셀'})){
    const zone=el('div',undefined,'document-drop-zone company-file-zone'),wrap=el('label',label),input=el('input'),list=el('ul',undefined,'document-list');zone.dataset.companyFileKind=kind;input.id=kind==='experience'?'experience-master-file':'company-file-'+kind;input.type='file';input.accept=kind==='experience'?'.xlsx':DOCUMENT_ACCEPT;input.multiple=kind!=='experience';list.id='company-files-'+kind;
    input.addEventListener('change',()=>{uploadFiles(input.files,kind);input.value='';});wrap.append(input);zone.append(wrap,el('p','파일 선택 또는 끌어 놓기 · 새로 선택한 파일로 교체','drop-help'),list);
    for(const type of ['dragenter','dragover','drop'])zone.addEventListener(type,event=>{if(!Array.from(event.dataTransfer?.types||[]).includes('Files')&&!event.dataTransfer?.files?.length)return;event.preventDefault();event.stopPropagation();const disabled=zone.getAttribute('aria-disabled')==='true';if(type==='drop'){zone.classList.remove('is-dragging');uploadFiles(event.dataTransfer.files,kind);}else{event.dataTransfer.dropEffect=disabled?'none':'copy';if(!disabled)zone.classList.add('is-dragging');}});zone.addEventListener('dragleave',()=>zone.classList.remove('is-dragging'));$('company-file-inputs').append(zone);
  }
  function canCompare(){return getSnapshot()?.documents.some(d=>d.status==='ready'&&d.characters>=20);}
  function paintComparisonStatus(){
    const snapshot=getSnapshot(),result=snapshot?.data.companyExperience,active=catalog?.active.experience;
    $('company-experience-status').textContent=!active?'① 회사실적 엑셀을 등록하세요.':!canCompare()?'② 대조할 공고서·제안요청서를 위에 첨부하세요.':snapshot?.data.completedAt?'완료된 검토입니다. 다시 실행하면 완료를 해제하고 새 결과를 저장합니다.':result?.reference?.id!==active?'최신 회사실적을 대조하려면 실적 대조 실행을 누르세요.':result?.count===null?'조건 확인이 필요합니다. 아래 대기 사유를 확인하세요.':'등록한 엑셀의 조건 일치 후보와 행 근거를 아래에 표시합니다.';
  }
  async function ensureComparison({force=false}={}){
    paintComparisonStatus();if(!force&&!helperReady())return false;const snapshot=getSnapshot();if(!catalog?.active.experience){if(force)throw new Error('회사실적 엑셀 파일을 먼저 등록하세요.');return false;}
    if(!canCompare()){if(force){message('위의 공고서·제안요청서 칸에 대조할 문서를 첨부한 다음 실적 대조 실행을 누르세요.',true);document.getElementById('document-inputs')?.scrollIntoView?.({block:'center',behavior:'smooth'});}return false;}
    if(!force&&snapshot.data.completedAt)return false;
    const stale=!snapshot.data.companyExperience||snapshot.data.companyExperience.reference?.id!==catalog.active.experience||snapshot.data.companyReference?.id!==catalog.active.company||snapshot.stale;
    if(force||stale){await compare({automatic:!force});paintComparisonStatus();return true;}return false;
  }
  $('company-experience-conditions').addEventListener('click',()=>{document.getElementById('field-similarServices').scrollIntoView?.({block:'center',behavior:'smooth'});document.getElementById('field-similarServices').focus();message('유사용역의 기간·금액·용역 범위를 확인하세요. 문서 구간 직접 선택을 이용하거나 조건을 수정한 뒤 실적 대조 실행을 누르세요.');});
  $('company-experience-run').addEventListener('click',()=>void run(async()=>{await refresh();const executed=await ensureComparison({force:true});return {executed,snapshot:getSnapshot(),detail:$('company-experience-status').textContent};},'experience'));
  function seedCriteria(criteria){
    for(const [key,id]of Object.entries({date:'date',years:'years',minYearsAgo:'min-years',minTotal:'total',minShare:'share',company:'company',sachek:'sachek',bunchaek:'bunchaek'}))$('experience-'+id).value=criteria?.[key]??(key==='date'?getSnapshot()?.project.date?.slice(0,10)||today:'');
    if(!criteria&&[...$('experience-company').options].some(o=>o.value==='삼안'))$('experience-company').value='삼안';
    [...$('experience-conditions').children].forEach((row,i)=>{const r=criteria?.requirements?.[i];for(const n of row.querySelectorAll('[data-key]'))n.value=n.dataset.key==='keywords'?r?.keywords?.join(', ')||'':n.dataset.key==='scope'?r?.scope||['similarServices','sachek','bunchaek','similarServices','similarServices'][i]:r?.required??'';});criteriaBaseline=JSON.stringify(collect());
  }
  function options(select,values,empty){const previous=select.value;select.replaceChildren(new Option(empty,''),...values.map(v=>new Option(v,v)));select.value=values.includes(previous)?previous:'';}
  function showResult(result){
    const area=$('experience-result');area.replaceChildren();$('experience-applied').textContent=result?`적용 자료: ${result.reference.label} · v${result.reference.serial} · 기준일 ${result.reference.effectiveDate} · 검토자 ${result.by}`:'아직 실적을 집계하지 않았습니다. 공고에서 확인한 조건을 직접 입력하세요.';
    if(!result)return;
    const currentId=catalog?.active.experience;if(currentId&&currentId!==result.reference.id)area.append(el('p','새 기준자료가 활성화되었습니다. 아래 결과는 기존 버전으로 보존 중입니다. 필요할 때 다시 집계하세요.','warning'));
    for(const scope of Object.keys(EXPERIENCE_SCOPES)){const text=experienceSummary(result,scope);if(text)area.append(el('pre',text,'reference-preview'));}
    const table=el('table'),head=el('thead'),tr=el('tr');for(const text of ['조경 기술자',...result.criteria.requirements.filter(r=>r.scope!=='similarServices').map(r=>EXPERIENCE_SCOPES[r.scope]+' · '+r.keywords.join('/'))])tr.append(el('th',text));head.append(tr);table.append(head);const body=el('tbody');
    for(const tech of result.technicians){const row=el('tr');row.append(el('td',tech.name));for(const req of result.criteria.requirements.filter(r=>r.scope!=='similarServices'))row.append(el('td',String(tech[req.scope].counts[req.key])+'건'));body.append(row);}table.append(body);const wrap=el('div',undefined,'reference-table');wrap.append(table);area.append(wrap);
    for(const warning of result.warnings)area.append(el('p',warning,'help'));
    const evidence=el('details');evidence.append(el('summary','집계 근거 · 엑셀 행과 실적 확인'));
    for(const [key,records]of Object.entries(result.details)){if(!records.length)continue;const [scope,name,condition]=JSON.parse(key),req=result.criteria.requirements.find(r=>r.key===condition),section=el('details');section.append(el('summary',`${EXPERIENCE_SCOPES[scope]} · ${name} · ${req.keywords.join('/')} · ${records.length}건`));const list=el('ul');for(const r of records)list.append(el('li',`${r.row}행 · ${r.company} · ${r.service} · 준공 ${r.completed||'미기재'} · 총계약 ${r.amountTotal??'미기재'} / 삼안지분 ${r.amountShare??'미기재'} 백만원`));section.append(list);evidence.append(section);}area.append(evidence);
  }
  for(let i=0;i<5;i++){const row=el('div',undefined,'experience-condition');const scope=el('select');scope.dataset.key='scope';scope.setAttribute('aria-label',`조건 ${i+1} 구분`);for(const [key,label]of Object.entries(EXPERIENCE_SCOPES))scope.append(new Option(label,key));scope.value=['similarServices','sachek','bunchaek','similarServices','similarServices'][i];const keywords=el('input');keywords.dataset.key='keywords';keywords.placeholder=`조건 ${i+1} 키워드 (쉼표 안에서는 OR)`;keywords.maxLength=1500;keywords.setAttribute('aria-label',`조건 ${i+1} 키워드`);const count=el('input');count.type='number';count.min='0';count.step='1';count.max='10000';count.placeholder='필요 건수';count.dataset.key='required';count.setAttribute('aria-label',`조건 ${i+1} 필요 건수`);row.append(scope,keywords,count);$('experience-conditions').append(row);}
  $('experience-evaluate').addEventListener('click',()=>void run(async()=>{if(!catalog)await refresh();if(!catalog.active.experience)throw new Error('회사실적 엑셀 파일을 먼저 등록하세요.');await saveChanges();const snapshot=getSnapshot();renderSnapshot(await reviewRequest(snapshot.project.id+'/evaluate-experience',{method:'POST',body:{version:snapshot.version,referenceId:catalog.active.experience,criteria:collect()}}));notify();message('실적 건수와 엑셀 행 근거를 저장했습니다. 등급·경력·증빙과 공고 조건은 직접 확인하세요.');}));
  $('experience-copy').addEventListener('click',()=>{if(criteriaDirty())return message('수정한 실적 조건을 먼저 집계·저장하세요. 현재 결과는 이전 조건의 결과입니다.',true);const result=getSnapshot()?.data.experience;if(!result)return message('먼저 실적 조건을 집계하세요.',true);const text=Object.keys(EXPERIENCE_SCOPES).map(scope=>experienceSummary(result,scope)).filter(Boolean).join('\n\n')+`\n[${result.reference.label} v${result.reference.serial} · 기준일 ${result.reference.effectiveDate}]`;$('field-result').value=[$('field-result').value,text].filter(Boolean).join('\n\n');message('실적 집계 요약을 검토결과에 추가했습니다. 검토 저장을 눌러 반영하세요. 사책·분책의 분야와 원문 조건은 유지합니다.');});
  return {load:refresh,ensureComparison,render(snapshot){const automatic=snapshot?.data.companyExperience;$('company-experience-auto').textContent=automatic?`검토 당시 실적 자료: ${automatic.reference?.label||'미등록'}${automatic.reference?' v'+automatic.reference.serial:''}\n${automatic.count===null?'실적 대조 대기':'조건 일치 실적 후보 '+automatic.count+'건'}\n`+automatic.notes.join('\n')+(automatic.rule?.raw?'\n\n적용한 유사용역 조건\n'+automatic.rule.raw:'')+(automatic.rows?.length?'\n\n'+automatic.rows.map(r=>`${r.row}행 · ${r.service} · 준공 ${r.completed||'미기재'} · 총계약 ${r.amountTotal??'미기재'} 백만원`).join('\n'):''):'회사실적 엑셀과 공고서·제안요청서를 등록하면 조건을 찾아 자동 대조합니다.';const result=snapshot?.data.experience,stamp=result?.at||'';if(!criteriaBaseline||stamp!==lastExperience){seedCriteria(result?.criteria);lastExperience=stamp;}showResult(result);paintComparisonStatus();},criteriaDirty,dirty:criteriaDirty,reset(){criteriaBaseline='';lastExperience='';for(const input of document.querySelectorAll('#company-file-inputs input'))input.value='';}};
}
