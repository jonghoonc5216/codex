import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import {spawn} from 'node:child_process';
import {summaryFields,REVIEW_DECISIONS} from '../review-core.mjs';
import {experienceSummary} from '../experience-core.mjs';
import {PARTICIPATION_SOURCES} from '../participation-core.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const safe=value=>typeof value==='string'&&/^[=+@-]/.test(value)?"'"+value:value;
const date=value=>{if(!value||!Number.isFinite(Date.parse(value)))return '';const instant=new Date(value);return new Date(instant.getTime()+9*3600000);};
const month=row=>/^\d{4}-\d{2}/.test(row.date||'')?new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit'}).format(new Date(row.date)):'날짜 미제공';
export async function buildReviewWorkbook(snapshots){
  const require=createRequire(resolve(root,'.local-preview/runtime/builder.mjs'));
  const {Workbook,SpreadsheetFile}=await import(pathToFileURL(require.resolve('@oai/artifact-tool')).href);
  const workbook=Workbook.create(),summary=workbook.worksheets.add('00-총괄표'),rows=snapshots.map(s=>summaryFields(s.project,s)),groups=new Map();
  for(const row of rows){const key=month(row);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
  const blue='#CCDEF6',body='#F4F8FD',grey='#D9D9D9';
  function cell(sheet,address,value,{label=false,fill,format,center=false}={}){const range=sheet.getRange(address);range.values=[[safe(value??'')]];range.format={fill:fill||(label?blue:body),font:{name:'맑은 고딕',size:9,bold:label,color:'#172E45'},verticalAlignment:'middle',wrapText:true,...(format?{numberFormat:format}:{}),...(center?{horizontalAlignment:'center'}:{})};return range;}
  function merged(sheet,address,value,options){sheet.mergeCells(address);return cell(sheet,address.split(':')[0],value,options);}
  summary.showGridLines=false;summary.getRange('A1:P'+(rows.length+6)).format={font:{name:'맑은 고딕',size:10},verticalAlignment:'middle',wrapText:true,rowHeight:34};
  summary.mergeCells('A1:P1');summary.getRange('A1').values=[['참여검토 · 수행검토 총괄표']];summary.getRange('A1:P1').format={font:{name:'맑은 고딕',size:16,bold:true},rowHeight:34};
  summary.mergeCells('A2:P2');summary.getRange('A2').values=[['수행검토결과는 검토확인을 거쳐 완료합니다. 사업명을 누르면 월별 검토표로 이동합니다.']];summary.getRange('A2:P2').format={font:{name:'맑은 고딕',size:10,color:'#666666'},rowHeight:28};
  const headers=['순번','품명(사업명)','배정예산액','공개·게시일시','발주처','사전검토결과','입찰공고일','참가여부','낙찰일자','낙찰업체','비고 / 검토확인','구분','검토상태','완료한 이름','완료일시','원문 주소'];
  summary.getRange('A3:P3').values=[headers];summary.getRange('A3:P3').format={fill:blue,font:{name:'맑은 고딕',size:10,bold:true},rowHeight:38,horizontalAlignment:'center'};summary.getRange('F3').format.fill='#FFF2CC';summary.getRange('G3').format.fill='#FCE4D6';
  const widths=[7,58,19,23,27,48,23,14,16,22,48,14,15,17,23,34];widths.forEach((width,i)=>summary.getRange(String.fromCharCode(65+i)+':'+String.fromCharCode(65+i)).format.columnWidth=width);summary.freezePanes.freezeRows(3);summary.freezePanes.freezeColumns(2);
  const detailLocations=new Map();
  for(const [key,items]of [...groups].sort(([a],[b])=>a.localeCompare(b))){
    const name=key==='날짜 미제공'?key:key.replace('-', '년 ')+'월',sheet=workbook.worksheets.add(name);sheet.showGridLines=false;
    ['A','B','C','D','E','F','G','H','I'].forEach((col,i)=>sheet.getRange(col+':'+col).format.columnWidth=[17,25,16,23,15,17,31,20,25][i]);
    merged(sheet,'A1:I1',name+' · 수행검토결과',{label:true});sheet.getRange('A1:I1').format={rowHeight:32,font:{name:'맑은 고딕',size:14,bold:true}};sheet.freezePanes.freezeRows(1);let top=3;
    for(const row of items){
      const info=[['품명(사업명)',row.title],['배정예산액',row.budget],['공개·게시일시',date(row.date)],['마감일시 / 예정월',row.source==='plans'?row.planMonth:date(row.deadline)],['공고기관',row.announcer||'미제공'],['수요·발주기관',row.organization],['규격서 파일',row.documents.map(d=>d.name+(d.status==='ready'?'':' (본문 확인 필요)')).join('\n')],['검토결과',row.result||'검토 대기'],['검토 판정',REVIEW_DECISIONS[row.decision]],['검토확인',row.confirmation],['검토상태',row.status],['완료',row.completedBy+(row.completedAt?' · '+new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short'}).format(new Date(row.completedAt)):'')]];
      const right=[['사책',row.sachek],['분책',row.bunchaek],['참가자격',row.qualifications],['유사용역',row.similarServices],['공동도급',row.jointVenture],['전차',row.previousWork],['회사 기준',row.profile?[row.profile.name,row.profile.location,'등록면허·업종: '+(row.profile.licenses||'자료 미제공')+(row.profile.licensesVerified?' (증빙 확인)':' (미확인)'),'기업신용평가: '+(row.profile.creditRating||'자료 미제공')+' / 적용연도 '+(row.profile.creditYear||'미입력')+' / 유효기간 '+(row.profile.creditValidUntil||'미입력'),'신인도·벌점: '+(row.profile.reputation||'자료 미제공')+' / 적용연도 '+(row.profile.reputationYear||'미입력'),'회사 증빙: '+((row.companyReference?.documents||[]).map(d=>d.name).join(', ')||'첨부 대기')].join('\n'):''],['회사 실적 대조',row.companyExperience?[(row.companyExperience.count===null?'실적 대조 대기':'조건 일치 실적 후보 '+row.companyExperience.count+'건'),...(row.companyExperience.notes||[])].join('\n'):'문서 조건 정리 후 대조'],['적용 기준자료',[row.companyReference?'회사 자격: '+row.companyReference.label+' v'+row.companyReference.serial+' (기준일 '+row.companyReference.effectiveDate+')':'회사 공통 자격자료 미적용',row.experience?'실적 엑셀: '+row.experience.reference.label+' v'+row.experience.reference.serial+' (기준일 '+row.experience.reference.effectiveDate+')':'실적 엑셀 미집계'].join('\n')],['실적 집계',row.experience?['similarServices','sachek','bunchaek'].map(scope=>experienceSummary(row.experience,scope)).filter(Boolean).join('\n\n'):''],['검토 근거',(row.analysis?.evidence||[]).map(e=>`[${e.documentName} · ${e.label}]\n${e.quote}`).join('\n\n')],['확인할 사항',(row.analysis?.warnings||[]).join('\n')]];
      detailLocations.set(row.id,{sheet:name,cell:'B'+top});const start=top;
      // Each long field receives enough merged rows for wrapped text; no content is discarded.
      const block=(label,value,labelCol,fromCol,toCol,rowAt,format)=>{
        const text=String(value??''),chars=fromCol==='B'?62:60,lines=text.split('\n').reduce((n,line)=>n+Math.max(1,Math.ceil(line.length/chars)),0),count=Math.max(1,Math.ceil(lines*15/26));
        const end=rowAt+count-1;sheet.getRange('A'+rowAt+':I'+end).format.rowHeight=26;
        if(count>1)sheet.mergeCells(labelCol+rowAt+':'+labelCol+end);cell(sheet,labelCol+rowAt,label,{label:true,fill:fromCol==='G'?grey:blue,center:true});
        merged(sheet,fromCol+rowAt+':'+toCol+end,value,{format});sheet.getRange(labelCol+rowAt+':'+toCol+end).format.borders={bottom:{style:'thin',color:'#FFFFFF'}};return end+1;
      };
      let left=top,rightAt=top;for(const [label,value]of info)left=block(label,value,'A','B','E',left,label==='배정예산액'?'"₩"#,##0':value instanceof Date?'yyyy-mm-dd hh:mm':undefined);
      for(const [label,value]of right){const parts=typeof value==='string'&&value.length>28000?value.match(/[\s\S]{1,28000}/g):[value];for(const [i,part]of parts.entries())rightAt=block(label+(i?' (계속)':''),part,'F','G','I',rightAt);}
      top=Math.max(left,rightAt);sheet.getRange('A'+start+':E'+(top-1)).format.borders={outside:{style:'thin',color:'#333333'}};sheet.getRange('F'+start+':I'+(top-1)).format.borders={outside:{style:'thin',color:'#333333'}};sheet.getRange('A'+top+':I'+top).format.rowHeight=16;top+=1;
    }
  }
  rows.forEach((row,index)=>{const r=index+4,loc=detailLocations.get(row.id);summary.getRange('A'+r+':P'+r).values=[[index+1,safe(row.title),row.budget??'',date(row.date),safe(row.organization),safe(row.result||'검토 대기'),row.source==='bids'?date(row.date):'','','','',safe(row.confirmation),PARTICIPATION_SOURCES[row.source],row.status,safe(row.completedBy),date(row.completedAt),safe(row.link)]];summary.getRange('B'+r).formulas=[[`=HYPERLINK("#'${loc.sheet.replaceAll("'","''")}'!${loc.cell}","${row.title.replaceAll('"','""')}")`]];summary.getRange('B'+r).format.font={name:'맑은 고딕',size:10,color:'#0563C1',underline:'single'};});
  if(rows.length){summary.getRange('C4:C'+(rows.length+3)).format.numberFormat='#,##0';for(const col of ['D','G','O'])summary.getRange(col+'4:'+col+(rows.length+3)).format.numberFormat='yyyy-mm-dd hh:mm';const end=rows.length+4;summary.getRange('B'+end).values=[['예산 합계']];summary.getRange('C'+end).formulas=[['=SUM(C4:C'+(end-1)+')']];summary.getRange('C'+end).format.numberFormat='#,##0';summary.getRange('A'+end+':P'+end).format={fill:blue,font:{name:'맑은 고딕',size:10,bold:true},rowHeight:28};}
  workbook.recalculate();return {workbook,SpreadsheetFile,rows};
}
export async function exportReviews(snapshots){
  // A separate process keeps polling, saving and uploads responsive during Excel generation.
  const dir=await mkdtemp(join(tmpdir(),'saman-review-')),input=join(dir,'input.json'),output=join(dir,'review.xlsx');
  try{await writeFile(input,JSON.stringify(snapshots));await new Promise((accept,reject)=>{const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'--worker',input,output],{windowsHide:true,stdio:['ignore','ignore','pipe']});child.stderr.resume();const timer=setTimeout(()=>{child.kill();reject(new Error('엑셀 작성 시간이 초과되었습니다. 선택한 사업 수를 줄여주세요.'));},180000);child.on('error',()=>{clearTimeout(timer);reject(new Error('엑셀 작성기를 실행하지 못했습니다.'));});child.on('close',code=>{clearTimeout(timer);code===0?accept():reject(new Error('엑셀 파일을 작성하지 못했습니다. 시험판 문서 도구를 확인하세요.'));});});return await readFile(output);}finally{const rel=relative(resolve(tmpdir()),resolve(dir));if(!isAbsolute(rel)&&!rel.startsWith('..')&&rel.startsWith('saman-review-'))await rm(dir,{recursive:true,force:true});}
}
if(process.argv[2]==='--worker'){
  const {workbook,SpreadsheetFile}=await buildReviewWorkbook(JSON.parse(await readFile(process.argv[3],'utf8')));const file=await SpreadsheetFile.exportXlsx(workbook);await file.save(process.argv[4]);
  await new Promise((accept,reject)=>{const child=spawn(resolve(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe'),[resolve(root,'scripts/review-xlsx-finalize.py'),process.argv[4]],{windowsHide:true,stdio:'ignore'});child.on('error',reject);child.on('close',code=>code===0?accept():reject(new Error('Excel formatting failed')));});
}
