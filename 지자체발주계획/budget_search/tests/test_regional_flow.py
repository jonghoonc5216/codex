from pathlib import Path
import json,pytest
from app import db,services,jobs,publication,collectors,regional_budget,budget_inspection
from test_core import isolated,params,budget

FIXTURES=Path(__file__).parent/'fixtures'

def agency(aid):
    with db.connect() as c:return dict(c.execute('SELECT * FROM agencies WHERE id=?',(aid,)).fetchone())

def test_gangjin_listing_has_stable_spending_urls_and_account_scope():
    files=regional_budget.parse_files('gangjin',(FIXTURES/'gangjin_2026.html').read_text(encoding='utf-8'),'https://www.gangjin.go.kr/www/open_information/finance/budget')
    assert len(files)==46
    assert all('pkey=' not in f['url'] for f in files)
    assert any(f['department']=='산림과' for f in files)
    assert all('세입' not in f['label'] and '총괄' not in f['label'] for f in files)

def test_gwangyang_cells_carry_spending_rowspans_and_do_not_mix_departments():
    files=regional_budget.parse_files('gwangyang',(FIXTURES/'gwangyang_2026_main.html').read_text(encoding='utf-8'),'https://gwangyang.go.kr/menu.es?mid=a11202016201')
    assert len(files)==76 and len({f['url'] for f in files})==76
    assert files[0]['department']=='기획예산실' and files[1]['department']=='감사실'
    assert all('세입' not in f['department'] for f in files)
    assert any(f['account']=='특별회계' for f in files)

def test_2027_never_relabels_fixture_2026_as_requested_year():
    a=agency('local-46-강진군');raw=(FIXTURES/'gangjin_2026.html').read_bytes();requested=[]
    def fetch(url,*args,**kwargs):requested.append(url);return raw,{},url
    result=regional_budget.discover(a,params(fiscal_year=2027),fetcher=fetch)
    assert not result['candidates'] and not result['verified_scope']
    assert all('/file_download/' not in u for u in requested)

def test_title_is_exact_edition_and_does_not_confuse_budget_guide_with_draft():
    assert regional_budget.edition_from_title('2027년 본예산 | 예산안내')['approval_status']=='확정'
    assert regional_budget.edition_from_title('2027년 본예산(안)')['approval_status']=='예산안'
    assert regional_budget.edition_from_title('2027년 제2회 추경예산서')['revision_no']==2

def test_gangjin_download_uses_current_anonymous_session_and_fresh_key(monkeypatch):
    regional_budget._sessions.clear();calls=[]
    source='https://www.gangjin.go.kr/list';path='/ybscript.io/common/file_download/1/2/a.pdf'
    def fetch(url,*args,**kwargs):
        calls.append((url,kwargs))
        if url==source:
            kwargs['session']['www.gangjin.go.kr']={'anonymous':'test'}
            return f'<a href="{path}?pkey=fresh">PDF</a>'.encode(),{},source
        assert url.endswith('?pkey=fresh') and kwargs['referer']==source
        assert kwargs['session']['www.gangjin.go.kr']['anonymous']=='test'
        return b'%PDF-fixture',{},url
    monkeypatch.setattr(collectors,'fetch',fetch)
    result=regional_budget.download_gangjin({'url':'https://www.gangjin.go.kr'+path,'source_url':source})
    assert result[0].startswith(b'%PDF') and len(calls)==2

def test_page_inspection_updates_exact_approval_and_uncollected_state():
    a=agency('boseong');p=params(fiscal_year=2027)
    with db.connect() as c:
        publication.save_discovery(c,a,p,dict(candidates=[dict(url='https://official.go.kr/2027.pdf',filename='a.pdf')],verified_scope=True,source_url='https://official.go.kr/budget'))
        row=c.execute('SELECT * FROM budget_editions WHERE agency_id=?',('boseong',)).fetchone()
        assert row['approval_status']=='확정' and row['collection_status']=='공개·미수집' and row['expected_count']==1
        assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==0

def test_auto_collect_discovers_2027_draft_without_precheck_and_keeps_actual_scope(monkeypatch):
    files=[dict(url='https://official.go.kr/2027.xlsx',filename='2027.xlsx')]
    monkeypatch.setattr(collectors,'discover',lambda a,p:dict(candidates=files if p['fiscal_year']==2027 and p['approval_status']=='예산안' else [],verified_scope=True,note='공식 목록'))
    monkeypatch.setattr(collectors,'resolve_candidate',lambda f:(budget(),{},f['url']))
    result=publication.collect_selected(params(agency_ids=['boseong']))
    jid=result['jobs'][0]['id']
    with db.connect() as c:
        assert c.execute('SELECT type FROM jobs WHERE id=?',(jid,)).fetchone()[0]=='auto_collect'
        task=dict(c.execute('SELECT * FROM job_tasks WHERE job_id=?',(jid,)).fetchone())
    assert jobs.task_work(task)
    with db.connect() as c:
        e=c.execute('SELECT e.* FROM documents d JOIN budget_editions e ON e.id=d.edition_id').fetchone()
        assert e['fiscal_year']==2027 and e['approval_status']=='예산안'
        assert c.execute('SELECT count(*) FROM budget_items').fetchone()[0]>0

def test_missing_2027_files_stops_before_any_other_year_download(monkeypatch):
    monkeypatch.setattr(collectors,'discover',lambda a,p:dict(candidates=[],verified_scope=False,note='해당 연도 목록 미확인'))
    monkeypatch.setattr(collectors,'resolve_candidate',lambda f:pytest.fail('must not download previous year'))
    result=publication.collect_selected(params(agency_ids=['boseong']))
    with db.connect() as c:task=dict(c.execute('SELECT * FROM job_tasks WHERE job_id=?',(result['jobs'][0]['id'],)).fetchone())
    with pytest.raises(ValueError,match='다른 연도'):jobs.task_work(task)
    with db.connect() as c:assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==0
