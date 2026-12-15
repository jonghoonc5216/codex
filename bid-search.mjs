import {UserError,kstDay,formatAnnouncementDate} from './core.mjs?v=5.2.4';
import {fetchBidYear,bidPeriodQuery,bidDetailUrl,bidYearFilters,visibleBidRecords} from './bids.mjs?v=5.2.4';
import {makeXlsx} from './xlsx.mjs?v=5.2.4';

export function initBidSearch({getConfig,getKey,requestKey}){
  const $=id=>document.getElementById(id),dialog=$('bid-history-dialog'),money=new Intl.NumberFormat('ko-KR');
  const node=(tag,text,cls='')=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
  let controller=null,rows=[],candidates=[],completedQuery=null;
  $('bid-history-end').value=kstDay();$('bid-history-end').max=kstDay();
  function status(message,error=false){$('bid-history-status').textContent=message;$('bid-history-status').classList.toggle('error',error);}
  function range(){try{const value=bidPeriodQuery({keyword:$('bid-history-keyword').value||'조회',months:$('bid-history-period').value,end:$('bid-history-end').value});$('bid-history-range').textContent=`조회기간: ${value.start} ~ ${value.end}`;}catch{$('bid-history-range').textContent='조회기간과 종료일을 확인하세요.';}}
  function busy(value){for(const id of ['bid-history-keyword','bid-history-period','bid-history-end','bid-history-conditions','bid-history-search'])$(id).disabled=value;$('bid-history-cancel').hidden=!value;$('bid-history-export').disabled=value||!rows.length;}
  function render(){
    rows=visibleBidRecords(candidates,bidYearFilters(getConfig(),$('bid-history-conditions').checked));
    const fragment=document.createDocumentFragment();
    for(const row of rows){
      const tr=node('tr');tr.tabIndex=0;
      const title=node('td'),link=node('a',row.title,'record-title');link.href=bidDetailUrl(row);link.target='_blank';link.rel='noopener noreferrer';title.append(link,node('span',`공고 일시 ${formatAnnouncementDate(row.date)}`,'record-subtitle'));
      tr.append(title,node('td',row.organization||'—'),node('td',row.budget===null?'미제공':money.format(row.budget)+' 원','numeric'),node('td',formatAnnouncementDate(row.deadline),'deadline'),node('td',row.number,'number-cell'));
      const open=()=>window.open(bidDetailUrl(row),'_blank','noopener,noreferrer');tr.addEventListener('dblclick',event=>{if(!event.target.closest('a'))open();});tr.addEventListener('keydown',event=>{if(event.key==='Enter'&&event.target===tr)open();});fragment.append(tr);
    }
    $('bid-history-rows').replaceChildren(fragment);$('bid-history-count').textContent=money.format(rows.length)+'건';$('bid-history-empty').hidden=!!rows.length;$('bid-history-export').disabled=!!controller||!rows.length;
    $('bid-history-result-title').textContent=completedQuery?`${completedQuery.months}개월 · ${completedQuery.keyword} 검색 결과`:'기간별 용역 검색 결과';
  }
  function resultStatus(){if(completedQuery&&!controller)status(`조회 완료 · ${completedQuery.start} ~ ${completedQuery.end} · 조건에 맞는 공고 ${money.format(rows.length)}건 · 금액 제한 없음 · 제외 검색어 ${$('bid-history-conditions').checked?'적용':'미적용'}`);}
  $('bid-history-button').addEventListener('click',()=>{range();render();resultStatus();dialog.showModal();});
  $('bid-history-conditions').addEventListener('change',()=>{render();resultStatus();});
  window.addEventListener('saman:config-changed',()=>{render();resultStatus();});
  $('bid-history-close').addEventListener('click',()=>dialog.close());dialog.addEventListener('close',()=>controller?.abort());
  $('bid-history-period').addEventListener('change',range);$('bid-history-end').addEventListener('input',range);$('bid-history-cancel').addEventListener('click',()=>controller?.abort());
  $('bid-history-form').addEventListener('submit',async event=>{
    event.preventDefault();if(controller)return;
    const key=getKey();if(!key.trim()){dialog.close();requestKey();return;}
    const input={keyword:$('bid-history-keyword').value,months:$('bid-history-period').value,end:$('bid-history-end').value,applyFilters:$('bid-history-conditions').checked};
    try{bidPeriodQuery(input);}catch(error){status(error.message,true);return;}
    controller=new AbortController();busy(true);status('선택한 기간의 용역 입찰공고를 조회하고 있습니다.');
    try{
      const result=await fetchBidYear(getConfig(),key,input,{keepCandidates:true,signal:controller.signal,progress:({day,end,index,ranges,loaded})=>status(`${index} / ${ranges} 구간 조회 중 · ${day} ~ ${end} · 현재 ${money.format(loaded)}건`)});
      candidates=result.candidates;completedQuery=result;render();status(`조회 완료 · ${result.start} ~ ${result.end} · 조건에 맞는 공고 ${money.format(rows.length)}건 · 금액 제한 없음 · 제외 검색어 ${input.applyFilters?'적용':'미적용'}`);$('bid-history-empty').textContent='선택한 기간에 검색 조건과 일치하는 용역 공고가 없습니다.';
    }catch(error){status((error instanceof UserError?error.message:'조회에 실패했습니다. 잠시 후 다시 검색하세요.')+(completedQuery?' 이전 검색 결과를 유지합니다.':''),true);}
    finally{controller=null;busy(false);}
  });
  $('bid-history-export').addEventListener('click',()=>{
    if(!rows.length||!completedQuery)return;
    const data=[['사업명','공고 일시','수요기관','예산금액(원)','입찰 마감일시','입찰공고번호','나라장터 주소'],...rows.map(r=>[r.title,formatAnnouncementDate(r.date),r.organization,r.budget??'',formatAnnouncementDate(r.deadline),r.number,bidDetailUrl(r)])];
    const url=URL.createObjectURL(new Blob([makeXlsx(data)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})),link=node('a');link.href=url;link.download=`입찰공고_${completedQuery.months}개월_${completedQuery.start}_${completedQuery.end}.xlsx`;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
  });
  range();render();
}
