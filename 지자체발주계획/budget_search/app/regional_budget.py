"""Gangjin and Gwangyang: observed official edition navigation and spending files."""
import re
import time
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin,urlsplit,urlunsplit,unquote
from . import db,parsers,collectors,budget_navigation

HOSTS={'gangjin':'gangjin.go.kr','gwangyang':'gwangyang.go.kr'}
IDS={'local-46-강진군':'gangjin','local-46-광양시':'gwangyang'}

def kind_for(agency):
    kind=IDS.get(agency['id'])
    host=(urlsplit(agency.get('budget_url') or agency.get('homepage_url','')).hostname or '').removeprefix('www.')
    return kind if kind and host==HOSTS[kind] else None

def edition_from_title(title):
    compact=parsers.norm(title)
    year=re.search(r'(20\d{2})년',compact)
    if not year:return None
    rev=re.search(r'(?:제)?([1-9]\d*)회.*?추경|추경.*?(?:제)?([1-9]\d*)회',compact)
    if rev:bt='추경';revision=int(rev[1] or rev[2])
    elif '본예산' in compact or '당초예산' in compact:bt='본예산';revision=0
    else:return None
    return dict(fiscal_year=int(year[1]),budget_type=bt,revision_no=revision,approval_status='예산안' if re.search(r'예산(?:서)?(?:\(안\)|안(?!내))',compact) else '확정')

class Cells(HTMLParser):
    """Keep individual cell labels and carry rowspans so a download keeps its account."""
    def __init__(self):
        super().__init__(convert_charrefs=True);self.rows=[];self.row=None;self.cell=None;self.spans={};self.col=0
    def handle_starttag(self,tag,attrs):
        a=dict(attrs)
        if tag=='table':self.spans={}
        if tag=='tr':
            self.row={};self.col=0
            for col,(cell,left) in list(self.spans.items()):
                self.row[col]=cell
                if left<=1:del self.spans[col]
                else:self.spans[col]=(cell,left-1)
        if tag in ('td','th') and self.row is not None:
            while self.col in self.row:self.col+=1
            self.cell=dict(text='',links=[],col=self.col,rowspan=int(a.get('rowspan','1')),colspan=int(a.get('colspan','1')))
        if tag=='a' and self.cell is not None and a.get('href'):
            self.cell['links'].append(dict(url=a['href'],download='download' in a,title=a.get('title','')))
    def handle_data(self,text):
        if self.cell is not None:self.cell['text']+=text+' '
    def handle_endtag(self,tag):
        if tag in ('td','th') and self.cell is not None:
            cell=self.cell;cell['text']=' '.join(cell['text'].split())
            for col in range(cell['col'],cell['col']+cell['colspan']):
                self.row[col]=cell
                if cell['rowspan']>1:self.spans[col]=(cell,cell['rowspan']-1)
            self.col=cell['col']+cell['colspan'];self.cell=None
        if tag=='tr' and self.row is not None:
            self.rows.append([self.row[c] for c in sorted(self.row)]);self.row=None

def navigation(text,final):
    p=budget_navigation.parse(text)
    links=[(urljoin(final,l['url']),l['label']) for l in p.links if l['url']]
    for m in re.finditer(r'<li\b[^>]*onclick="[^"]*location\.href\s*=\s*\x27([^\x27]+)\x27[^"]*"[^>]*>(.*?)</li>',text,re.S|re.I):
        links.append((urljoin(final,m[1]),re.sub('<[^>]+>',' ',m[2])))
    return list(dict.fromkeys((budget_navigation.clean_url(u),' '.join(label.split())) for u,label in links if budget_navigation.same_site(u,final)))

def parse_files(kind,text,final):
    result=[];seen=set()
    if kind=='gangjin':
        p=collectors.Links();p.feed(text);p.flush()
        for link in p.links:
            title=link['title']
            if '/file_download/' not in link['url'] or '세출' not in title or any(x in title for x in ('총괄','세입','총칙','규모')):continue
            url=budget_navigation.clean_url(urljoin(final,link['url']))
            # The site's short-lived pkey belongs to an anonymous browser session.
            # Persist stable file identity; resolve the current public key on download.
            u=urlsplit(url);url=urlunsplit((u.scheme,u.netloc,u.path,'',''))
            if url in seen:continue
            parts=title.split('>');dept=re.sub(r'\(.*','',parts[-1]).strip();account=parts[0]
            if account=='특별회계' and len(parts)>2:account+=' / '+parts[1]
            filename=unquote(Path(urlsplit(url).path).name)
            result.append(dict(url=url,filename=filename,label=title,department=dept,account=account,source_url=final,download_method='SESSION'));seen.add(url)
    else:
        table=Cells();table.feed(text)
        for row in table.rows:
            context=' '.join(c['text'] for c in row)
            account='특별회계' if '특별회계' in context else '일반회계'
            for cell in row:
                own=parsers.norm(cell['text'])
                if not own or any(x in own for x in ('세입','총괄','규모','총칙')):continue
                if own in ('세출예산서','세출총괄표'):continue
                if not ('세출' in own or '세출' in context):continue
                if not re.search(r'과|실|단|소|센터|읍|면|동|세출',own):continue
                for link in cell['links']:
                    if 'boardDownload.es' not in link['url'] or not link['download']:continue
                    url=budget_navigation.clean_url(urljoin(final,link['url']))
                    if url in seen:continue
                    dept=cell['text'].strip()
                    result.append(dict(url=url,filename=re.sub(r'[^\w가-힣-]','_',dept)+'.pdf',label=context,department=dept,account=account,source_url=final));seen.add(url)
    return result

def discover(agency,p,fetcher=None):
    from .services import require_scope
    year,bt,rev,approval=require_scope(p);kind=kind_for(agency)
    if not kind:raise ValueError('전용 수집기 기관/공식 도메인 불일치')
    fetcher=fetcher or collectors.fetch
    start=agency['budget_url'];queue=[start];seen=set();observed=[]
    for _ in range(5):
        if not queue:break
        url=queue.pop(0)
        if url in seen:continue
        seen.add(url)
        raw,headers,final=fetcher(url,8*1024*1024);text=parsers.decode_html(raw);page=budget_navigation.parse(text);scope=edition_from_title(page.title)
        observed.append(dict(url=final,title=' '.join(page.title.split()),edition=scope))
        if scope==dict(fiscal_year=year,budget_type=bt,revision_no=rev,approval_status=approval):
            folder=db.DATA/'snapshots';folder.mkdir(parents=True,exist_ok=True)
            name=parsers.digest(text)+'.html';(folder/name).write_bytes(raw)
            files=parse_files(kind,text,final)
            return dict(agency_id=agency['id'],candidates=files,verified_scope=True,edition=scope,source_url=final,snapshot=name,observed=observed,note=f'{year}년 {bt} '+(f'{rev}회 ' if rev else '')+f'{approval} 페이지 제목 확인. 부서·읍면 및 특별회계 세출 원문 {len(files)}개. 총괄·세입·기금운용계획은 수집범위 제외이며 기관 전체 완전수집 판정과 별도.')
        # Follow only observed links: a year tab first, then that page's exact edition menu.
        links=navigation(text,final);ranked=[]
        for target,label in links:
            compact=parsers.norm(label)
            if target in seen:continue
            rank=0
            if str(year) in compact:rank=10
            if scope and scope['fiscal_year']==year:
                if bt=='본예산' and ('본예산' in compact or compact=='예산서'):rank=30
                if bt=='추경' and re.search(str(rev)+r'회.*추경',compact):rank=30
            if rank:ranked.append((rank,target))
        queue.extend(u for _,u in sorted(ranked,reverse=True) if u not in queue)
    return dict(agency_id=agency['id'],candidates=[],verified_scope=False,source_url=observed[-1]['url'] if observed else start,snapshot='',observed=observed,note=f'공식 메뉴에서 {year}년 {bt} {rev}회 {approval} 예산서 구분을 확인하지 못했습니다. 다른 예산서 구분의 파일을 대체 수집하지 않습니다.')

_sessions={}
def download_gangjin(candidate):
    source=candidate.get('source_url')
    if not source or not budget_navigation.same_site(source,candidate['url']):raise ValueError('강진군 공식 목록 출처가 필요합니다. 목록을 다시 확인하세요.')
    key=unquote(urlsplit(candidate['url']).path)
    for attempt in range(2):
        cached=_sessions.get(source)
        if not cached or time.monotonic()-cached['created']>240 or attempt:
            session={};raw,headers,final=collectors.fetch(source,8*1024*1024,session=session)
            parser=collectors.Links();parser.feed(parsers.decode_html(raw));parser.flush()
            urls={unquote(urlsplit(urljoin(final,l['url'])).path):urljoin(final,l['url']) for l in parser.links if '/file_download/' in l['url']}
            cached=dict(session=session,urls=urls,source=final,created=time.monotonic());_sessions[source]=cached
        url=cached['urls'].get(key)
        if not url:raise ValueError('강진군 공식 목록에서 해당 파일을 다시 찾지 못했습니다. 목록을 재확인하세요.')
        try:return collectors.fetch(url,session=cached['session'],referer=cached['source'])
        except ValueError as exc:
            if attempt or 'HTTP 403' not in str(exc):raise
    raise ValueError('강진군 공개 다운로드 세션 확인 실패')
