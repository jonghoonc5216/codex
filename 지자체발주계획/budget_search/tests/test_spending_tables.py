from pathlib import Path
import pytest
from app import db,collectors,parsers,spending_tables,services,publication
from test_core import isolated,params,budget


def links(text):
    p=collectors.Links();p.feed(text);p.flush();return p.links


def test_real_seongju_2027_manifest_has_only_44_spending_files():
    text=(Path(__file__).parent/'fixtures/seongju_2027.html').read_text(encoding='utf-8')
    fs=spending_tables.discover(text,'https://sj.go.kr/page.do?mnu_uid=1199',params(),links(text))
    assert len(fs)==44
    assert sum('/07-' in f['url'] for f in fs)==36 and sum('/09-' in f['url'] for f in fs)==8
    assert all('세출' in f['label'] and '세입' not in f['label'] for f in fs)
    assert not spending_tables.discover(text,'https://sj.go.kr/page.do?mnu_uid=1199',params(fiscal_year=2028),links(text))
    assert not spending_tables.discover(text,'https://sj.go.kr/page.do?mnu_uid=1199',params(approval_status='예산안'),links(text))


def test_same_table_structure_works_on_other_host_with_arbitrary_filenames():
    text='<title>2027 예산 | 다른군청</title><table><tr><th>2027년도 세입·세출 예산 사업명세서</th></tr><tr><td>세입예산사업명세서</td><td><a href="/tax.pdf">재무과</a></td></tr><tr><td rowspan="2">세출예산사업명세서(일반회계)</td><td><a href="/forest.pdf">산림과</a></td></tr><tr><td><a href="/park.pdf">공원과</a></td></tr><tr><td>세출총괄표</td><td><a href="/total.pdf">합계</a></td></tr></table>'
    fs=spending_tables.discover(text,'https://another.go.kr/list',params(),links(text))
    assert {f['filename'] for f in fs}=={'forest.pdf','park.pdf'}
    assert {f['department'] for f in fs}=={'산림과','공원과'}
    assert spending_tables.excluded_urls(text)=={'/tax.pdf','/total.pdf'}


def test_heading_and_list_layout_is_not_limited_to_table_cells():
    text='<title>2027년 본예산</title><h3>2027년 본예산</h3><h4>세입예산사업명세서</h4><a href="/tax.pdf">재무과</a><p class="h5">세출예산사업명세서(일반회계)</p><ul><li><a href="/forest.pdf">산림과</a></li></ul><h4>예산총괄</h4><a href="/summary.pdf">총괄</a>'
    fs=spending_tables.discover(text,'https://other.go.kr/list',params(),links(text))
    assert len(fs)==1 and fs[0]['filename']=='forest.pdf'


def test_draft_heading_cannot_be_saved_as_final():
    text='<title>2027년 본예산(안)</title><h3>2027년 본예산(안)</h3><h4>세출예산사업명세서</h4><a href="/forest.pdf">산림과</a>'
    assert not spending_tables.discover(text,'https://other.go.kr/list',params(),links(text))
    assert len(spending_tables.discover(text,'https://other.go.kr/list',params(approval_status='예산안'),links(text)))==1


def test_income_only_rows_cannot_leak_into_generic_attachment_fallback(monkeypatch):
    text='<title>2027년 본예산</title><h3>2027년 본예산</h3><table><tr><td>세입예산사업명세서</td><td><a href="/income.pdf">재무과</a></td></tr></table>'
    monkeypatch.setattr(collectors,'fetch',lambda u,*a,**kw:(text.encode(),{'content-type':'text/html'},u))
    a=dict(id='x',adapter='generic',homepage_url='https://other.go.kr',budget_url='https://other.go.kr/list')
    result=publication.generic(a,params())
    assert not result['candidates']


def test_old_stored_revenue_items_are_excluded_from_search():
    d=services.ingest(budget(),'old_income.xlsx',params())
    with db.connect() as c:c.execute('UPDATE document_pages SET text=? WHERE document_id=?',('세입예산사업명세서 2027년도 본예산',d['document_id']))
    r=services.search({**params(), 'agency_ids':['boseong'],'terms':['실시설계','파크골프장']})
    assert r['hit_count']==0
    services.ingest(budget(rows=[['실시설계 용역',1234]]),'spending.xlsx',params())
    r=services.search({**params(),'agency_ids':['boseong'],'terms':['실시설계']})
    assert r['hit_count']==1


@pytest.mark.parametrize('text,expected',[('세입예산사업명세서 2027년도 본예산',True),('세출예산사업명세서 2027년도 본예산',False),('2027년도 세입·세출예산서',False)])
def test_revenue_page_classification_does_not_drop_combined_cover(text,expected):
    assert parsers.is_revenue_page(text)==expected



def test_budget_information_label_is_not_mistaken_for_draft():
    text='<title>2027년 예산안내</title><h3>2027년 예산안내</h3><h4>세출예산사업명세서</h4><a href="/forest.pdf">산림과</a>'
    assert len(spending_tables.discover(text,'https://other.go.kr/list',params(),links(text)))==1
    assert not spending_tables.discover(text,'https://other.go.kr/list',params(approval_status='예산안'),links(text))


def test_saved_but_failed_document_never_counts_as_collection_complete():
    d=services.ingest(budget(),'a.xlsx',params())
    with db.connect() as c:
        c.execute("UPDATE documents SET parse_status='분석오류' WHERE id=?",(d['document_id'],))
        c.execute("UPDATE budget_editions SET expected_count=1,completeness_evidence='official manifest'")
        e=c.execute('SELECT id FROM budget_editions').fetchone()[0];services.refresh(c,e)
        assert c.execute('SELECT collection_status FROM budget_editions').fetchone()[0]=='부분수집'
