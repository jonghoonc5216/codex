import pytest
from app import db,publication,collectors
from test_core import isolated,params

@pytest.mark.parametrize('budget,home,checks,label,url',[
 ('https://a.go.kr/budget?year=2027','https://a.go.kr',[],'예산정보','https://a.go.kr/budget?year=2027'),
 ('','https://a.go.kr',[],'홈페이지(메인)','https://a.go.kr'),
 ('https://www.a.go.kr/','http://a.go.kr',[],'홈페이지(메인)','http://a.go.kr'),
 ('https://a.go.kr/main.do','https://a.go.kr',[],'홈페이지(메인)','https://a.go.kr'),
 ('','https://a.go.kr',[{'source_url':'https://a.go.kr/index.do?menu_id=123','status':'공개'}],'예산정보','https://a.go.kr/index.do?menu_id=123'),
 ('','https://a.go.kr',[{'source_url':'https://a.go.kr/main.do','status':'공개'}],'홈페이지(메인)','https://a.go.kr'),
])
def test_budget_link_and_explicit_main_fallback(budget,home,checks,label,url):
    assert publication.official_link({'budget_url':budget,'homepage_url':home},checks)==dict(label=label,url=url)

def test_budget_menu_saved_even_without_current_year_files(monkeypatch):
    with db.connect() as c:
        c.execute("UPDATE agencies SET homepage_url='https://official.go.kr/',budget_url='',adapter='generic' WHERE id='local-27-남구'")
        a=dict(c.execute("SELECT * FROM agencies WHERE id='local-27-남구'").fetchone())
    pages={'https://official.go.kr/':'<a href="/budget/list">예산정보</a>','https://official.go.kr/budget/list':'<h1>예산정보</h1><p>등록된 예산서 없음</p>'}
    requested=[]
    def fetch(url,*args,**kwargs):
        requested.append(url)
        return pages[url].encode(),{'content-type':'text/html'},url
    monkeypatch.setattr(collectors,'fetch',fetch)
    result=publication.check(a,params(agency_id=a['id']))
    assert result['status']=='미확인'
    with db.connect() as c:
        current=dict(c.execute('SELECT * FROM agencies WHERE id=?',(a['id'],)).fetchone())
        assert current['budget_url']=='https://official.go.kr/budget/list'
        assert publication.official_link(current)['label']=='예산정보'
        assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==0
    assert requested==list(pages)
