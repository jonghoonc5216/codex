"""Observe publication listings for a requested year without downloading budget books."""
import re,json
from urllib.parse import urlsplit,urljoin
from . import db,collectors,parsers,budget_navigation

def assess(text,url,year):
    page=budget_navigation.parse(text);title=re.sub(r'\s+',' ',page.title).strip()
    if not budget_navigation.page_valid(page):raise ValueError('정상 예산정보 화면을 확인하지 못했습니다.')
    if not any(budget_navigation.score_label(x)>=60 for x in re.split(r'[|><:]|\s*-\s*',title)):
        raise ValueError('도착 화면에서 예산정보 제목을 확인하지 못했습니다.')
    links=page.links;year=str(year)
    title_year=year in title
    year_menus=[l for l in links if year in l['label'] and (budget_navigation.score_label(l['label'])>=85 or re.fullmatch(r'\s*'+year+r'\s*년?\s*',l['label']))]
    file_links=[l for l in links if re.search(r'\.(pdf|hwpx?|xlsx?|zip)(?:$|\?)|download|filedown',l['url'],re.I)]
    matching_files=[l for l in file_links if year in l['label'] and re.search(r'예산|세출|일반회계|특별회계',l['label'])]
    if matching_files or (title_year and file_links):
        status='게시확인';description=f'{year}년 예산서 게시 확인 (목록의 원문 링크 확인)'
    elif title_year or year_menus:
        status='메뉴확인';description=f'{year}년 예산 메뉴 확인 (원문 첨부파일 확인 필요)'
    elif re.search(r'20\d{2}',title) or any(re.search(r'20\d{2}년',l['label']) for l in links):
        status='목록미등록';description=f'확인한 예산정보 화면에서 {year}년 예산서 미등록'
    else:
        status='미확인';description=f'{year}년 예산서 게시 여부 미확인 (예산정보 화면 확인)'
    return dict(fiscal_year=int(year),status=status,description=description,source_url=url,checked_at=db.now(),details=dict(page_title=title,matching_file_links=len(matching_files),year_menu_count=len(year_menus),file_evidence=[dict(label=l['label'].strip(),url=urljoin(url,l['url'])) for l in (matching_files or file_links)[:10]],scope='확인한 목록 화면 기준. 다른 회차·게시판 및 동적·페이지 나눔 자료는 별도 확인 필요.'))

def inspect(agency,year,*,timeout=12,fetcher=None):
    url=agency.get('budget_url','')
    if not url:
        return dict(fiscal_year=int(year),status='미확인',description=f'{year}년 예산서 미확인 (예산정보 화면 주소 확인 필요)',source_url=agency['homepage_url'],checked_at=db.now(),details={})
    try:
        if fetcher is None and urlsplit(url).hostname=='jumin.daegu.go.kr' and agency['id']=='region-27':
            from . import daegu
            for approval in ('확정','예산안'):
                found=daegu.discover(agency,dict(fiscal_year=int(year),budget_type='본예산',revision_no=0,approval_status=approval))
                if found.get('verified_scope') and found.get('candidates'):
                    files=found['candidates'];source=files[0].get('source_url',url)
                    return dict(fiscal_year=int(year),status='게시확인',description=f'{year}년 본예산'+('(안)' if approval=='예산안' else '')+f' 게시 확인 ({len(files)}개 원문 링크)',source_url=source,checked_at=db.now(),details=dict(page_title='대구광역시 세입세출예산서',approval_status=approval,matching_file_links=len(files),file_evidence=[dict(label=f.get('label',f.get('filename','원문')),url=f.get('source_url',url)) for f in files[:3]],scope='공식 목록 전용 수집기로 연도·본예산·확정/예산안을 구분해 원문 링크를 확인. 기금·공기업 전체 완전수집 판단과 별도.'))
        raw,headers,final=(fetcher or collectors.fetch)(url,5*1024*1024,timeout=timeout,attempts=1)
        if raw[:4]==b'%PDF':raise ValueError('예산서 목록이 아닌 PDF 링크입니다.')
        result=assess(parsers.decode_html(raw),budget_navigation.clean_url(final),year)
        folder=db.DATA/'snapshots';folder.mkdir(parents=True,exist_ok=True)
        name=parsers.digest(parsers.decode_html(raw))+'.html';(folder/name).write_bytes(raw);result['details']['snapshot']=name
        return result
    except Exception as exc:
        return dict(fiscal_year=int(year),status='확인오류',description=f'{year}년 예산서 확인 실패 (접속·화면 확인 오류)',source_url=url,checked_at=db.now(),details={'error':str(exc)})

def save(c,agency_id,result,*,sync_publication=True):
    c.execute('INSERT INTO budget_page_checks(agency_id,fiscal_year,status,description,source_url,checked_at,details) VALUES(?,?,?,?,?,?,?) ON CONFLICT(agency_id,fiscal_year) DO UPDATE SET status=excluded.status,description=excluded.description,source_url=excluded.source_url,checked_at=excluded.checked_at,details=excluded.details',
        (agency_id,result['fiscal_year'],result['status'],result['description'],result['source_url'],result['checked_at'],db.dumps(result.get('details',{}))))
    if not sync_publication:return
    from . import publication,regional_budget
    agency=c.execute('SELECT * FROM agencies WHERE id=?',(agency_id,)).fetchone()
    if not agency:return
    details=result.get('details',{})
    observations=details.get('edition_observations',[])
    for observation in observations:
        publication.save_discovery(c,dict(agency),observation['scope'],observation['result'])
    # Legacy and generic inspections can prove posting while still requiring file selection.
    if not observations and result['status']=='게시확인':
        scope=regional_budget.edition_from_title(details.get('page_title',''))
        if scope and scope['fiscal_year']==result['fiscal_year']:
            files=[dict(url=f['url'],filename='원문.pdf',label=f.get('label',''),source_url=result['source_url']) for f in details.get('file_evidence',[]) if f.get('url')]
            publication.save_discovery(c,dict(agency),scope,dict(status='게시확인',candidates=files,verified_scope=False,source_url=result['source_url'],note='목록에서 해당 예산서 구분 게시를 확인했습니다. 수집 전 파일 후보 확인이 필요합니다.'))

@collectors.listing_operation
def inspect_scope(agency,p):
    from . import regional_budget
    if not regional_budget.kind_for(agency):return inspect(agency,p['fiscal_year'])
    observations=[];posted=None
    for approval in (p['approval_status'],'예산안' if p['approval_status']=='확정' else '확정'):
        scope={k:p[k] for k in ('fiscal_year','budget_type','revision_no')};scope['approval_status']=approval
        result=regional_budget.discover(agency,scope)
        observations.append(dict(scope=scope,result=result))
        if result.get('verified_scope') and result.get('candidates') and posted is None:posted=(scope,result)
    if posted:
        scope,found=posted;files=found['candidates']
        return dict(fiscal_year=p['fiscal_year'],status='게시확인',description=f"{scope['fiscal_year']}년 {scope['budget_type']} "+(f"{scope['revision_no']}회 " if scope['revision_no'] else '')+f"{scope['approval_status']} 게시 확인 ({len(files)}개 세출 원문)",source_url=found['source_url'],checked_at=db.now(),details=dict(page_title=found['observed'][-1]['title'],edition_observations=observations,file_evidence=[dict(label=f['department'],url=f['url']) for f in files[:3]],scope=found['note']))
    result=inspect(agency,p['fiscal_year']);result['details']['edition_observations']=observations;return result
