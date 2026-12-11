import {UserError,validateConfig,formatBudgetInput,parseBudgetInput,parseKeywords} from './core.mjs?v=5.1.0';
import {readCredential,saveCredentialForm,credentialStatus} from './api-keys.mjs?v=5.1.0';
import {CONFIG_KEY,appendKeywordItems,PUBLIC_DATA_SERVICES} from './preferences.mjs?v=5.1.0';
import {setPrivateMask} from './private-inputs.mjs?v=5.1.0';
export function initCommonSettings({defaults,getConfig,onSaved}){
  const $=id=>document.getElementById(id),dialog=$('settings-dialog');let baseline,editMode=false,edited=false;
  const guides=$('api-service-guides'),heading=document.createElement('strong');heading.textContent='활용신청 인증키 확인 : ';guides.replaceChildren(heading);
  PUBLIC_DATA_SERVICES.forEach((service,index)=>{if(index===2)guides.append(document.createTextNode('발주계획 ('));const link=document.createElement('a');link.href=service.url;link.textContent=service.label;link.target='_blank';link.rel='noopener noreferrer';link.dataset.service=service.id;guides.append(link);guides.append(document.createTextNode(index===4?')':', '));});
  function resetKey(edit=false){editMode=edit;edited=false;$('api-key').value='';$('api-key').readOnly=!edit;setPrivateMask($('api-key'));$('edit-api-key').textContent=edit?'변경 취소':'인증키 변경';$('toggle-key').textContent=edit?'표시':'저장 키 보기';$('toggle-key').disabled=!edit&&!readCredential().key;}
  function open(message=''){
    const config=getConfig(),notification=config.notification;baseline=readCredential();resetKey();$('remember-key').checked=baseline.remember;$('api-key-status').textContent=credentialStatus(baseline);
    $('include-keywords').value=config.search_keywords.join(', ');$('exclude-keywords').value=config.exclude_keywords.join(', ');$('min-budget').value=formatBudgetInput(config.min_budget_amount);$('min-budget').setCustomValidity('');$('retention-weeks').value=config.retention_weeks;
    $('interval').value=notification.interval_seconds/60;$('start-hour').value=notification.start_hour;$('end-hour').value=notification.end_hour;$('weekdays').checked=notification.weekdays_only;$('hours-only').checked=notification.business_hours_only;$('sound').checked=notification.sound;
    for(const kind of ['include','exclude']){$(kind+'-add').value='';$(kind+'-add-status').textContent='';}
    $('settings-error').textContent=message;dialog.showModal();
  }
  $('settings-button').addEventListener('click',()=>open());
  $('edit-api-key').addEventListener('click',()=>{resetKey(!editMode);if(editMode)$('api-key').focus();});$('api-key').addEventListener('input',()=>{if(editMode)edited=true;});
  $('toggle-key').addEventListener('click',()=>{const masked=$('api-key').dataset.masked==='true';if(!editMode)$('api-key').value=masked?readCredential().key:'';setPrivateMask($('api-key'),!masked);$('toggle-key').textContent=masked?'숨김':editMode?'표시':'저장 키 보기';});
  dialog.addEventListener('close',()=>resetKey());for(const button of dialog.querySelectorAll('.close-dialog'))button.addEventListener('click',()=>dialog.close());
  for(const kind of ['include','exclude']){
    function add(){const input=$(kind+'-add'),area=$(kind+'-keywords'),result=appendKeywordItems(area.value,input.value);area.value=result.value;$(kind+'-add-status').textContent=result.added.length?`${result.added.join(', ')} 추가됨 · 설정 저장을 누르면 공통 적용됩니다.`:result.duplicates.length?'이미 등록된 검색어입니다.':'추가할 검색어를 입력하세요.';if(result.added.length)input.value='';input.focus();}
    $(kind+'-add-button').addEventListener('click',add);$(kind+'-add').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();add();}});
  }
  $('min-budget').addEventListener('input',event=>{const input=event.target,left=input.value.slice(0,input.selectionStart??input.value.length).replace(/\D/g,'').length;try{input.value=formatBudgetInput(input.value);input.setCustomValidity('');let caret=0,digits=0;while(caret<input.value.length&&digits<left){if(/\d/.test(input.value[caret]))digits++;caret++;}input.setSelectionRange(caret,caret);}catch(e){input.setCustomValidity(e.message);}});
  $('settings-form').addEventListener('submit',event=>{
    event.preventDefault();try{
      const current=getConfig(),next=validateConfig({...current,search_keywords:parseKeywords($('include-keywords').value),exclude_keywords:parseKeywords($('exclude-keywords').value),min_budget_amount:parseBudgetInput($('min-budget').value),retention_weeks:Number($('retention-weeks').value),notification:{interval_seconds:Number($('interval').value)*60,start_hour:Number($('start-hour').value),end_hour:Number($('end-hour').value),weekdays_only:$('weekdays').checked,business_hours_only:$('hours-only').checked,sound:$('sound').checked}},defaults);
      saveCredentialForm({value:$('api-key').value,remember:$('remember-key').checked,baseline,explicit:editMode&&edited});localStorage.setItem(CONFIG_KEY,JSON.stringify(next));onSaved(next);dialog.close();
    }catch(e){$('settings-error').textContent=e instanceof UserError?e.message:'공통 환경설정을 저장하지 못했습니다. 브라우저 저장 공간을 확인하세요.';}
  });
  return {open};
}
