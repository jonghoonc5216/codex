"""All fixtures in this module are synthetic; never loaded into the normal user database."""
import io
import json
import zipfile
from copy import copy
from pathlib import Path
import pytest
from openpyxl import Workbook,load_workbook
from app import db,services,parsers,exporter

@pytest.fixture(autouse=True)
def isolated(tmp_path,monkeypatch):
    monkeypatch.setattr(db,'DATA',tmp_path)
    db.init()

def budget(rows=None,unit='천원',dept='산림과'):
    w=Workbook();s=w.active;s.title='가상검수자료'
    s.append([f'(단위:{unit})' if unit else '단위 미표기']);s.append(['사업명','예산액','전년도 예산액','비교증감','부서'])
    if rows is None:
        rows=[['관광지 정비사업',500000,450000,50000],['기본 및 실시설계 용역',80000,50000,30000],['조성공사',370000],['파크골프장 조성공사',300000],['파크골프장 유지관리',20000],['파크골프장 기본계획 수립',50000],['관광시설 타당성조사',None],['기본 계획수립',0],['계획 조사','50,000,000원×1식']]
    for r in rows:s.append((r+[None]*4)[:4]+[dept])
    b=io.BytesIO();w.save(b);return b.getvalue()

def params(**kw):return {'agency_id':'boseong','fiscal_year':2027,'budget_type':'본예산','revision_no':0,'approval_status':'확정',**kw}
def run(terms=None,**kw):return services.search({**params(),'agency_ids':['boseong'],'terms':terms or ['기본계획','실시설계','타당성','파크골프장'],**kw})
def hs(r):
    with db.connect() as c:return services.hits(c,r['id'])

def test_T01_to_T07_T19_direct_amounts():
    d=services.ingest(budget(),'synthetic.xlsx',params())
    assert d['parse_status']=='분석완료'
    h=hs(run());assert len(h)==6
    design=next(x for x in h if '실시설계' in x['raw_name'])
    assert design['amount_krw']==80000000 # not parent 500M, previous 50M or difference 30M
    assert all('조성공사' not in x['raw_name'] or '파크골프장' in x['raw_name'] for x in h)
    parkplan=next(x for x in h if '파크골프장 기본계획' in x['raw_name'])
    assert len(json.loads(parkplan['matched_terms']))==2
    assert next(x for x in h if '타당성' in x['raw_name'])['amount_krw'] is None
    assert next(x for x in h if '기본 계획수립' in x['raw_name'])['amount_krw']==0
    assert all(x['vat_status']=='미확인' for x in h)

def test_T01_space_AND_exclude():
    services.ingest(budget(),'test.xlsx',params())
    assert len(hs(run(['기본계획'],ignore_space=False)))==1
    assert len(hs(run(['기본계획'],ignore_space=True)))==2
    assert len(hs(run(['파크골프장','기본계획'],mode='AND')))==1
    assert len(hs(run(['파크골프장'],exclude=['유지관리'])))==2

@pytest.mark.parametrize('value,unit,expected',[('0','천원',0),(80000,'천원',80000000),(1.5,'백만원',1500000),('80,000',None,None),('50,000,000원×1식','천원',None),('-5','원',-5),('△5','천원',-5000),('1.1','원',None)])
def test_T07_money(value,unit,expected):assert parsers.money(value,unit)[0]==expected

def test_T07_missing_unit_formula_and_null():
    services.ingest(budget(unit=None),'missing.xlsx',params())
    assert all(x['amount_krw'] is None for x in hs(run()))
    assert parsers.money('50,000,000원×1식','원')[0] is None

def test_T08_T10_T18_completeness_and_keyword_research():
    services.ingest(budget(),'test.xlsx',params())
    with db.connect() as c:eid=services.edition(c,params())
    services.confirm_manifest(eid,{'expected_count':30,'completeness_evidence':'가상 부서목록 30개'})
    r=run(['없는문구']);assert r['status']=='부분검색'
    services.confirm_manifest(eid,{'expected_count':1,'completeness_evidence':'사용자가 원문 범위 확인한 통합본','expected_manifest':['test.xlsx']})
    r2=run(['없는문구']);assert r2['status']=='검색완료(미발견)' and r2['id']!=r['id']
    with db.connect() as c:assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==1

def test_T08_twenty_of_thirty_departments():
    for i in range(20):services.ingest(budget(rows=[[f'부서{i} 일반운영비',1000]],dept=f'가상부서{i}'),'dept'+str(i)+'.xlsx',params())
    with db.connect() as c:
        eid=services.edition(c,params());assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==20
    services.confirm_manifest(eid,{'expected_count':30,'completeness_evidence':'가상 부서 30개 중 20개만 확보한 검수 fixture'})
    assert run(['없는문구'])['status']=='부분검색'

def test_T11_confirmed_page_duplicate():
    a=budget();services.ingest(a,'all.xlsx',params())
    # Different ZIP metadata but exactly the same extracted page/table.
    w=load_workbook(io.BytesIO(a));w.properties.title='different document container';b=io.BytesIO();w.save(b)
    services.ingest(b.getvalue(),'department.xlsx',params())
    assert len(hs(run()))==6

def test_T12_distinct_departments():
    services.ingest(budget(dept='산림과'),'a.xlsx',params())
    services.ingest(budget(dept='체육과'),'b.xlsx',params())
    assert len(hs(run()))==12

def test_T13_editions_never_added():
    services.ingest(budget(),'a.xlsx',params())
    services.ingest(budget(rows=[['기본계획',100000]]),'b.xlsx',params(budget_type='추경',revision_no=1))
    assert len(hs(run()))==6
    assert hs(run(budget_type='추경',revision_no=1))[0]['amount_krw']==100000000

def test_T15_version_and_user_changes_survive():
    a=budget(rows=[['기본계획',80000]])
    first=services.ingest(a,'a.xlsx',params());iid=hs(run())[0]['id']
    services.review(iid,{'review_status':'채택','owner':'담당자','amount_override':0,'override_reason':'원문 확인에 따른 사용자 정정'})
    services.ingest(budget(rows=[['기본계획',90000]]),'a.xlsx',params())
    h=hs(run())[0]
    assert h['review_status']=='금액확인필요' and h['owner']=='담당자' and h['amount_override']==0 and h['previous_item_id']==iid
    with db.connect() as c:assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==2

def test_T16_template_export():
    services.ingest(budget(),'a.xlsx',params());r=run();h=hs(r)
    for it in h:services.review(it['id'],{'review_status':'채택'})
    out=exporter.export(r['id']);w=load_workbook(out);s=w.worksheets[0]
    original=load_workbook(db.ROOT/'templates'/'budget_template.xlsx').worksheets[0]
    assert 'A1:L1' in [str(x) for x in s.merged_cells.ranges]
    assert copy(s['C6'].font)==copy(original['C6'].font) and copy(s['C6'].border)==copy(original['C6'].border)
    assert s['L6'].value==80 and 'VAT' in s['L6'].comment.text
    assert s['L11'].value==0
    assert set(w.sheetnames[1:])=={'검색결과_상세','기관별_수집현황','검색조건'}
    assert '총예산' not in '|'.join(str(c.value) for row in w['검색결과_상세'] for c in row)
    strict=load_workbook(exporter.export(r['id'],strict_vat=True));assert strict.worksheets[0]['L6'].value is None

def test_T16_row_extension_no_formula_injection():
    services.ingest(budget(rows=[[f'기본계획 {i}',i] for i in range(60)]+[['=기본계획',1]]),'a.xlsx',params())
    r=run();out=exporter.export(r['id'],all_results=True);w=load_workbook(out)
    assert w.worksheets[0]['C65'].value=='기본계획 59'
    assert w.worksheets[0]['C65'].has_style
    assert exporter.safe('=HYPERLINK("bad")').startswith("'")

def test_T17_scanned_pdf_and_hwp():
    import fitz
    doc=fitz.open();doc.new_page();b=doc.tobytes();doc.close()
    d=services.ingest(b,'scan.pdf',params());assert d['parse_status']=='분석오류'
    assert run(['없는문구'])['status']=='부분검색'

def test_html_and_hwpx(tmp_path):
    html=b'<html><p>(\xeb\x8b\xa8\xec\x9c\x84:\xec\xb2\x9c\xec\x9b\x90)</p><table><tr><th>\xec\x82\xac\xec\x97\x85\xeb\xaa\x85</th><th>\xec\x98\x88\xec\x82\xb0\xec\x95\xa1</th></tr><tr><td>\xea\xb8\xb0\xeb\xb3\xb8\xea\xb3\x84\xed\x9a\x8d</td><td>80,000</td></tr></table></html>'
    services.ingest(html,'a.html',params());assert hs(run())[0]['amount_krw']==80000000
    b=io.BytesIO()
    xml='<section><p><t>(단위:천원)</t></p><tbl><tr><tc><t>사업명</t></tc><tc><t>예산액</t></tc></tr><tr><tc><t>타당성</t></tc><tc><t>20,000</t></tc></tr></tbl></section>'
    with zipfile.ZipFile(b,'w') as z:z.writestr('Contents/section0.xml',xml)
    services.ingest(b.getvalue(),'a.hwpx',params());assert hs(run(['타당성']))[0]['amount_krw']==20000000

def test_zip_traversal_and_invalid_type():
    b=io.BytesIO()
    with zipfile.ZipFile(b,'w') as z:z.writestr('../evil.pdf','bad')
    with pytest.raises(ValueError):services.ingest(b.getvalue(),'bad.zip',params())
    with pytest.raises(ValueError):services.ingest(b'<html>error</html>','bad.pdf',params())

def test_idempotent_upload():
    b=budget();a=services.ingest(b,'a.xlsx',params());again=services.ingest(b,'renamed.xlsx',params())
    assert a['document_id']==again['document_id'] and again['duplicate']

def test_scope_validation():
    with pytest.raises(ValueError):run(budget_type='추경',revision_no=0)
    with pytest.raises(ValueError):run(agency_ids=[],regions=[],nationwide=False)
