"""Find official budget-book menus independently of year-specific publication checks."""
import html,json,re,time
from html.parser import HTMLParser
from urllib.parse import urljoin,urlsplit,urlunsplit,quote
from . import collectors,parsers,db

def clean_url(url):
    p=urlsplit(html.unescape(url))
    return urlunsplit((p.scheme,p.netloc,quote(re.sub(r';jsessionid=[^/?;]+','',p.path,flags=re.I),safe='/%:@!$&\'()*+,;=-._~'),quote(p.query,safe='=&%/:?@!$\'()*+,;-._~'),''))

def score_label(label):
    text=re.sub(r'\s+','',html.unescape(label))
    if text in ('예산결산정보','예산/결산정보','예산ㆍ결산','예산및결산'):return 60
    if re.search(r'참여|설문|의견|알기쉬운|성인지|성과계획|결산|편성기준|업무추진|집행|운용상황|운영상황|의회|보도|뉴스|입찰|청장실|위원회|역대최대|억원.*편성|편성.*억원',text):return 0
    if re.search(r'세입.?세출.?예산서|사업예산서|예산서공개|예산서보기|예산서다운로드',text):return 100
    if '예산서' in text or re.fullmatch(r'(?:20\d{2}(?:년도?)?[-:]?)?(?:본예산|당초예산|[1-9]회추경)(?:\(?안\)?)?',text):return 95
    if re.search(r'예산정보|세입.?세출예산|예산공개|예산현황|연도별예산|예산안내|예산재정|20\d{2}년도?예산',text):return 85
    if text in ('예산','예산안','재정정보','재정현황','재정공개','재정살림','지방재정'):return 60
    if '재정정보공개' in text:return 60
    if re.search(r'대표.*(?:홈페이지|누리집)|(?:군청|시청|구청)홈페이지|홈페이지바로가기|메인홈페이지',text):return 25
    if re.search(r'(?:군청|시청|구청|누리집).*바로가기',text):return 20
    if text in ('정보공개','행정정보','정보공개/개방','정보공개ㆍ개방'):return 10
    if re.search(r'사이트맵|전체메뉴|누리집지도',text):return 15
    return 0

class MenuParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True);self.links=[];self.a=None;self.title='';self.in_title=False;self.scripts=[];self.texts=[];self.skip=0
    def handle_starttag(self,tag,attrs):
        at=dict(attrs)
        if tag=='title':self.in_title=True
        if tag in ('script','style'):self.skip+=1
        if tag=='script' and at.get('src'):self.scripts.append(at['src'])
        if tag=='img' and self.a:self.a['label']+=' '+at.get('alt','')
        if tag=='iframe' and at.get('src'):self.links.append(dict(url=at['src'],label='전체메뉴',tag='iframe'))
        if tag in ('a','button','option'):
            href=at.get('href') or at.get('value','')
            # Literal navigation only. Never execute page JavaScript.
            if not href or href.startswith(('javascript:','#')):
                m=re.search(r'(?:location(?:\.href)?|window\.open)\s*(?:=|\()\s*[\'"]([^\'"]+)',at.get('onclick',''))
                href=m[1] if m else href
            self.a={'url':href,'label':at.get('title','')+' ','tag':tag}
    def handle_data(self,text):
        if self.in_title:self.title+=text
        if self.a:self.a['label']+=text
        if not self.skip:self.texts.append(text)
    def handle_endtag(self,tag):
        if tag=='title':self.in_title=False
        if tag in ('script','style') and self.skip:self.skip-=1
        if self.a and tag==self.a['tag']:self.links.append(self.a);self.a=None

def parse(text):
    p=MenuParser();p.feed(text);return p

def same_site(url,home):
    u=urlsplit(url);h=urlsplit(home)
    host=(u.hostname or '').lower().removeprefix('www.');base=(h.hostname or '').lower().removeprefix('www.')
    return u.scheme in ('http','https') and (host==base or host.endswith('.'+base))

def page_valid(parser):
    title=re.sub(r'\s+',' ',parser.title).strip()
    if re.search(r'404|오류|에러|접근.?차단|접근.?불가|찾을.?수.?없|로봇|robot|captcha|access denied|not found',title,re.I):return False
    return bool(title or len(''.join(parser.texts))>200)

def find(agency,*,max_pages=12,timeout=9,seconds=65,fetcher=None):
    """Return evidence for a visited menu, with no publication conclusion or file downloads."""
    fetcher=fetcher or collectors.fetch
    home=agency['homepage_url'];start=agency.get('budget_url') or home
    if not start:return dict(agency_id=agency['id'],status='미확인',note='공식 홈페이지 주소 미등록',checked_at=db.now(),pages=[])
    queue=[(start,110 if agency.get('budget_url') else 0,'등록된 예산서 목록' if agency.get('budget_url') else '공식 홈페이지',home)]
    seen=set();pages=[];errors=[];best=None;began=time.monotonic()
    while queue and len(seen)<max_pages and time.monotonic()-began<seconds:
        queue.sort(key=lambda entry:-entry[1]);url,score,label,source=queue.pop(0);url=clean_url(url)
        if url in seen:continue
        seen.add(url)
        if re.search(r'\.(pdf|xlsx?|hwpx?|zip)(?:$|\?)|FileDown|download',url,re.I):continue
        try:
            raw,headers,final=fetcher(url,5*1024*1024,timeout=timeout,attempts=1)
            if 'pdf' in headers.get('content-type','') or raw[:4]==b'%PDF':continue
            final=clean_url(final);text=parsers.decode_html(raw);parser=parse(text)
            pages.append(dict(url=final,title=re.sub(r'\s+',' ',parser.title).strip(),label=label))
            redirects=re.findall(r'(?:location(?:\.href)?\s*=|location\.replace\s*\()\s*[\'"]([^\'"]+)',text)
            if not parser.links:redirects+=re.findall(r'(?:defaultUrl|url)\s*:\s*[\'"]([^\'"]+)',text)
            for dest in redirects:
                target=clean_url(urljoin(final,dest))
                if same_site(target,final) and target not in seen:queue.append((target,30,'공식 시작 화면 이동',final))
            if not page_valid(parser):continue
            title_score=max([score_label(t) for t in re.split(r'[|><:]|\s*-\s*',parser.title)]+[0])
            book_evidence=bool(re.search(r'본예산|세입.?세출|사업명세서',text)) and bool(re.search(r'20\d{2}년|\.pdf|FileDown|download',text,re.I))
            # Require a budget-book menu label and a budget-related destination title.
            if (score>=85 and title_score>=60) or (score>=60 and title_score>=60 and book_evidence):
                result=dict(agency_id=agency['id'],url=url,label=label.strip(),title=pages[-1]['title'],verified_at=db.now(),source=source,method='공식 메뉴 링크 및 예산 화면 제목 확인',score=min(score,100)+min(title_score,100))
                if not best or result['score']>best['score']:best=result
                if score>=95 and title_score>=95:break
            for link in parser.links:
                target=clean_url(urljoin(final,link['url']));rank=score_label(link['label'])
                if not rank or not same_site(target,final) or target in seen or target==final:continue
                # Prefer a recent year over archive menu entries, without requiring 2027.
                years=[int(y) for y in re.findall(r'20[0-3]\d',link['label'])]
                if years:rank-=max(0,2027-max(years))*.1
                if len(queue)<80:queue.append((target,rank,link['label'],final))
        except Exception as exc:errors.append(dict(url=url,error=str(exc)))
    if best:return {**best,'status':'확인','pages':pages,'errors':errors,'checked_at':db.now()}
    return dict(agency_id=agency['id'],status='미확인',note='공식 메뉴에서 예산서 화면을 확인하지 못함' if pages else '공식 사이트 접속 실패',pages=pages,errors=errors,checked_at=db.now())
