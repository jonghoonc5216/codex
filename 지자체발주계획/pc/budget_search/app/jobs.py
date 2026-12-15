import json
import threading
import time
import os
from pathlib import Path
from urllib.parse import urlsplit
from concurrent.futures import ThreadPoolExecutor,wait,FIRST_COMPLETED

_download_slots=threading.Semaphore(2)
_analysis_slot=threading.Semaphore(1)
from . import db,services,collectors,document_policy

def create(kind,p,targets):
    with db.connect() as c:
        jid=c.execute('INSERT INTO jobs(type,status,target,created_at,updated_at) VALUES(?,?,?,?,?)',(kind,'대기',db.dumps(p),db.now(),db.now())).lastrowid
        for target in targets:
            eid=services.edition(c,{**p,'agency_id':target['agency_id']})
            c.execute('INSERT INTO job_tasks(job_id,edition_id,checkpoint) VALUES(?,?,?)',(jid,eid,db.dumps(target)))
    return {'id':jid,'status':'대기'}

def control(jid,action):
    with db.connect() as c:
        job=c.execute('SELECT * FROM jobs WHERE id=?',(jid,)).fetchone()
        if not job:raise ValueError('작업 없음')
        if action=='pause':status='일시중지'
        elif action=='cancel':status='취소'
        elif action in ('resume','retry'):
            status='대기'
            c.execute("UPDATE job_tasks SET status='대기',last_error='' WHERE job_id=? AND status IN ('오류','중단')",(jid,))
            remaining=c.execute("SELECT 1 FROM job_tasks WHERE job_id=? AND status IN ('대기','실행중') LIMIT 1",(jid,)).fetchone()
            if not remaining:status='완료'
        else:raise ValueError('pause/resume/cancel/retry만 지원')
        c.execute('UPDATE jobs SET status=?,updated_at=? WHERE id=?',(status,db.now(),jid))
        db.audit(c,'작업'+action,jid,dict(job),{'status':status})
    return {'status':status}

def allowed(jid):
    with db.connect() as c:
        return c.execute('SELECT status FROM jobs WHERE id=?',(jid,)).fetchone()[0] not in ('취소','일시중지')

@collectors.listing_operation
def resolve_budget_menu(agency):
    if agency.get('budget_url'):return agency
    from . import budget_navigation
    found=budget_navigation.find(agency,max_pages=12,timeout=9,seconds=55)
    if found['status']=='확인':
        with db.connect() as c:
            current=c.execute('SELECT budget_url FROM agencies WHERE id=?',(agency['id'],)).fetchone()
            if current and not current['budget_url']:
                c.execute('UPDATE agencies SET budget_url=? WHERE id=?',(found['url'],agency['id']))
                db.audit(c,'예산정보메뉴탐색',agency['id'],None,found)
                agency={**agency,'budget_url':found['url']}
            elif current:agency={**agency,'budget_url':current['budget_url']}
    return agency

@collectors.listing_operation
def prepare_auto_collection(task,agency,p,cp):
    from . import publication
    if not cp.get('files'):
        agency=resolve_budget_menu(agency)
        approvals=[p['approval_status']]
        if p.get('include_draft',True):approvals.append('예산안' if p['approval_status']=='확정' else '확정')
        notes=[];found=None
        for approval in approvals:
            scope={**p,'approval_status':approval}
            with db.connect() as c:
                cached=c.execute('SELECT pc.* FROM publication_checks pc JOIN budget_editions e ON e.id=pc.edition_id WHERE e.agency_id=? AND e.fiscal_year=? AND e.budget_type=? AND e.revision_no=? AND e.approval_status=? AND pc.verified_scope=1 AND pc.status=?',(agency['id'],p['fiscal_year'],p['budget_type'],p['revision_no'],approval,'공개')).fetchone()
            if cached and (p.get('recheck') or not publication.fresh_check(cached)):cached=None
            result=dict(candidates=json.loads(cached['candidates']),verified_scope=True,note=cached['note']) if cached else publication.check(agency,scope)
            if result.get('verified_scope') and result.get('candidates'):
                found=(scope,result);break
            notes.append(result.get('note','공식 파일 링크 미확인'))
        if not found:
            raise ValueError(f"{p['fiscal_year']}년 {p['budget_type']} 원문을 자동수집 대상으로 확인하지 못했습니다. 다른 연도 자료로 대체하지 않았습니다. "+' / '.join(dict.fromkeys(notes)))
        scope,result=found;cp.update(files=result['candidates'],index=0,resolved_scope={k:scope[k] for k in ('fiscal_year','budget_type','revision_no','approval_status')})
    p={**p,**cp['resolved_scope']}
    with db.connect() as c:
        eid=services.edition(c,{**p,'agency_id':agency['id']})
        c.execute('UPDATE job_tasks SET edition_id=?,checkpoint=? WHERE id=?',(eid,db.dumps(cp),task['id']))
        target=json.loads(c.execute('SELECT target FROM jobs WHERE id=?',(task['job_id'],)).fetchone()[0])
        resolved=target.setdefault('resolved_scopes',{});resolved[agency['id']]=cp['resolved_scope']
        c.execute('UPDATE jobs SET target=?,updated_at=? WHERE id=?',(db.dumps(target),db.now(),task['job_id']))
        e=dict(c.execute('SELECT * FROM budget_editions WHERE id=?',(eid,)).fetchone())
    return p,e,cp['files']

def progress_states(c):
    return db.rows(c,"""SELECT t.job_id,t.status,t.progress,
    CASE WHEN json_extract(t.checkpoint,'$.inspection.status')='확인오류' THEN COALESCE(json_extract(t.checkpoint,'$.inspection.details.error'),'예산정보 화면 확인 실패') ELSE t.last_error END last_error,
    e.agency_id,e.fiscal_year,e.budget_type,e.revision_no,a.name,j.type,j.status job_status,j.created_at,j.updated_at,
    json_array_length(t.checkpoint,'$.files') total_files,COALESCE(json_extract(t.checkpoint,'$.phase'),'') phase,
    COALESCE(json_extract(t.checkpoint,'$.current_file'),'') current_file,
    COALESCE(json_extract(t.checkpoint,'$.inspection.status')='확인오류',0) inspection_error,
    json_extract(t.checkpoint,'$.download_bytes') download_bytes,json_extract(t.checkpoint,'$.download_total') download_total,
    COALESCE(json_array_length(t.checkpoint,'$.excluded'),0) excluded_files,json_extract(t.checkpoint,'$.analysis_page') analysis_page,json_extract(t.checkpoint,'$.analysis_pages') analysis_pages
    FROM job_tasks t JOIN jobs j ON j.id=t.job_id JOIN budget_editions e ON e.id=t.edition_id JOIN agencies a ON a.id=e.agency_id
    WHERE j.status IN ('대기','실행중','일시중지') OR j.id IN (SELECT id FROM jobs ORDER BY id DESC LIMIT 10)
    ORDER BY t.id DESC""")


def set_phase(task,cp,phase,current_file=''):
    cp.update(phase=phase,current_file=current_file)
    with db.connect() as c:
        c.execute('UPDATE job_tasks SET checkpoint=? WHERE id=?',(db.dumps(cp),task['id']))


def exclude_file(task,cp,e,f,index,reason,kind='image'):
    entries=cp.setdefault('excluded',[])
    key=f.get('url',f['filename'])
    if not any(x['key']==key for x in entries):entries.append(dict(key=key,filename=f['filename'],reason=reason,kind=kind))
    cp['index']=index+1
    cp.update(phase='이미지형 PDF · 자동수집 제외' if kind=='image' else '형식 미확인 · 자동수집 보류',current_file=f['filename'])
    with db.connect() as c:
        c.execute('UPDATE job_tasks SET checkpoint=?,progress=? WHERE id=?',(db.dumps(cp),index+1,task['id']))
        count=c.execute('SELECT count(*) FROM documents WHERE edition_id=? AND latest=1',(e['id'],)).fetchone()[0]
        if not count:
            c.execute('UPDATE budget_editions SET collection_status=?,analysis_status=?,error=?,checked_at=? WHERE id=?',('자동수집 제외(이미지형)' if kind=='image' else '자동수집 보류','분석제외(이미지형)' if kind=='image' else '분석대기',reason,db.now(),e['id']))
        db.audit(c,'자동수집제외',e['id'],None,dict(filename=f['filename'],reason=reason,kind=kind))


def task_work(task):
    with db.connect() as c:
        job=dict(c.execute('SELECT * FROM jobs WHERE id=?',(task['job_id'],)).fetchone())
        e=dict(c.execute('SELECT * FROM budget_editions WHERE id=?',(task['edition_id'],)).fetchone())
        agency=dict(c.execute('SELECT * FROM agencies WHERE id=?',(e['agency_id'],)).fetchone())
    p=json.loads(job['target']);cp=json.loads(task['checkpoint']);files=cp.get('files')
    set_phase(task,cp,'예산정보 화면 확인 중' if job['type'] in ('inspection','publication') else '파일 목록 확인 중')
    if job['type']=='auto_collect':
        p,e,files=prepare_auto_collection(task,agency,p,cp)
        task['edition_id']=e['id']
    if job['type']=='inspection':
        from . import budget_inspection
        try:
            agency=resolve_budget_menu(agency)
            result=budget_inspection.inspect_scope(agency,p)
        except Exception as exc:
            result=dict(fiscal_year=p['fiscal_year'],status='확인오류',description=f"{p['fiscal_year']}년 예산서 확인 실패 (접속·화면 확인 오류)",source_url=agency.get('budget_url') or agency['homepage_url'],checked_at=db.now(),details={'error':str(exc)})
        with db.connect() as c:
            budget_inspection.save(c,agency['id'],result)
            c.execute('UPDATE job_tasks SET checkpoint=?,progress=1 WHERE id=?',(db.dumps({'agency_id':agency['id'],'inspection':result}),task['id']))
        return True
    if job['type']=='publication':
        with collectors.listing_session():
            from . import publication,budget_inspection
            agency=resolve_budget_menu(agency)
            inspection=budget_inspection.inspect_scope(agency,p)
            with db.connect() as c:budget_inspection.save(c,agency['id'],inspection)
            results=[]
            for approval in (['확정','예산안'] if p.get('include_draft',True) else [p['approval_status']]):
                if not allowed(job['id']):return False
                results.append(publication.check(agency,{**p,'approval_status':approval}))
            with db.connect() as c:
                c.execute('UPDATE job_tasks SET checkpoint=?,progress=1 WHERE id=?',(db.dumps({'agency_id':agency['id'],'results':results}),task['id']))
            if any(r['status']=='확인오류' for r in results):raise ValueError('; '.join(r['note'] for r in results if r['status']=='확인오류'))
            return True
    if files is None:
        with collectors.listing_session():discovered=collectors.discover(agency,p)
        if not discovered['verified_scope']:raise ValueError('범용 어댑터는 목록 미리보기 후 대상 파일을 직접 선택해야 합니다.')
        files=discovered['candidates'];cp['files']=files;cp['index']=0
        if not files:raise ValueError(discovered.get('note') or '해당 연도/회차/확정 조건의 문서 링크 미확인 (미공개 확정 아님)')
        with db.connect() as c:
            c.execute('UPDATE budget_editions SET expected_count=?,expected_manifest=? WHERE id=? AND expected_count IS NULL',(len(files),db.dumps([f['url'] for f in files]),e['id']))
    for n in range(cp.get('index',0),len(files)):
        if not allowed(job['id']):return False
        f=files[n]
        if job['type']!='upload':
            profile=document_policy.known_image(f,p)
            policy=f.get('collection_policy')
            if profile or policy and policy.get('kind')=='image':
                exclude_file(task,cp,e,f,n,(profile or policy)['reason']);continue
        set_phase(task,cp,'저장 파일 읽는 중' if job['type']=='upload' else '원문 다운로드 중',f['filename'])
        if job['type']=='upload':
            b=Path(f['staging']);headers={};url=''
        else:
            # URL checkpoints are retained; retry skips already stored source URLs without downloading.
            with db.connect() as c:
                exists=c.execute('SELECT * FROM documents WHERE edition_id=? AND file_url=? AND latest=1',(e['id'],f['url'])).fetchone()
            if exists and exists['parse_status'] in ('분석대기','분석중','분석오류'):
                b=Path(exists['local_path']);headers={};url=f['url']
            elif exists and not p.get('recheck'):
                cp['index']=n+1
                with db.connect() as c:c.execute('UPDATE job_tasks SET checkpoint=?,progress=? WHERE id=?',(db.dumps(cp),n+1,task['id']))
                continue
            else:
                last_update=[0.0]
                def download_progress(done,total):
                    now=time.monotonic()
                    if now-last_update[0]>=1 or total and done>=total:
                        last_update[0]=now;cp.update(download_bytes=done,download_total=total)
                        set_phase(task,cp,'원문 다운로드 중',f['filename'])
                try:
                    with _download_slots,collectors.transfer_session():b,headers,url=collectors.download_candidate(f,download_progress)
                except collectors.AutomaticCollectionDeferred as exc:
                    exclude_file(task,cp,e,f,n,str(exc),kind='unverified');continue
        if job['type']!='upload':
            probe=b if isinstance(b,Path) else db.DATA/'staging'/('probe-'+str(task['id']))
            if not isinstance(b,Path):probe.parent.mkdir(parents=True,exist_ok=True);probe.write_bytes(b)
            try:
                with probe.open('rb') as stream:is_pdf=stream.read(5)==b'%PDF-'
                assessment=document_policy.classify_pdf(probe) if is_pdf else {'image':False}
            finally:
                if not isinstance(b,Path):probe.unlink(missing_ok=True)
            if assessment['image']:
                reason=f"이미지형 PDF — 자동수집 제외. 총 {assessment['pages']}쪽 중 본문 {assessment['sampled']}쪽 표본 확인 결과입니다. OCR과 전체 분석을 실행하지 않았습니다. 원문 링크에서 수동 확인하세요."
                if isinstance(b,Path) and b.name.startswith('download-'):b.unlink(missing_ok=True)
                exclude_file(task,cp,e,f,n,reason);continue
        set_phase(task,cp,'분석 순서 대기 중',f['filename'])
        last_page_update=[0.0]
        def page_progress(page,total):
            now=time.monotonic()
            if now-last_page_update[0]>=1 or page==total:
                last_page_update[0]=now;cp.update(analysis_page=page,analysis_pages=total)
                set_phase(task,cp,'원문 분석 중',f['filename'])
        staged=b if isinstance(b,Path) and b.name.startswith('download-') else None
        try:
            with _analysis_slot:
                set_phase(task,cp,'원문 분석 중',f['filename'])
                result=services.ingest(b,f['filename'],{**p,'source_scope':f.get('scope_evidence'),'_page_progress':page_progress,'verify_scope':job['type'] in ('collect','auto_collect'),'agency_id':agency['id'],'source_url':f.get('source_url',agency['budget_url']),'file_url':f.get('url',''),'department':f.get('department',''),'account':f.get('account',''),'mime':headers.get('content-type',''),'source_key':f.get('url',f['filename'])})
        finally:
            if staged:staged.unlink(missing_ok=True)
        if result.get('errors'):raise ValueError(f'ZIP 중 {result["errors"]}개 실패. 확보 파일은 보존됩니다.')
        if result.get('parse_status')=='분석오류':
            set_phase(task,cp,'OCR 필요 · 원문 저장 완료' if 'OCR' in result.get('error','') else '원문 검증·분석 확인 필요',f['filename'])
            raise ValueError('원문은 저장했으나 검증/분석에 실패했습니다: '+result.get('error','원문 확인 필요'))
        cp['index']=n+1;cp['last_result']=result
        with db.connect() as c:
            c.execute('UPDATE job_tasks SET checkpoint=?,progress=? WHERE id=?',(db.dumps(cp),n+1,task['id']))
    excluded=len(cp.get('excluded',[]))
    set_phase(task,cp,f'게시 확인 · 처리 완료 · 자동수집 제외/보류 {excluded}개' if excluded else '파일 처리 완료')
    if not excluded:
        with db.connect() as c:c.execute('UPDATE budget_editions SET error=? WHERE id=?',('',e['id']))
    return True

def acquire_lock():
    db.DATA.mkdir(parents=True,exist_ok=True)
    handle=open(db.DATA/'worker.lock','a+b')
    handle.seek(0);handle.write(b'0');handle.flush();handle.seek(0)
    try:
        if os.name=='nt':
            import msvcrt
            msvcrt.locking(handle.fileno(),msvcrt.LK_NBLCK,1)
        else:
            import fcntl
            fcntl.flock(handle,fcntl.LOCK_EX|fcntl.LOCK_NB)
        return handle
    except OSError:handle.close();return None

def claim_task(c,busy_agencies,busy_hosts):
    rows=c.execute("""SELECT t.*,e.agency_id,a.budget_url,a.homepage_url FROM job_tasks t JOIN jobs j ON j.id=t.job_id JOIN budget_editions e ON e.id=t.edition_id JOIN agencies a ON a.id=e.agency_id
    WHERE t.status='대기' AND j.status IN ('대기','실행중')
    ORDER BY CASE WHEN j.type IN ('upload','collect','auto_collect') THEN 0 ELSE 1 END,
    CASE WHEN a.adapter!='generic' OR EXISTS(SELECT 1 FROM publication_checks pc WHERE pc.edition_id=e.id AND pc.verified_scope=1) THEN 0 ELSE 1 END,t.id LIMIT 1000""").fetchall()
    for row in rows:
        task=dict(row);host=(urlsplit(task['budget_url'] or task['homepage_url']).hostname or task['agency_id']).lower().removeprefix('www.')
        if task['agency_id'] in busy_agencies or host in busy_hosts:continue
        c.execute("UPDATE job_tasks SET status='실행중',attempts=attempts+1 WHERE id=?",(task['id'],))
        c.execute("UPDATE jobs SET status='실행중',updated_at=? WHERE id=?",(db.now(),task['job_id']))
        return task,host
    return None


def run_task(task):
    try:return ('완료' if task_work(task) else '대기'),''
    except Exception as exc:return '오류',str(exc)


def finish_task(task,status,error):
    with db.connect() as c:
        c.execute('UPDATE job_tasks SET status=?,last_error=? WHERE id=?',(status,error,task['id']))
        kind=c.execute('SELECT type FROM jobs WHERE id=?',(task['job_id'],)).fetchone()[0]
        if error and kind not in ('publication','inspection'):
            count=c.execute('SELECT count(*) FROM documents WHERE edition_id=? AND latest=1',(task['edition_id'],)).fetchone()[0]
            c.execute('UPDATE budget_editions SET collection_status=?,error=?,checked_at=? WHERE id=?',('부분수집' if count else '수집오류',error,db.now(),task['edition_id']))
        states=[r[0] for r in c.execute('SELECT status FROM job_tasks WHERE job_id=?',(task['job_id'],))]
        old=c.execute('SELECT status FROM jobs WHERE id=?',(task['job_id'],)).fetchone()[0]
        if old not in ('일시중지','취소'):
            js='실행중' if any(s in ('대기','실행중') for s in states) else ('오류' if '오류' in states else '완료')
            c.execute('UPDATE jobs SET status=?,last_error=?,updated_at=? WHERE id=?',(js,error,db.now(),task['job_id']))


def worker(stop=None):
    lock=acquire_lock()
    if lock is None:return
    try:
        with db.connect() as c:
            c.execute("UPDATE job_tasks SET status='대기' WHERE status='실행중'")
            c.execute("UPDATE jobs SET status='대기' WHERE status='실행중'")
        workers=max(1,min(4,int(os.environ.get('BUDGET_WORKERS','4'))))
        busy_agencies=set();busy_hosts=set();pending={}
        with ThreadPoolExecutor(max_workers=workers,thread_name_prefix='budget-task') as pool:
            while True:
                stopping=stop is not None and stop.is_set()
                if not stopping:
                    while len(pending)<workers:
                        with db.connect() as c:
                            c.execute('BEGIN IMMEDIATE');claimed=claim_task(c,busy_agencies,busy_hosts)
                        if not claimed:break
                        task,host=claimed;busy_agencies.add(task['agency_id']);busy_hosts.add(host)
                        pending[pool.submit(run_task,task)]=(task,host)
                if pending:
                    done,_=wait(pending,timeout=.25,return_when=FIRST_COMPLETED)
                    for future in done:
                        task,host=pending.pop(future);status,error=future.result();finish_task(task,status,error)
                        busy_agencies.remove(task['agency_id']);busy_hosts.remove(host)
                elif stopping:break
                elif stop:stop.wait(.25)
                else:time.sleep(.25)
    finally:lock.close()

if __name__=='__main__':
    db.init();print('기관별 제한 병렬 워커 시작. Ctrl+C로 종료합니다.');worker()
