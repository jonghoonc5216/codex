import sys,json,io,math,datetime
from collections import defaultdict
from openpyxl import Workbook
from openpyxl.styles import Font,PatternFill,Alignment,Border,Side
from openpyxl.utils import get_column_letter
LABELS={'prespec':'사전규격','bids':'입찰공고','plans':'발주계획'}
DECISIONS={'pending':'검토 대기','needs_confirmation':'추가 확인 필요','eligible':'참가 가능(조건 확인)','ineligible':'참가 불가'}
def safe(v):return "'"+v if isinstance(v,str) and v.startswith(('=','+','-','@')) else (v if v is not None else '')
def date(v):
 try:return datetime.datetime.fromisoformat(v.replace('Z','+00:00')).astimezone(datetime.timezone(datetime.timedelta(hours=9))).replace(tzinfo=None) if v else ''
 except (ValueError,TypeError):return v or ''
def export(items):
 w=Workbook();s=w.active;s.title='00-총괄표';s.sheet_view.showGridLines=False;blue='CCDEF6';body='F4F8FD';grey='D9D9D9';white=Side(style='thin',color='FFFFFF')
 def cell(sh,r,c,v,label=False,fill=None,fmt=None):
  x=sh.cell(r,c,safe(v));x.fill=PatternFill('solid',fgColor=fill or (blue if label else body));x.font=Font(name='맑은 고딕',size=9,bold=label,color='172E45');x.alignment=Alignment(vertical='center',wrap_text=True,horizontal='center' if label else 'left');x.border=Border(bottom=white)
  if fmt:x.number_format=fmt
  return x
 s.merge_cells('A1:P1');cell(s,1,1,'참여검토 · 수행검토 총괄표',True);s['A1'].font=Font(name='맑은 고딕',size=16,bold=True);s.row_dimensions[1].height=34;s.merge_cells('A2:P2');cell(s,2,1,'수행검토결과는 검토확인을 거쳐 완료합니다. 사업명을 누르면 월별 검토표로 이동합니다.');s.row_dimensions[2].height=28
 headers=['순번','품명(사업명)','배정예산액','공개·게시일시','발주처','사전검토결과','입찰공고일','참가여부','낙찰일자','낙찰업체','비고 / 검토확인','구분','검토상태','완료한 이름','완료일시','원문 주소']
 for c,v in enumerate(headers,1):cell(s,3,c,v,True,fill='FFF2CC' if c==6 else 'FCE4D6' if c==7 else blue)
 s.row_dimensions[3].height=38
 for c,width in enumerate([7,58,19,23,27,48,23,14,16,22,48,14,15,17,23,34],1):s.column_dimensions[get_column_letter(c)].width=width
 s.freeze_panes='C4';groups=defaultdict(list);locations={}
 for item in items:groups[item['month']].append(item)
 for month,group in sorted(groups.items()):
  name=month if month=='날짜 미제공' else month.replace('-','년 ')+'월';sh=w.create_sheet(name);sh.sheet_view.showGridLines=False
  for c,width in enumerate([17,25,16,23,15,17,31,20,25],1):sh.column_dimensions[get_column_letter(c)].width=width
  sh.merge_cells('A1:I1');cell(sh,1,1,name+' · 수행검토결과',True);sh['A1'].font=Font(name='맑은 고딕',size=14,bold=True);sh.row_dimensions[1].height=32;sh.freeze_panes='A2';top=3
  def block(label,value,lc,fc,tc,at,fmt=None):
   text=str(value or '');lines=sum(max(1,math.ceil(len(line)/(62 if fc==2 else 60))) for line in text.split('\n'));n=max(1,math.ceil(lines*15/26));end=at+n-1
   for rr in range(at,end+1):sh.row_dimensions[rr].height=26
   if n>1:sh.merge_cells(start_row=at,start_column=lc,end_row=end,end_column=lc)
   cell(sh,at,lc,label,True,fill=grey if fc==7 else blue);sh.merge_cells(start_row=at,start_column=fc,end_row=end,end_column=tc);cell(sh,at,fc,value,fmt=fmt);return end+1
  for item in group:
   r=item['row'];p=r.get('profile') or {};ref=r.get('companyReference') or {};exp=r.get('experience');auto=r.get('companyExperience');analysis=r.get('analysis') or {}
   locations[r['id']]=(name,'B'+str(top));info=[('품명(사업명)',r['title']),('배정예산액',r.get('budget')),('공개·게시일시',date(r.get('date'))),('마감일시 / 예정월',r.get('planMonth') if r['source']=='plans' else date(r.get('deadline'))),('공고기관',r.get('announcer') or '미제공'),('수요·발주기관',r.get('organization')),('규격서 파일','\n'.join(d['name']+('' if d['status']=='ready' else ' (본문 확인 필요)') for d in r.get('documents',[]))),('검토결과',r.get('result') or '검토 대기'),('검토 판정',DECISIONS.get(r['decision'],'')),('검토확인',r.get('confirmation')),('검토상태',r.get('status')),('완료',(r.get('completedBy') or '')+(' · '+str(date(r.get('completedAt'))) if r.get('completedAt') else ''))]
   company='\n'.join([p.get('name',''),p.get('location',''),'등록면허·업종: '+(p.get('licenses') or '자료 미제공')+(' (증빙 확인)' if p.get('licensesVerified') else ' (미확인)'),'기업신용평가: '+(p.get('creditRating') or '자료 미제공')+' / 적용연도 '+(p.get('creditYear') or '미입력')+' / 유효기간 '+(p.get('creditValidUntil') or '미입력'),'신인도·벌점: '+(p.get('reputation') or '자료 미제공')+' / 적용연도 '+(p.get('reputationYear') or '미입력'),'회사 증빙: '+(', '.join(d['name'] for d in ref.get('documents',[])) or '첨부 대기')])
   criteria='\n'.join(['회사 자격: '+ref['label']+' v'+str(ref['serial'])+' (기준일 '+ref['effectiveDate']+')' if ref else '회사 공통 자격자료 미적용','실적 엑셀: '+exp['reference']['label']+' v'+str(exp['reference']['serial'])+' (기준일 '+exp['reference']['effectiveDate']+')' if exp else '실적 엑셀 미집계'])
   right=[('사책',r.get('sachek')),('분책',r.get('bunchaek')),('참가자격',r.get('qualifications')),('유사용역',r.get('similarServices')),('공동도급',r.get('jointVenture')),('전차',r.get('previousWork')),('회사 기준',company),('회사 실적 대조','\n'.join([('실적 대조 대기' if auto['count'] is None else '조건 일치 실적 후보 '+str(auto['count'])+'건')]+auto.get('notes',[])) if auto else '문서 조건 정리 후 대조'),('적용 기준자료',criteria),('실적 집계',item.get('experienceText','')),('검토 근거','\n\n'.join('['+e['documentName']+' · '+e['label']+']\n'+e['quote'] for e in analysis.get('evidence',[]))),('확인할 사항','\n'.join(analysis.get('warnings',[])))]
   left=right_at=top
   for label,value in info:left=block(label,value,1,2,5,left,'"₩"#,##0' if label=='배정예산액' else 'yyyy-mm-dd hh:mm' if isinstance(value,datetime.datetime) else None)
   for label,value in right:
    chunks=[value[i:i+28000] for i in range(0,len(value),28000)] if isinstance(value,str) and len(value)>28000 else [value]
    for i,part in enumerate(chunks):right_at=block(label+(' (계속)' if i else ''),part,6,7,9,right_at)
   top=max(left,right_at)+1
 for i,item in enumerate(items,4):
  r=item['row'];name,address=locations[r['id']];values=[i-3,r['title'],r.get('budget'),date(r.get('date')),r.get('organization'),r.get('result') or '검토 대기',date(r.get('date')) if r['source']=='bids' else '','','','',r.get('confirmation'),LABELS.get(r['source'],''),r.get('status'),r.get('completedBy'),date(r.get('completedAt')),r.get('link')]
  for c,v in enumerate(values,1):cell(s,i,c,v,fmt='#,##0' if c==3 else 'yyyy-mm-dd hh:mm' if c in [4,7,15] else None)
  s.cell(i,2).hyperlink=f"#'{name}'!{address}";s.cell(i,2).font=Font(name='맑은 고딕',size=10,color='0563C1',underline='single');s.row_dimensions[i].height=34
 if items:
  end=len(items)+4;cell(s,end,2,'예산 합계',True);cell(s,end,3,'=SUM(C4:C'+str(end-1)+')',True,fmt='#,##0');s.cell(end,3).value='=SUM(C4:C'+str(end-1)+')'
 s.auto_filter.ref='A3:P'+str(len(items)+3);out=io.BytesIO();w.save(out);return out.getvalue()
if __name__=='__main__':sys.stdout.buffer.write(export(json.loads(sys.stdin.buffer.read(128*1024*1024))))
