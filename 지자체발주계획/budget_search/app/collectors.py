"""Public HTTP adapters. No access-control bypass; DNS is validated and pinned per request."""
import http.client
import socket
import ssl
import ipaddress
import time
import re
import json
import os
import threading
from contextlib import contextmanager
from functools import wraps
from urllib.parse import urlsplit,urljoin,unquote,urlencode
from html.parser import HTMLParser
from http.cookies import SimpleCookie
from pathlib import Path
from . import db,parsers

_last={}

def validate_url(url):
    p=urlsplit(url)
    if p.scheme not in ('http','https') or not p.hostname or p.username or p.password or p.port not in (None,80,443):raise ValueError('HTTP(S) 공개 URL만 허용 (80/443)')
    addresses=socket.getaddrinfo(p.hostname,p.port or (443 if p.scheme=='https' else 80),type=socket.SOCK_STREAM)
    ips=list(dict.fromkeys(x[4][0] for x in addresses))
    if not ips or any(not ipaddress.ip_address(ip).is_global for ip in ips):raise ValueError('내부망/로컬/예약 IP URL 차단')
    return p,ips[0]

_host_locks={};_host_locks_guard=threading.Lock();_listing=threading.local();_transfer=threading.local()

def _host_lock(host):
    key=host.lower().removeprefix('www.')
    with _host_locks_guard:return _host_locks.setdefault(key,threading.RLock())

def _remaining_timeout(timeout):
    state=getattr(_listing,'state',None)
    transfer=getattr(_transfer,'state',None)
    if transfer is not None:
        left=transfer['deadline']-time.monotonic()
        if left<=0:raise TimeoutError('원문 다운로드 시간 한도 초과. 미공개로 판단하지 않았으며 재시도할 수 있습니다.')
        timeout=min(timeout,max(.1,left))
    if state is None:return timeout
    left=state['deadline']-time.monotonic()
    if left<=0:raise TimeoutError('공식 목록 확인 시간 한도 초과. 미공개로 판단하지 않았으며 재시도할 수 있습니다.')
    return min(timeout,12,max(.1,left))

@contextmanager
def listing_session(seconds=75):
    if getattr(_listing,'state',None) is not None:
        yield _listing.state;return
    state=dict(cache={},deadline=time.monotonic()+seconds,requests=0,cache_hits=0)
    _listing.state=state
    try:yield state
    finally:_listing.state=None

def listing_operation(fn):
    @wraps(fn)
    def call(*args,**kwargs):
        with listing_session():return fn(*args,**kwargs)
    return call

class AutomaticCollectionDeferred(ValueError):pass

@contextmanager
def transfer_session(seconds=180):
    _transfer.state=dict(deadline=time.monotonic()+seconds,limit=max(1,min(512,int(os.environ.get('BUDGET_AUTO_FILE_MB','64'))))*1024*1024)
    try:yield
    finally:_transfer.state=None

def limit_error():
    if getattr(_transfer,'state',None) is not None:return AutomaticCollectionDeferred('자동수집 용량 한도 초과 · 이미지 여부 미확인. 공개 확인은 유지하며 원문 링크에서 수동 확인하세요.')
    return ValueError('다운로드 용량 제한 초과')

def memo_listing(fn):
    @wraps(fn)
    def call(*args,**kwargs):
        state=getattr(_listing,'state',None)
        if state is None:return fn(*args,**kwargs)
        key=(fn.__module__,fn.__name__,args,tuple(sorted(kwargs.items())))
        memo=state.setdefault('parsed',{})
        if key not in memo:memo[key]=fn(*args,**kwargs)
        else:state['cache_hits']+=1
        return memo[key]
    return call

def fetch(url,limit=parsers.MAX_FILE,*,method='GET',form=None,session=None,timeout=25,attempts=3,referer=None,destination=None,progress=None):
    state=getattr(_listing,'state',None)
    transfer=getattr(_transfer,'state',None)
    if transfer is not None:
        _remaining_timeout(timeout);limit=min(limit,transfer['limit'])
    cacheable=state is not None and method=='GET' and form is None and session is None and destination is None
    key=(url,referer)
    if cacheable and key in state['cache']:
        result=state['cache'][key]
        if len(result[0])>limit:raise limit_error()
        state['cache_hits']+=1;return result
    if state is not None:
        _remaining_timeout(timeout);attempts=min(attempts,2);state['requests']+=1
    try:result=_fetch_uncached(url,limit,method=method,form=form,session=session,timeout=timeout,attempts=attempts,referer=referer,destination=destination,progress=progress)
    except Exception:
        if destination is not None:Path(destination).unlink(missing_ok=True)
        raise
    if cacheable and len(state['cache'])<16 and len(result[0])<=8*1024*1024 and ('html' in result[1].get('content-type','').lower() or result[0].lstrip().lower().startswith((b'<!doctype html',b'<html'))):state['cache'][key]=result
    return result

def _fetch_uncached(url,limit=parsers.MAX_FILE,*,method='GET',form=None,session=None,timeout=25,attempts=3,referer=None,destination=None,progress=None):
    for redirect in range(6):
        p,ip=validate_url(url);host=p.hostname;port=p.port or (443 if p.scheme=='https' else 80)
        with _host_lock(host):
            rate_host=host.lower().removeprefix('www.')
            result=None
            for attempt in range(attempts):
                delay=max(0,float(os.environ.get('BUDGET_REQUEST_INTERVAL','1'))-(time.monotonic()-_last.get(rate_host,0)))
                if delay:time.sleep(delay)
                request_timeout=_remaining_timeout(timeout)
                sink=None
                conn=http.client.HTTPSConnection(host,port,timeout=request_timeout,context=ssl.create_default_context()) if p.scheme=='https' else http.client.HTTPConnection(host,port,timeout=request_timeout)
                # Preserve original hostname for Host/TLS while connecting only to the validated IP.
                conn._create_connection=lambda address,timeout=request_timeout,source_address=None:socket.create_connection((ip,port),timeout,source_address)
                try:
                    _last[rate_host]=time.monotonic()
                    request_headers={'User-Agent':'LocalBudgetSearch/1.0 (+local research tool)','Accept':'*/*'}
                    if referer:request_headers['Referer']=referer
                    body=urlencode(form).encode('utf-8') if form is not None else None
                    if body is not None:request_headers['Content-Type']='application/x-www-form-urlencoded'
                    if session is not None and session.get(host):request_headers['Cookie']='; '.join(k+'='+v for k,v in session[host].items())
                    conn.request(method,(p.path or '/')+('?' +p.query if p.query else ''),body=body,headers=request_headers)
                    response=conn.getresponse();headers={k.lower():v for k,v in response.getheaders()}
                    if session is not None:
                        for k,v in response.getheaders():
                            if k.lower()=='set-cookie':
                                cookie=SimpleCookie();cookie.load(v)
                                for name,morsel in cookie.items():session.setdefault(host,{})[name]=morsel.value
                    if response.status in (301,302,303,307,308):
                        location=headers.get('location')
                        if not location:raise ValueError('위치 없는 리다이렉트')
                        url=urljoin(url,location)
                        if response.status in (301,302,303):method='GET';form=None
                        result='redirect';break
                    if response.status>=400:
                        if response.status in (429,500,502,503,504) and attempt<attempts-1:time.sleep(1+attempt);continue
                        raise ValueError(f'HTTP {response.status}: {url}')
                    if int(headers.get('content-length','0'))>limit:raise limit_error()
                    parts=[];size=0
                    if destination is not None:sink=Path(destination).open('wb')
                    while True:
                        remaining=_remaining_timeout(timeout)
                        if getattr(conn,'sock',None):conn.sock.settimeout(remaining)
                        chunk=response.read(min(65536,limit-size+1))
                        if not chunk:break
                        if sink:sink.write(chunk)
                        else:parts.append(chunk)
                        size+=len(chunk)
                        if progress:progress(size,int(headers.get('content-length','0')) or None)
                        if size>limit:raise limit_error()
                    if headers.get('content-length') and size!=int(headers['content-length']):raise OSError('원문 다운로드가 중간에 끊겼습니다. 저장 완료로 처리하지 않았습니다.')
                    return (Path(destination) if sink else b''.join(parts)),headers,url
                except (OSError,http.client.HTTPException):
                    if attempt==attempts-1:raise
                    time.sleep(1+attempt)
                finally:
                    if sink:sink.close()
                    conn.close()
        if result!='redirect':raise ValueError('다운로드 재시도 실패')
    raise ValueError('리다이렉트 횟수 제한')

class Links(HTMLParser):
    def __init__(self):
        super().__init__();self.links=[];self.anchor=None;self.block=[];self.in_block=False;self.block_text='';self.heading='';self.heading_tag=None;self.heading_text=''
    def handle_starttag(self,tag,attrs):
        at=dict(attrs)
        if re.fullmatch('h[1-6]',tag):self.heading_tag=tag;self.heading_text=''
        if tag in ('tr','li'):
            self.flush();self.in_block=True;self.block_text=''
        if tag=='a' and at.get('href'):
            self.anchor={'url':at['href'],'title':at.get('title',''),'text':'','heading':self.heading}
    def handle_data(self,s):
        if self.anchor:self.anchor['text']+=s
        if self.in_block:self.block_text+=s+' '
        if self.heading_tag:self.heading_text+=s
    def handle_endtag(self,tag):
        if tag==self.heading_tag:self.heading=self.heading_text.strip();self.heading_tag=None
        if tag=='a' and self.anchor:
            if self.in_block:self.block.append(self.anchor)
            else:self.links.append({**self.anchor,'context':''})
            self.anchor=None
        if tag in ('tr','li'):self.flush();self.in_block=False
    def flush(self):
        for a in self.block:self.links.append({**a,'context':self.block_text.strip()})
        self.block=[]

@listing_operation
def discover(agency,p):
    from . import regional_budget
    if regional_budget.kind_for(agency):return regional_budget.discover(agency,p)
    if agency['adapter']=='generic':
        from . import publication
        found=publication.generic(agency,p)
        if found.get('candidates'):return found
    if agency['adapter']=='daegu':
        from .daegu import discover as discover_daegu
        return discover_daegu(agency,p)
    url=agency['budget_url']
    if not url:raise ValueError('예산서 목록 URL 미등록 (공개 여부는 미확인)')
    raw,headers,final=fetch(url,8*1024*1024);text=parsers.decode_html(raw)
    snapshots=db.DATA/'snapshots';snapshots.mkdir(exist_ok=True)
    snap=snapshots/(parsers.digest(text)+'.html');snap.write_bytes(raw)
    parser=Links();parser.feed(text);parser.flush()
    year,bt,rev,approval=__import__('app.services',fromlist=['require_scope']).require_scope(p)
    adapter=agency['adapter'];candidates=[];seen=set()
    if adapter=='generic':
        from . import spending_tables
        banned=spending_tables.excluded_urls(text);parser.links=[l for l in parser.links if l['url'] not in banned]
    for link in parser.links:
        fileurl=urljoin(final,link['url']);u=urlsplit(fileurl)
        if u.scheme not in ('http','https') or u.hostname!=urlsplit(final).hostname:continue
        label=' '.join((link['title'],link['text'],link['context'],link['heading']))
        name=(link['text'] if link['text'].strip() not in ('다운','다운로드','보기','바로보기') else link['context']).strip()
        selected=False
        if adapter=='jeonnam':
            token=f'{year}년 '+('본예산' if bt=='본예산' else f'{rev}회 추경')
            selected=approval=='확정' and token in link['title'] and '세출예산서' in link['title']
        elif adapter=='boseong':
            # This observed path currently publishes 2026. Never relabel it 2027.
            if year!=2026 or approval!='확정' or not re.search(r'<caption[^>]*>\s*2026년\s*예산서',text):continue
            prefix='본예산' if bt=='본예산' else f'{rev}회추경'
            title=link['title']
            selected=title.startswith(prefix+' ') and not any(x in title for x in ('세입','총괄','총칙','예산규모')) and bool(re.search(r'과|실|센터|사업소|세출',title))
        elif adapter=='suncheon':
            if year!=2026 or bt!='본예산' or approval!='확정':continue
            selected=bool(re.search(r'/news_2026_1/t\d+\.pdf$',u.path))
        elif adapter=='imsil':
            if year!=2026 or bt!='본예산' or approval!='확정' or not re.search(r'2026년\s*본예산',text):continue
            selected='download.imsil' in u.path and '세출예산사업명세서' in link['heading']
        else:
            # Generic results are candidates for explicit operator review, never evidence of completeness.
            downloadable=bool(re.search(r'\.(pdf|xlsx|hwpx|hwp|zip)$',u.path,re.I) or re.search('download|SynapViewer',u.path,re.I))
            selected=downloadable and not any(x in label for x in ('세입','총괄','예산총칙'))
            if 'AdbeRd' in u.path or '설치' in label:selected=False
        if selected and fileurl not in seen:
            seen.add(fileurl)
            ext=Path(u.path).suffix.lower()
            filename=unquote(Path(u.path).name) if ext in ('.pdf','.xlsx','.hwpx','.hwp','.zip') else re.sub(r'[^\w가-힣-]','_',name)[:80]+'.pdf'
            dept=re.search(r'([가-힣]+(?:과|실|센터|사업소))',link['title']+' '+link['context'])
            candidates.append(dict(url=fileurl,filename=filename,label=label.strip(),department=dept.group(1) if dept else '',source_url=final))
    return {'agency_id':agency['id'],'candidates':candidates,'snapshot':snap.name,'verified_scope':adapter in ('jeonnam','boseong','suncheon','imsil'),'note':'목록 후보입니다. 연도·회차·예산안/확정과 누락 부서·회계 확인 후 선택하세요. 자동 완전성 확정 없음.'}

def resolve_file(url):
    if urlsplit(url).hostname=='jumin.daegu.go.kr' and urlsplit(url).path=='/budget/information/fileDownload.do':
        from .daegu import download
        return download(url)
    raw,headers,final=fetch(url)
    if 'html' in headers.get('content-type','') and 'SynapViewer' in url:
        p=Links();p.feed(parsers.decode_html(raw));p.flush()
        options=[urljoin(final,x['url']) for x in p.links if 'download' in x['url'].lower()]
        if len(options)!=1:raise ValueError('웹뷰어 원본 다운로드 URL 자동 식별 실패: 원본 파일 URL을 직접 등록하세요.')
        return fetch(options[0])
    return raw,headers,final

def resolve_candidate(candidate):
    if (urlsplit(candidate['url']).hostname or '').removeprefix('www.')=='gangjin.go.kr' and '/file_download/' in urlsplit(candidate['url']).path:
        from .regional_budget import download_gangjin
        return download_gangjin(candidate)
    return resolve_file(candidate['url'])

def lo_fin_import(year):
    key=os.environ.get('LOFIN_API_KEY')
    if not key:raise ValueError('LOFIN_API_KEY 환경변수에 지방재정365 인증키가 필요합니다.')
    imported=0
    for page in range(1,21):
        url='https://www.lofin365.go.kr/lf/hub/BUDLK?'+urlencode({'KEY':key,'Type':'json','pIndex':page,'pSize':100,'fyr':year})
        try:b,_,_=fetch(url,8*1024*1024)
        except Exception:raise ValueError('지방재정365 API 접속 실패 (키는 로그에 기록하지 않음)')
        obj=json.loads(b);blocks=obj.get('BUDLK',[])
        rs=[r for block in blocks for r in block.get('row',[])]
        if not rs:
            if page==1:raise ValueError('API 응답에 BUDLK.row가 없습니다. 키·사양·공개연도를 확인하세요.')
            break
        with db.connect() as c:
            for r in rs:
                code=str(r['laf_cd']);name=r['laf_hg_nm'];region=r.get('wa_laf_hg_nm','')
                rc=next((k for k,v in db.REGIONS.items() if v==region),None)
                if rc is None:continue
                existing=c.execute('SELECT id FROM agencies WHERE official_code=?',(code,)).fetchone()
                aid=existing[0] if existing else 'official-'+code
                c.execute('INSERT INTO agencies(id,official_code,name,region_code,type,budget_url,source,verified_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,budget_url=excluded.budget_url,source=excluded.source,verified_at=excluded.verified_at',
                  (aid,code,name,rc,'광역' if '본청' in name else '기초',r['lnk_url_nm'],'지방재정365 BUDLK / 회계연도 '+str(year),db.now()))
                imported+=1
    return {'imported':imported,'warning':'API 원자료 기관명/공식코드 대조 후 초기 지역본청 자리표시자 비활성화 필요. 행정시·일반구는 가져오지 마세요.'}


def download_candidate(candidate,progress=None):
    if candidate.get('download_method')=='GET_STREAM':
        import uuid
        staging=db.DATA/'staging';staging.mkdir(parents=True,exist_ok=True)
        path=staging/('download-'+uuid.uuid4().hex)
        return fetch(candidate['url'],destination=path,referer=candidate.get('source_url'),progress=progress)
    return resolve_candidate(candidate)
