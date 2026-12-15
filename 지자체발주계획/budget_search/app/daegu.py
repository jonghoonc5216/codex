"""Daegu's public budget forms: retain ordinary anonymous cookies and the issued CSRF token."""
import re
from html.parser import HTMLParser
from urllib.parse import urlencode,urlsplit,parse_qs
from . import db,parsers,services,collectors

BASE='https://jumin.daegu.go.kr/budget/information/'
LISTING=BASE+'informationBudgetBill.do'
DOWNLOAD=BASE+'fileDownload.do'

class FormLinks(HTMLParser):
    def __init__(self):
        super().__init__();self.files=[];self.token=None;self.anchor=None
    def handle_starttag(self,tag,attrs):
        a=dict(attrs)
        if tag=='input' and a.get('name')=='CSRFToken':self.token=a.get('value')
        if tag=='a' and a.get('filename') and 'filedownload' in a.get('class','').split():self.anchor={'filename':a['filename'],'label':''}
    def handle_data(self,s):
        if self.anchor is not None:self.anchor['label']+=s
    def handle_endtag(self,tag):
        if tag=='a' and self.anchor is not None:self.files.append(self.anchor);self.anchor=None

@collectors.memo_listing
def load(year,gubun):
    from .collectors import fetch
    url=LISTING+'?'+urlencode({'gubunYear':year,'gubun':gubun})
    session={}
    raw,headers,final=fetch(url,8*1024*1024,session=session)
    text=parsers.decode_html(raw);p=FormLinks();p.feed(text)
    if not re.search(rf'<h4[^>]*>\s*{year}년\s*예산',text):raise ValueError('대구시 응답에서 선택 연도를 확인하지 못했습니다.')
    if not p.token:raise ValueError('대구시 공개 다운로드 양식의 CSRF 토큰을 확인하지 못했습니다.')
    return url,raw,p,session

def select_files(files,year,bt,rev,approval):
    selected=[]
    for f in files:
        name=f['filename']
        if any(c in name for c in ('/','\\')) or not name.lower().endswith('.pdf') or not name.startswith(str(year)+'_'):continue
        parts=name.split('_')
        if len(parts)<4:continue
        marker=parts[1]
        is_draft='안' in marker
        if is_draft!=(approval=='예산안'):continue
        if bt=='본예산':
            if marker not in ('본예산','본예산안'):continue
        else:
            if not re.search(rf'(?:{rev}회.*추경|추경.*{rev}회)',marker):continue
        # Section 1 consists of totals, budget summaries and carryovers, not the item ledger.
        if parts[2]!='2' or '세출' not in name or '세입' in name or '총괄' in name:continue
        selected.append(f)
    return selected

def discover(agency,params):
    year,bt,rev,approval=services.require_scope(params)
    gubun='A' if bt=='본예산' else 'C'+str(rev)
    url,raw,form,session=load(year,gubun)
    path=db.DATA/'snapshots';path.mkdir(parents=True,exist_ok=True)
    snap=path/(parsers.digest(parsers.decode_html(raw))+'.html');snap.write_bytes(raw)
    candidates=[]
    for f in select_files(form.files,year,bt,rev,approval):
        file_url=DOWNLOAD+'?'+urlencode({'fileName':f['filename'],'startGubun':'budetBill','gubunYear':year,'gubun':gubun})
        candidates.append({'url':file_url,'filename':f['filename'],'label':f['label'].strip() or f['filename'],'department':'','source_url':url,'download_method':'POST'})
    draft_count=sum('본예산안' in f['filename'] for f in form.files)
    note='공식 목록의 일반회계·기타특별회계 세출 사업명세서 대상입니다. 총괄표·세입은 제외하며, 공기업·기금의 별도 완전성은 확인 필요합니다.'
    if not candidates and approval=='확정' and draft_count:note=f'{year}년 공개 자료는 현재 본예산(안)입니다. 상단 확정 여부를 예산안으로 바꾸세요. 확정본으로 대체 수집하지 않았습니다.'
    return {'agency_id':agency['id'],'candidates':candidates,'snapshot':snap.name,'verified_scope':True,'note':note,'source_url':url}

def download(url):
    from .collectors import fetch
    q=parse_qs(urlsplit(url).query)
    name=q.get('fileName',[''])[0];year=int(q.get('gubunYear',['0'])[0]);gubun=q.get('gubun',[''])[0]
    if not 2000<=year<=2100 or not re.fullmatch(r'A|C\d+',gubun):raise ValueError('대구시 다운로드 예산서 구분 오류')
    source,raw,form,session=load(year,gubun)
    if name not in {f['filename'] for f in form.files}:raise ValueError('현재 공식 목록에 없는 대구시 원본 파일입니다.')
    return fetch(DOWNLOAD,method='POST',form={'CSRFToken':form.token,'fileName':name,'startGubun':'budetBill'},session=session)
