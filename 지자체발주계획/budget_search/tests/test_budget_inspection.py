import pytest
from app import budget_inspection as inspection,budget_navigation as nav,db
from test_core import isolated

def test_missing_year_is_observation_of_visited_listing_only():
    html='<title>본예산 &lt; 2026년 &lt; 예산정보 - 강진군청</title><a href="/2026">2026년</a><a href="/2026/a.pdf">사업명세서</a>'
    r=inspection.assess(html,'https://official.go.kr/budget',2027)
    assert r['status']=='목록미등록'
    assert r['description']=='확인한 예산정보 화면에서 2027년 예산서 미등록'
    assert r['source_url'].endswith('/budget') and r['checked_at']
    assert '다른 회차' in r['details']['scope']

def test_year_menu_is_not_misreported_as_downloadable_book():
    r=inspection.assess('<title>예산서</title><a href="/2027">2027년</a>','https://official.go.kr/budget',2027)
    assert r['status']=='메뉴확인' and '첨부파일 확인 필요' in r['description']

def test_current_title_and_file_evidence():
    r=inspection.assess('<title>2027년 본예산안 | 예산정보</title><a href="/budget/2027/a.pdf">세출 사업명세서</a>','https://official.go.kr/budget',2027)
    assert r['status']=='게시확인' and r['details']['file_evidence'][0]['url']=='https://official.go.kr/budget/2027/a.pdf'

def test_homepage_or_error_is_never_missing_publication():
    for html in ('<title>강진군청</title><a href="/2026">2026년 보도자료</a>','<title>404 페이지 오류</title>'):
        with pytest.raises(ValueError):inspection.assess(html,'https://official.go.kr/',2027)

def test_unregistered_or_failed_url_never_gets_missing_year_label():
    a={'id':'boseong','homepage_url':'https://official.go.kr','budget_url':''}
    assert inspection.inspect(a,2027)['status']=='미확인'
    a['budget_url']='https://official.go.kr/budget'
    def failed(*args,**kwargs):raise ValueError('HTTP 403')
    result=inspection.inspect(a,2027,fetcher=failed)
    assert result['status']=='확인오류' and '미등록' not in result['description']

def test_navigation_follows_observed_budget_link_without_year_constraint():
    pages={'https://official.go.kr/':'<title>공식 홈페이지</title><a href="/intro/main">대표 누리집</a>',
           'https://official.go.kr/intro/main':'<title>공식 홈페이지</title><a href="/budget">예산정보</a>',
           'https://official.go.kr/budget':'<title>본예산 &lt; 2026년 &lt; 예산정보</title><a href="/2026/a.pdf">예산서</a>'}
    requested=[]
    def fetch(url,*args,**kwargs):requested.append(url);return pages[url].encode(),{'content-type':'text/html'},url
    result=nav.find({'id':'boseong','homepage_url':'https://official.go.kr/'},fetcher=fetch)
    assert result['status']=='확인' and result['url']=='https://official.go.kr/budget'
    assert all(not url.endswith('.pdf') for url in requested)

def test_script_literal_navigation_is_not_executed_and_url_is_encoded():
    pages={'https://official.go.kr/':'<title></title><script>location.href="/main"</script>',
           'https://official.go.kr/main':'<title>공식 홈페이지</title><a href="/예산">예산서</a>',
           'https://official.go.kr/%EC%98%88%EC%82%B0':'<title>예산서</title>'}
    def fetch(url,*args,**kwargs):return pages[url].encode(),{},url
    result=nav.find({'id':'boseong','homepage_url':'https://official.go.kr/'},fetcher=fetch)
    assert result['url'].endswith('%EC%98%88%EC%82%B0')

def test_inspections_are_year_scoped_and_do_not_change_collection():
    with db.connect() as c:
        for year in (2026,2027):
            result=inspection.assess(f'<title>{year}년 본예산 | 예산정보</title><a href="/a.pdf">명세서</a>','https://official.go.kr/budget',year)
            inspection.save(c,'boseong',result)
        assert c.execute('SELECT count(*) FROM budget_page_checks WHERE agency_id=?',('boseong',)).fetchone()[0]==2
        assert c.execute('SELECT count(*) FROM budget_editions').fetchone()[0]==2
        assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==0

def test_daegu_draft_is_identified_without_downloading_pdfs(monkeypatch):
    from app import daegu
    def discover(a,p):return dict(verified_scope=True,candidates=[{'source_url':'https://jumin.daegu.go.kr/list','label':'기획조정실'}] if p['approval_status']=='예산안' else [])
    monkeypatch.setattr(daegu,'discover',discover)
    a=dict(id='region-27',budget_url='https://jumin.daegu.go.kr/budget/information/informationBudgetBill.do',homepage_url='https://www.daegu.go.kr')
    result=inspection.inspect(a,2027)
    assert result['status']=='게시확인' and '본예산(안)' in result['description']
    assert result['details']['approval_status']=='예산안'

def test_recheck_resolves_missing_budget_menu_before_year_inspection(monkeypatch):
    from app import jobs
    a_id='local-27-중구'
    monkeypatch.setattr(nav,'find',lambda a,**kw:dict(status='확인',url='https://official.go.kr/budget'))
    monkeypatch.setattr(inspection,'inspect',lambda a,year:dict(fiscal_year=year,status='목록미등록',description='확인한 목록에서 2027년 예산서 미등록',source_url=a['budget_url'],checked_at=db.now(),details={}))
    job=jobs.create('inspection',dict(fiscal_year=2027,budget_type='본예산',revision_no=0,approval_status='확정'),[{'agency_id':a_id}])
    with db.connect() as c:
        c.execute('UPDATE agencies SET budget_url=? WHERE id=?',('',a_id))
        task=dict(c.execute('SELECT * FROM job_tasks WHERE job_id=?',(job['id'],)).fetchone())
    assert jobs.task_work(task)
    with db.connect() as c:
        assert c.execute('SELECT budget_url FROM agencies WHERE id=?',(a_id,)).fetchone()[0]=='https://official.go.kr/budget'
        assert c.execute('SELECT source_url FROM budget_page_checks WHERE agency_id=?',(a_id,)).fetchone()[0]=='https://official.go.kr/budget'
        assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==0


def test_recheck_replaces_previous_result_and_completion_time(monkeypatch):
    from app import jobs
    p=dict(fiscal_year=2027,budget_type='본예산',revision_no=0,approval_status='확정')
    with db.connect() as c:
        inspection.save(c,'boseong',dict(fiscal_year=2027,status='목록미등록',description='이전 결과',source_url='https://official.go.kr/old',checked_at='2026-12-07T01:00:00+00:00',details={}))
    monkeypatch.setattr(inspection,'inspect_scope',lambda a,p:dict(fiscal_year=2027,status='게시확인',description='2027년 예산서 게시 확인',source_url='https://official.go.kr/new',checked_at='2026-12-08T02:00:00+00:00',details={}))
    j=jobs.create('inspection',p,[{'agency_id':'boseong'}])
    with db.connect() as c:task=dict(c.execute('SELECT * FROM job_tasks WHERE job_id=?',(j['id'],)).fetchone())
    assert jobs.task_work(task)
    with db.connect() as c:
        row=c.execute('SELECT * FROM budget_page_checks WHERE agency_id=? AND fiscal_year=2027',('boseong',)).fetchone()
        assert row['checked_at']=='2026-12-08T02:00:00+00:00' and row['status']=='게시확인'
        assert row['source_url'].endswith('/new')


def test_failed_recheck_records_new_attempt_time_and_reason(monkeypatch):
    from app import jobs
    monkeypatch.setattr(inspection,'inspect_scope',lambda a,p:(_ for _ in ()).throw(ValueError('공식 사이트 연결 실패')))
    j=jobs.create('inspection',dict(fiscal_year=2027,budget_type='본예산',revision_no=0,approval_status='확정'),[{'agency_id':'boseong'}])
    with db.connect() as c:task=dict(c.execute('SELECT * FROM job_tasks WHERE job_id=?',(j['id'],)).fetchone())
    assert jobs.task_work(task)
    with db.connect() as c:
        row=c.execute('SELECT * FROM budget_page_checks WHERE agency_id=?',('boseong',)).fetchone()
        assert row['status']=='확인오류' and row['checked_at']
        assert '공식 사이트 연결 실패' in row['details']
        assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==0
