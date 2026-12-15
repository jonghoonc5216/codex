from copy import copy
import json
import re
import unicodedata
from openpyxl import load_workbook
from openpyxl.comments import Comment
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.workbook.properties import CalcProperties
from . import db, services

def safe(value):
    # Untrusted budget text must remain text, never an Excel formula or external link.
    if isinstance(value,str) and value.lstrip().startswith(('=','+','-','@')):
        return "'"+value
    return value

def sheet(w,name,headers,rs):
    s=w.create_sheet(name);s.append(headers)
    for row in rs:s.append([safe(v) for v in row])
    s.freeze_panes='A2';s.auto_filter.ref=s.dimensions;s.sheet_view.showGridLines=False
    for c in s[1]:c.font=Font(name='맑은 고딕',size=10,bold=True);c.fill=PatternFill('solid',fgColor='E8EDF2');c.alignment=Alignment(horizontal='center',vertical='center')
    for row in s.iter_rows(min_row=2):
        for c in row:c.font=Font(name='맑은 고딕',size=10);c.alignment=Alignment(vertical='center')
    for col in s.columns:
        letter=col[0].column_letter
        width=lambda v:sum(2 if unicodedata.east_asian_width(ch) in ('W','F') else 1 for ch in str(v or ''))
        s.column_dimensions[letter].width=min(85,max(14,max(width(c.value) for c in col)+5))
    s.row_dimensions[1].height=22
    s.page_setup.orientation='landscape';s.page_setup.fitToWidth=1;s.page_setup.fitToHeight=0
    s.print_title_rows='1:1';s.print_area=s.dimensions
    return s

def export(run_id,all_results=False,serial=False,strict_vat=False):
    with db.connect() as c:
        run=c.execute('SELECT * FROM search_runs WHERE id=?',(run_id,)).fetchone()
        if not run:raise ValueError('검색 실행 없음')
        hs=services.hits(c,run_id)
        status=db.rows(c,'''SELECT a.name,a.region_code,e.*,s.status search_status,s.hit_count,
          (SELECT count(*) FROM documents d WHERE d.edition_id=e.id AND d.latest=1) file_count,a.budget_url
          FROM search_run_agencies s JOIN budget_editions e ON e.id=s.edition_id JOIN agencies a ON a.id=e.agency_id WHERE s.run_id=?''',(run_id,))
    p=json.loads(run['scope_snapshot']);year=p['fiscal_year']
    w=load_workbook(db.ROOT/'templates'/'budget_template.xlsx')
    s=w.worksheets[0];s.title=re.sub(r'^\d{4}',str(year),s.title)
    s['A1']=re.sub(r'^\d{4}',str(year),str(s['A1'].value))
    originals=s.max_row
    style=[copy(s.cell(6,col)._style) for col in range(1,13)]
    height=s.row_dimensions[6].height
    # User template has no data-area merges; support a template revision that does.
    for rng in list(s.merged_cells.ranges):
        if rng.min_row>=6 and rng.min_col<=12:s.unmerge_cells(str(rng))
    for row in s.iter_rows(min_row=6,max_col=12):
        for cell in row:cell.value=None;cell.comment=None;cell.hyperlink=None
    selected=hs if all_results else [h for h in hs if h['review_status']=='채택' and h['latest']]
    if not strict_vat:s['L3']='(단위:백만원, 예산서 편성액, VAT 여부 별도 확인)'
    for idx,h in enumerate(selected,1):
        row=idx+5
        if row>originals:
            for col in range(1,13):s.cell(row,col)._style=copy(style[col-1])
            s.row_dimensions[row].height=height
        amount=h['amount_override'] if h['amount_override'] is not None else h['amount_krw']
        vals=[idx if serial else db.REGIONS.get(h['region_code'],h['region_code']),h['agency'],h['display_name_override'] or h['raw_name'],'지자체',h['previous_project'],h['tender_month'],h['bid_month'],h['tender_type'],h['owner'],h['department'],h['grade'],amount/1000000 if amount is not None and not strict_vat else None]
        for col,v in enumerate(vals,1):s.cell(row,col,safe(v))
        s.cell(row,12).number_format='#,##0.###'
        s.cell(row,12).comment=Comment(f"원문 편성액: {h['amount_raw']} {h['unit'] or '(단위 미확인)'}\nVAT: {h['vat_status']}\n금액상태: {h['amount_status']}\n정정액(원): {h['amount_override']} / 사유: {h['override_reason'] or ''}\n근거: {h['filename']} / {h['page']}쪽\n{h['source_url']}\n{h['file_url']}",'예산서 검색')
    last=max(6,len(selected)+5)
    s.print_area=f'A1:L{last}';s.print_title_rows='1:5'
    detail=sheet(w,'검색결과_상세',['지역','기관','연도','예산구분','확정상태','부서','원문 항목명','일치 키워드','편성액(원)','편성액(백만원)','VAT상태','검토상태','원문 페이지/시트','원문 파일명','공개 URL','파일 URL','금액신뢰상태','단위','위치','중복/겹침','정정금액(원)','정정사유','사용자 메모'],[
      [db.REGIONS.get(h['region_code']),h['agency'],h['fiscal_year'],h['budget_type']+str(h['revision_no'] or ''),h['approval_status'],h['department'],h['raw_name'],', '.join(json.loads(h['matched_terms'])),h['amount_krw'],h['amount_krw']/1000000 if h['amount_krw'] is not None else None,h['vat_status'],h['review_status'],h['page'],h['filename'],h['source_url'],h['file_url'],h['amount_status'],h['unit'],h['bbox_or_locator'],h['duplicate_status']+(' / 상하위 중복 가능' if h['overlap_flag'] else ''),h['amount_override'],h['override_reason'],h['memo']] for h in hs])
    for row in detail.iter_rows(min_row=2):
        for col in (15,16):
            cell=row[col-1]
            if cell.value and str(cell.value).startswith(('https://','http://')):cell.hyperlink=cell.value;cell.style='Hyperlink'
    sheet(w,'기관별_수집현황',['기관','지역','연도','예산구분','확정상태','수집상태','분석상태','검색상태','확보파일수','예상파일수','검색건수','마지막확인','오류사유','URL','완전성근거'],[
      [x['name'],db.REGIONS.get(x['region_code']),x['fiscal_year'],x['budget_type']+str(x['revision_no'] or ''),x['approval_status'],x['collection_status'],x['analysis_status'],x['search_status'],x['file_count'],x['expected_count'],x['hit_count'],x['checked_at'],x['error'],x['budget_url'],x['completeness_evidence']] for x in status])
    options=json.loads(run['options'])
    conditions=sheet(w,'검색조건',['항목','값'],[['실행 ID',run_id],['검색어',', '.join(json.loads(run['keyword_snapshot']))],['검색 방식',options.get('mode','OR')],['공백 무시','예' if options.get('ignore_space',True) else '아니오'],['제외어',', '.join(options.get('exclude',[]))],['대상기관',', '.join(x['name'] for x in status)],['예산서 구분',f"{year}년 {p.get('budget_type','본예산')} {p.get('revision_no') or ''} {p.get('approval_status','확정')}"],['실행시간(UTC)',run['started_at']],['검색상태',run['status']],['총괄 출력범위','전체 검색결과' if all_results else '채택된 현재 원문 항목'],['주의','상하위 금액은 자동 합산하지 않음. VAT 미확인액 임의 가감 없음.']])
    conditions.column_dimensions['B'].width=85
    for row in conditions.iter_rows(min_row=2):
        row[1].alignment=Alignment(vertical='center',wrap_text=True)
        count=sum(2 if unicodedata.east_asian_width(ch) in ('W','F') else 1 for ch in str(row[1].value or ''))
        conditions.row_dimensions[row[1].row].height=max(18,18*((count+79)//80))
    w.calculation=CalcProperties(calcMode='autoNoTable',iterate=True,iterateCount=100,iterateDelta=.001)
    out=db.DATA/'exports'/f'search_{run_id}_{"all" if all_results else "selected"}.xlsx'
    w.save(out);w.close()
    return out
