"""Official public source, 2026 Suncheon forest department, not a synthetic fixture."""
from app import db,services
from test_core import isolated

GOLD={
 '○간선임도신설사업실시설계용역':(21,58669000),
 '○산불진화임도신설사업실시설계용역':(21,14169000),
 '○작업임도신설사업등실시설계용역':(26,32400000),
 '○임도포장사업실시설계비':(28,11112000),
 '○숲길정비사업실시설계용역':(44,17750000),
 '○도립공원탐방로정비사업실시설계용역':(45,21782000)}

def test_official_pdf_six_direct_amounts():
    p={'agency_id':'suncheon','fiscal_year':2026,'budget_type':'본예산','revision_no':0,'approval_status':'확정'}
    pdf=db.ROOT/'docs'/'samples'/'suncheon_2026_forest.pdf'
    assert pdf.is_file()
    services.ingest(pdf.read_bytes(),pdf.name,p)
    result=services.search({**p,'agency_ids':['suncheon'],'terms':['실시설계'],'ignore_space':True})
    with db.connect() as c:hs=services.hits(c,result['id'])
    assert len(hs)==6
    assert {h['raw_name']:(h['page'],h['amount_krw']) for h in hs}==GOLD
    assert result['status']=='부분검색' # One department is not the entire agency.

def test_downloaded_pdf_wrong_year_never_creates_search_hits():
    p={'agency_id':'suncheon','fiscal_year':2027,'budget_type':'본예산','revision_no':0,'approval_status':'확정','verify_scope':True}
    pdf=db.ROOT/'docs'/'samples'/'suncheon_2026_forest.pdf'
    result=services.ingest(pdf.read_bytes(),pdf.name,p)
    assert result['parse_status']=='분석오류' and '회계연도' in result['error']
    search=services.search({**p,'agency_ids':['suncheon'],'terms':['실시설계']})
    assert search['hit_count']==0 and search['status']=='부분검색'
