import json
from urllib.parse import parse_qs,urlsplit
from app import db,collectors,daegu
from test_core import isolated,params

HTML='''<html><h4 class="tit_h4">2027년 예산</h4><form><input name="CSRFToken" value="anonymous-test-token"></form>
<a class="filedownload" href="#none" fileName="2027_본예산안_1_4_세출예산서_일반회계.pdf">세출 총괄</a>
<a class="filedownload" href="#none" fileName="2027_본예산안_2_3_0_바_기후에너지환경국_세출.pdf">기후에너지환경국</a>
<a class="filedownload" href="#none" fileName="2027_본예산안_2_3_0_바_기후에너지환경국_세입.pdf">기후에너지환경국 세입</a>
<a class="filedownload" href="#none" fileName="2027_본예산안_2_3_마_맑은물추진단_세출_수질개선특별회계.pdf">수질개선 세출</a>
<a class="filedownload" href="#none" fileName="2026_본예산_2_3_세출.pdf">전년도</a>
<a class="filedownload" href="#none" fileName="2027_본예산안.pdf">구조 불명</a></html>'''

def test_daegu_lists_expenditure_only_and_keeps_draft_separate(monkeypatch):
    monkeypatch.setattr(collectors,'fetch',lambda u,limit=None,**kw:(HTML.encode(),{},u))
    agency={'id':'region-27','adapter':'daegu','budget_url':daegu.LISTING}
    p=params(agency_id='region-27',approval_status='예산안')
    result=collectors.discover(agency,p)
    assert len(result['candidates'])==2
    assert all(x['download_method']=='POST' and 'CSRF' not in x['url'] for x in result['candidates'])
    assert all('_2_' in x['filename'] and '세입' not in x['filename'] for x in result['candidates'])
    fixed=collectors.discover(agency,{**p,'approval_status':'확정'})
    assert fixed['candidates']==[] and '예산안' in fixed['note']

def test_daegu_download_submits_issued_token_with_same_session(monkeypatch):
    calls=[]
    def fake(url,limit=None,**kwargs):
        calls.append((url,kwargs))
        if kwargs.get('method')=='POST':return b'%PDF-fixture',{'content-type':'application/pdf'},url
        kwargs['session']['jumin.daegu.go.kr']={'JSESSIONID':'anonymous-session'}
        return HTML.encode(),{},url
    monkeypatch.setattr(collectors,'fetch',fake)
    f='2027_본예산안_2_3_0_바_기후에너지환경국_세출.pdf'
    from urllib.parse import urlencode
    url=daegu.DOWNLOAD+'?'+urlencode({'fileName':f,'gubunYear':2027,'gubun':'A'})
    assert collectors.resolve_file(url)[0].startswith(b'%PDF')
    submitted=calls[-1][1]
    assert submitted['form']['CSRFToken']=='anonymous-test-token'
    assert submitted['form']['fileName']==f
    assert submitted['session']['jumin.daegu.go.kr']['JSESSIONID']=='anonymous-session'

def test_daegu_seed_updates_existing_placeholder_without_duplicate():
    db.init()
    with db.connect() as c:
        rows=db.rows(c,'SELECT * FROM agencies WHERE id=?',('region-27',))
    assert len(rows)==1 and rows[0]['name']=='대구광역시 본청' and rows[0]['adapter']=='daegu'
