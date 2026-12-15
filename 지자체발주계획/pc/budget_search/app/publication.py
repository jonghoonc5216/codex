"""Listing-only publication checks. Missing evidence is never proof of nonpublication."""
import json,re
from datetime import datetime,timezone,timedelta
from urllib.parse import urljoin,urlsplit
from . import db,services,collectors,parsers,scoped_links,document_policy,spending_tables

def is_main_page(url,homepage=''):
    if not url:return True
    u=urlsplit(url);h=urlsplit(homepage)
    if u.scheme not in ('http','https') or not u.hostname:return True
    if homepage and (u.hostname.lower().removeprefix('www.'),u.path.rstrip('/'),u.query)==(h.hostname.lower().removeprefix('www.'),h.path.rstrip('/'),h.query):return True
    return not u.query and u.path.rstrip('/').lower() in ('','/main','/main.do','/index.do','/index.html','/index.php','/main/index.do')

def official_link(agency,checks=()):
    home=agency['homepage_url']
    urls=[agency['budget_url']]+[c['source_url'] for c in checks if c['status'] in ('공개','공개 후보')]
    for url in urls:
        if not is_main_page(url,home):return dict(url=url,label='예산정보')
    return dict(url=home,label='홈페이지(메인)')

@collectors.listing_operation
def generic(agency,p):
    start=agency['budget_url'] or agency['homepage_url']
    if not start:return dict(candidates=[],verified_scope=False,note='공식 홈페이지/예산서 목록 URL 미등록',source_url='')
    # Bounded official-site navigation, no PDFs are requested by this check.
    queue=[(start,0)];seen=set();candidates=[];listing=start;snapshots=[];budget_info_url='';best_score=0;verified_files=[];manifest_evidence=''
    year,bt,rev,ap=services.require_scope(p)
    while queue and len(seen)<5:
        url,score=queue.pop(0)
        if url in seen:continue
        seen.add(url)
        raw,headers,final=collectors.fetch(url,8*1024*1024)
        if 'pdf' in headers.get('content-type','').lower():continue
        if score>best_score and not is_main_page(final,agency['homepage_url']):
            budget_info_url=final;best_score=score;listing=final
        text=parsers.decode_html(raw)
        folder=db.DATA/'snapshots';folder.mkdir(exist_ok=True)
        snap=parsers.digest(text)+'.html';(folder/snap).write_bytes(raw);snapshots.append(snap)
        parser=collectors.Links();parser.feed(text);parser.flush()
        banned=spending_tables.excluded_urls(text)
        parser.links=[link for link in parser.links if link['url'] not in banned]
        spending=spending_tables.discover(text,final,p,parser.links)
        if spending:
            verified_files.extend(spending);manifest_evidence=f'공식 연도별 화면의 세출 사업명세서 링크 {len(spending)}개 확인: {final}. 이 화면에서 확인한 세출 목록 기준이며 별도 화면/회차는 포함하지 않습니다.'
        else:verified_files.extend(scoped_links.attachments(parser.links,text,final,p))
        for link in parser.links:
            target=urljoin(final,link['url']);u=urlsplit(target)
            if u.scheme not in ('http','https') or u.hostname!=urlsplit(final).hostname:continue
            label=' '.join((link['title'],link['text'],link['context'],link['heading']))
            blob=label+' '+target
            draft=bool(re.search(r'예산\s*\(?안\)?|본예산\s*\(안\)',blob))
            match=str(year) in blob and ('본예산' in blob if bt=='본예산' else bool(re.search(str(rev)+r'\s*회.*추경|추경.*'+str(rev)+r'\s*회',blob))) and draft==(ap=='예산안')
            downloadable=bool(re.search(r'\.(pdf|xlsx|hwpx|hwp|zip)(?:$|\?)|FileDown|download',target,re.I))
            if match and downloadable and not any(x in label for x in ('세입','총괄','총칙','보도자료')):
                candidates.append(dict(url=target,label=label,filename=u.path.split('/')[-1] or 'budget.pdf',source_url=final));listing=final
            # Only inspect navigational pages with budget wording, within the same host.
            nav_label=link['title']+' '+link['text']
            explicit_article=scoped_links.matching_scope(nav_label,p) is not None
            nav_score=4 if explicit_article else 3 if re.search(r'예산서|예산정보|세입.?세출.?예산',nav_label) else (2 if re.search(r'예산공개|예산공시',nav_label) else (1 if '재정공시' in nav_label else 0))
            if not downloadable and nav_score and not re.search(r'참여|의견|설문|알기.?쉬운',nav_label) and target not in seen and len(queue)<6:
                queue.append((target,nav_score));queue.sort(key=lambda entry:-entry[1])
        if verified_files:break
    if verified_files:
        files=list({f['url']:f for f in verified_files}.values())
        return dict(candidates=files,verified_scope=True,manifest_evidence=manifest_evidence,source_url=files[0]['source_url'],budget_info_url=budget_info_url,snapshot=','.join(snapshots),note='공식 게시글·첨부파일에서 연도/회차/확정·예산안이 일치한 원문만 확인. 다운로드 후 PDF 회계연도도 별도 검증하며 완전수집을 추정하지 않습니다.')
    candidates=list({f['url']:f for f in candidates}.values())
    return dict(candidates=candidates,verified_scope=False,source_url=listing,budget_info_url=budget_info_url,snapshot=','.join(snapshots),note='공식 사이트 최대 5개 HTML 확인. 범용 후보는 연도·예산서 구분·첨부파일을 직접 확인한 후 수집하세요. 링크 미발견은 미공개 근거가 아닙니다.')

def save_discovery(c,agency,p,result):
    eid=services.edition(c,{**p,'agency_id':agency['id']})
    files=result.get('candidates',[])
    for f in files:
        profile=document_policy.known_image(f,p)
        if profile:f['collection_policy']={'kind':'image','reason':profile['reason'],'checked_at':profile['checked_at']}
    verified=bool(result.get('verified_scope'))
    status=result.get('status') or (('공개' if verified else '공개 후보') if files else '미확인')
    source=result.get('source_url') or (files[0].get('source_url') if files else '') or agency['budget_url'] or agency['homepage_url']
    note=result.get('note','');snapshot=result.get('snapshot','')
    c.execute('INSERT INTO publication_checks(edition_id,status,checked_at,source_url,note,candidates,verified_scope,snapshot) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(edition_id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,source_url=excluded.source_url,note=excluded.note,candidates=excluded.candidates,verified_scope=excluded.verified_scope,snapshot=excluded.snapshot',
        (eid,status,db.now(),source,note,db.dumps(files),int(verified),snapshot))
    count=c.execute('SELECT count(*) FROM documents WHERE edition_id=? AND latest=1',(eid,)).fetchone()[0]
    if not count and status in ('공개','게시확인'):
        c.execute("UPDATE budget_editions SET collection_status='공개·미수집',checked_at=?,error='' WHERE id=? AND analysis_status!='분석제외(이미지형)'",(db.now(),eid))
    if files and verified and not count and all(f.get('collection_policy',{}).get('kind')=='image' for f in files):
        c.execute('UPDATE budget_editions SET collection_status=?,analysis_status=?,error=? WHERE id=?',('자동수집 제외(이미지형)','분석제외(이미지형)',files[0]['collection_policy']['reason'],eid))
    if files and verified and result.get('manifest_evidence'):
        c.execute('UPDATE budget_editions SET completeness_evidence=? WHERE id=?',(result['manifest_evidence'],eid))
    if files and verified:
        c.execute('UPDATE budget_editions SET expected_count=?,expected_manifest=? WHERE id=? ',(len(files),db.dumps([f['url'] for f in files]),eid))
    db.audit(c,'목록확인연결',eid,None,dict(status=status,count=len(files),source_url=source,note=note))
    return dict(edition_id=eid,status=status,candidates=files,verified_scope=verified,note=note,source_url=source)

@collectors.listing_operation
def check(agency,p):
    services.require_scope(p)
    try:
        result=collectors.discover(agency,p) if agency['adapter']!='generic' else generic(agency,p)
        files=result.get('candidates',[]);verified=bool(result.get('verified_scope'))
        status=('공개' if verified else '공개 후보') if files else '미확인'
        source=result.get('source_url') or (files[0].get('source_url') if files else '') or agency['budget_url'] or agency['homepage_url']
        note=result.get('note','');snapshot=result.get('snapshot','')
        info=result.get('budget_info_url')
        if info and is_main_page(agency['budget_url'],agency['homepage_url']):
            with db.connect() as c:
                current=c.execute('SELECT budget_url FROM agencies WHERE id=?',(agency['id'],)).fetchone()
                if current and is_main_page(current['budget_url'],agency['homepage_url']):
                    c.execute('UPDATE agencies SET budget_url=? WHERE id=?',(info,agency['id']))
                    db.audit(c,'예산정보URL확인',agency['id'],{'budget_url':current['budget_url']},{'budget_url':info})
    except Exception as exc:
        status='확인오류';files=[];verified=False;snapshot=''
        source=agency['budget_url'] or agency['homepage_url'];note=str(exc)
    with db.connect() as c:
        return save_discovery(c,agency,p,dict(status=status,candidates=files,verified_scope=verified,note=note,source_url=source,snapshot=snapshot,manifest_evidence=result.get('manifest_evidence','') if status!='확인오류' else ''))

def fresh_check(row):
    try:
        when=datetime.fromisoformat(row['checked_at'])
        if when.tzinfo is None:return False
        age=datetime.now(timezone.utc)-when
        return timedelta(0)<=age<=timedelta(hours=1)
    except (KeyError,TypeError,ValueError):return False

def collect_selected(p):
    """Queue discovery when needed, and preserve independently verified edition scopes."""
    from . import jobs
    year,bt,rev,ap=services.require_scope(p)
    ids=list(dict.fromkeys(p.get('agency_ids',[])))
    if not ids:raise ValueError('기관을 체크하세요.')
    groups={};blocked=[]
    with db.connect() as c:
        for aid in ids:
            a=c.execute('SELECT * FROM agencies WHERE id=? AND active=1',(aid,)).fetchone()
            if not a:raise ValueError('활성 기관 없음: '+aid)
            results=db.rows(c,'SELECT pc.*,e.approval_status FROM publication_checks pc JOIN budget_editions e ON e.id=pc.edition_id WHERE e.agency_id=? AND e.fiscal_year=? AND e.budget_type=? AND e.revision_no=? ORDER BY CASE WHEN e.approval_status=? THEN 0 ELSE 1 END',(aid,year,bt,rev,ap))
            results=[r for r in results if fresh_check(r) and not p.get('recheck')]
            requested=next((r for r in results if r['approval_status']==ap),None)
            best=next((r for r in results if r['verified_scope'] and r['status']=='공개' and json.loads(r['candidates']) and (r['approval_status']==ap or requested and p.get('include_draft',True))),None)
            if not best:blocked.append(a['name']);continue
            groups.setdefault(best['approval_status'],[]).append(dict(agency_id=aid,files=json.loads(best['candidates']),index=0))
    if blocked:
        # Discovery is part of collection now, with independent per-agency results.
        return {'jobs':[{**jobs.create('auto_collect',p,[{'agency_id':aid} for aid in ids]),'approval_status':None}]}
    return {'jobs':[{**jobs.create('collect',{**p,'approval_status':approval},targets),'approval_status':approval} for approval,targets in groups.items()]}
