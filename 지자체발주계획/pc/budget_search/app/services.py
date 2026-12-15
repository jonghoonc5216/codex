import hashlib
import json
import uuid
import shutil
from pathlib import Path
from collections import Counter
from . import db, parsers,document_policy

def require_scope(p):
    year=int(p.get('fiscal_year',2027)); rev=int(p.get('revision_no',0))
    bt=p.get('budget_type','본예산');ap=p.get('approval_status','확정')
    if not 2000<=year<=2100 or rev<0 or bt not in ('본예산','추경') or ap not in ('확정','예산안'):
        raise ValueError('연도/예산구분/확정 여부 오류')
    if (bt=='본예산' and rev!=0) or (bt=='추경' and rev<1):raise ValueError('본예산 회차는 0, 추경 회차는 1 이상입니다.')
    return year,bt,rev,ap

def edition(c,p):
    year,bt,rev,ap=require_scope(p);aid=p['agency_id']
    if not c.execute('SELECT 1 FROM agencies WHERE id=?',(aid,)).fetchone():raise ValueError('등록되지 않은 기관')
    c.execute('INSERT OR IGNORE INTO budget_editions(agency_id,fiscal_year,budget_type,revision_no,approval_status) VALUES(?,?,?,?,?)',(aid,year,bt,rev,ap))
    return c.execute('SELECT id FROM budget_editions WHERE agency_id=? AND fiscal_year=? AND budget_type=? AND revision_no=? AND approval_status=?',(aid,year,bt,rev,ap)).fetchone()[0]

def refresh(c,eid):
    e=dict(c.execute('SELECT * FROM budget_editions WHERE id=?',(eid,)).fetchone())
    ds=db.rows(c,'SELECT * FROM documents WHERE edition_id=? AND latest=1',(eid,))
    count=len(ds)
    manifest=json.loads(e['expected_manifest'])
    keys={d['source_key'] for d in ds}
    complete=bool(e['completeness_evidence']) and e['expected_count'] is not None and count>=e['expected_count'] and bool(count)
    if manifest:complete=complete and set(manifest)<=keys
    statuses=[d['parse_status'] for d in ds]
    complete=complete and all(status in ('분석완료','부분분석') for status in statuses)
    collection='수집완료' if complete else ('부분수집' if count else '미확인')
    analysis='분석대기' if not ds else ('분석제외(이미지형)' if all(s=='분석제외(이미지형)' for s in statuses) else ('분석완료' if all(s=='분석완료' for s in statuses) else ('분석오류' if all(s=='분석오류' for s in statuses) else '부분분석')))
    c.execute('UPDATE budget_editions SET collection_status=?,analysis_status=?,checked_at=? WHERE id=?',(collection,analysis,db.now(),eid))

def ingest(data,filename,p):
    source=data if isinstance(data,Path) else None
    size=source.stat().st_size if source is not None else len(data)
    if size>parsers.MAX_FILE:raise ValueError('파일당 512MB 제한')
    filename=Path(filename.replace('\\','/')).name
    if not filename:raise ValueError('파일명 없음')
    if source is not None:
        digest=hashlib.sha256()
        with source.open('rb') as stream:
            for chunk in iter(lambda:stream.read(1024*1024),b''):digest.update(chunk)
        sha=digest.hexdigest()
    else:sha=hashlib.sha256(data).hexdigest()
    temp=db.DATA/'originals'/('pending-'+uuid.uuid4().hex)
    if source is not None:shutil.copyfile(source,temp)
    else:temp.write_bytes(data)
    try:kind=parsers.kind_of(temp,filename)
    except Exception:
        temp.unlink(missing_ok=True);raise
    if kind=='zip':
        try:
            results=[]
            with parsers.safe_zip(temp) as z:
                members=[x for x in z.infolist() if not x.is_dir() and Path(x.filename).suffix.lower() in ('.pdf','.xlsx','.hwpx','.hwp','.html','.htm')]
                if not members:raise ValueError('ZIP 안에 지원 문서 없음')
                for m in members:
                    # Keep unsupported/corrupt members visible as errors, rather than hiding omissions.
                    try:results.append(ingest(z.read(m),Path(m.filename).name,{**p,'source_key':m.filename}))
                    except Exception as e:results.append({'filename':m.filename,'error':str(e)})
            return {'files':results,'errors':sum('error' in x for x in results)}
        finally:temp.unlink(missing_ok=True)
    final=db.DATA/'originals'/(sha+'.'+kind)
    if not final.exists():temp.replace(final)
    else:temp.unlink(missing_ok=True)
    image_assessment=document_policy.classify_pdf(final) if kind=='pdf' else {'image':False}
    with db.connect() as c:
        eid=edition(c,p)
        prior=c.execute('SELECT * FROM documents WHERE edition_id=? AND sha256=?',(eid,sha)).fetchone()
        key=p.get('source_key') or p.get('file_url') or filename
        if prior and image_assessment.get('image') and c.execute('SELECT 1 FROM budget_items WHERE document_id=? LIMIT 1',(prior['id'],)).fetchone():image_assessment={'image':False}
        if prior:
            # A later official download can enrich a manually uploaded identical original.
            if p.get('file_url') and not prior['file_url']:
                c.execute('UPDATE documents SET file_url=? WHERE id=?',(p['file_url'],prior['id']))
                db.audit(c,'출처보완',prior['id'],{'file_url':prior['file_url']},{'file_url':p['file_url']})
            if p.get('source_url') and not prior['source_url']:c.execute('UPDATE documents SET source_url=? WHERE id=?',(p['source_url'],prior['id']))
            if prior['parse_status'] not in ('분석대기','분석중') and not image_assessment.get('image'):
                return {'document_id':prior['id'],'duplicate':True,'parse_status':prior['parse_status'],'error':prior['error']}
            # Interrupted analysis is resumed from the stored original, never silently skipped.
            did=prior['id'];key=prior['source_key']
            old=c.execute('SELECT * FROM documents WHERE edition_id=? AND source_key=? AND version<? ORDER BY version DESC LIMIT 1',(eid,key,prior['version'])).fetchone()
        else:
            old=c.execute('SELECT * FROM documents WHERE edition_id=? AND source_key=? AND latest=1',(eid,key)).fetchone()
            version=old['version']+1 if old else 1
            cur=c.execute('INSERT INTO documents(edition_id,source_url,file_url,filename,sha256,local_path,doc_type,department,account,parser_version,created_at,version,source_key,mime) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
              (eid,p.get('source_url',''),p.get('file_url',''),filename,sha,str(final),kind,p.get('department',''),p.get('account',''),parsers.VERSION,db.now(),version,key,p.get('mime','')))
            did=cur.lastrowid
            if old:c.execute('UPDATE documents SET latest=0 WHERE id=?',(old['id'],))
        if image_assessment.get('image'):
            reason=f"이미지형 PDF — 자동분석 제외. 총 {image_assessment['pages']}쪽 중 본문 {image_assessment['sampled']}쪽 표본에서 텍스트 본문을 확인하지 못했습니다. OCR은 실행하지 않았으며 원문을 수동 확인하세요."
            c.execute('DELETE FROM document_pages WHERE document_id=?',(did,))
            c.execute('INSERT INTO document_pages VALUES(?,?,?,?,?,?,?)',(did,1,'이미지형 PDF 표본 확인','', '분석제외',reason,parsers.digest('')))
            c.execute('UPDATE documents SET parse_status=?,error=? WHERE id=?',('분석제외(이미지형)',reason,did))
            refresh(c,eid);db.audit(c,'이미지형분석제외',did,None,image_assessment)
            return dict(document_id=did,parse_status='분석제외(이미지형)',skipped=True,error=reason,items=0,pages=image_assessment['pages'])
        c.execute('UPDATE documents SET parse_status=? WHERE id=?',('분석중',did))
        c.execute('UPDATE budget_editions SET analysis_status=? WHERE id=?',('분석중',eid))
    try:
        if p.get('verify_scope') and kind=='pdf':parsers.verify_pdf_scope(final,p['fiscal_year'],p.get('budget_type','본예산'),int(p.get('revision_no',0)),source_scope=p.get('source_scope'),approval_status=p.get('approval_status'))
        items,pages=parsers.parse(final,kind,p.get('department',''),p.get('account',''),progress=p.get('_page_progress'))
    except Exception as e:
        items=[];pages=[dict(page=1,locator=kind,text='',status='분석오류',error=str(e),digest=parsers.digest(''))]
    with db.connect() as c:
        for pg in pages:
            c.execute('INSERT INTO document_pages VALUES(?,?,?,?,?,?,?)',(did,pg['page'],pg['locator'],pg['text'],pg['status'],pg['error'],pg['digest']))
        stack=[];counts=Counter()
        for it in items:
            # Geometry is context only. It is never used to inherit a parent's amount or keyword.
            if stack and stack[-1]['dept']!=it['department']:stack=[]
            while stack and it['x']<=stack[-1]['x']+2:stack.pop()
            parent=stack[-1]['id'] if stack else None
            path=' / '.join([x['name'] for x in stack]+[it['raw_name']])
            ident=(it['department'],it['account'],parsers.norm(it['raw_name']),path)
            counts[ident]+=1
            logical=parsers.digest(db.dumps([key,*ident,counts[ident]]))
            stable=parsers.digest(f'{did}:{it["page"]}:{it["row_no"]}:{logical}')
            values=(did,parent,len(stack),path,it['department'],it['account'],it['raw_name'],parsers.norm(it['raw_name']),it['amount_krw'],it['amount_raw'],it['unit'],it['amount_status'],it['page'],db.dumps(it['bbox_or_locator']),it['raw_excerpt'],stable,logical,it['page_digest'],it['row_no'])
            cur=c.execute('INSERT INTO budget_items(document_id,parent_id,hierarchy_level,hierarchy_path,department,account,raw_name,normalized_name,amount_krw,amount_raw,unit,amount_status,page,bbox_or_locator,raw_excerpt,stable_key,logical_key,page_digest,row_no) VALUES('+','.join('?'*19)+')',values)
            iid=cur.lastrowid
            if old:
                op=c.execute('SELECT p.*,i.amount_krw old_amount FROM selected_projects p JOIN budget_items i ON i.id=p.item_id WHERE i.document_id=? AND i.logical_key=?',(old['id'],logical)).fetchone()
                if op:
                    fields=['review_status','display_name_override','amount_override','override_reason','previous_project','tender_month','bid_month','tender_type','owner','grade','memo']
                    vals=[op[f] for f in fields]
                    if op['old_amount']!=it['amount_krw']:vals[0]='금액확인필요'
                    c.execute('INSERT INTO selected_projects(item_id,'+','.join(fields)+',previous_item_id) VALUES('+','.join('?'*13)+')',[iid,*vals,op['item_id']])
                    db.audit(c,'원문버전변경',iid,{'item_id':op['item_id'],'amount_krw':op['old_amount']},{'item_id':iid,'amount_krw':it['amount_krw']})
            stack.append(dict(x=it['x'],id=iid,name=it['raw_name'],dept=it['department']))
        relevant=[pg for pg in pages if pg['status']!='대상제외(세입)']
        ok=sum(pg['status']=='분석완료' for pg in relevant)
        status='분석제외(세입)' if pages and not relevant else '분석완료' if relevant and ok==len(relevant) else ('부분분석' if ok else '분석오류')
        errors='; '.join(dict.fromkeys(pg['error'] for pg in pages if pg['error']))
        c.execute('UPDATE documents SET parse_status=?,error=? WHERE id=?',(status,errors,did))
        refresh(c,eid)
        db.audit(c,'원문저장',did,None,{'sha256':sha,'items':len(items),'status':status})
    return {'document_id':did,'duplicate':False,'items':len(items),'pages':len(pages),'parse_status':status,'error':errors}

def confirm_manifest(eid,p):
    with db.connect() as c:
        before=dict(c.execute('SELECT * FROM budget_editions WHERE id=?',(eid,)).fetchone())
        expected=p.get('expected_count');ev=p.get('completeness_evidence','').strip()
        if expected is not None and (not isinstance(expected,int) or expected<1):raise ValueError('예상 파일 수는 1 이상의 정수 또는 null')
        manifest=p.get('expected_manifest',[])
        if manifest and (len(set(manifest))!=len(manifest) or expected!=len(manifest)):raise ValueError('예상 목록과 예상 파일 수가 일치해야 합니다.')
        if p.get('collection_status')=='미공개 확인':
            if not ev.startswith(('https://','http://')):raise ValueError('미공개 확인은 공식 확인 URL과 설명이 필요합니다.')
            if c.execute('SELECT 1 FROM documents WHERE edition_id=?',(eid,)).fetchone():raise ValueError('확보 문서가 있는 예산서 구분을 미공개로 변경할 수 없습니다.')
            c.execute('UPDATE budget_editions SET collection_status=?,completeness_evidence=?,checked_at=? WHERE id=?',('미공개 확인',ev,db.now(),eid))
        else:
            c.execute('UPDATE budget_editions SET expected_count=?,expected_manifest=?,completeness_evidence=? WHERE id=?',(expected,db.dumps(manifest),ev,eid));refresh(c,eid)
        db.audit(c,'수집범위확인',eid,before,p)

def search(p):
    year,bt,rev,ap=require_scope(p)
    terms=list(dict.fromkeys(t.strip() for t in p.get('terms',[]) if t.strip()))
    if not terms:raise ValueError('활성 검색어를 하나 이상 입력하세요.')
    mode=p.get('mode','OR');ignore=p.get('ignore_space',True);exclude=p.get('exclude',[])
    if mode not in ('OR','AND'):raise ValueError('OR/AND만 지원')
    if not p.get('agency_ids') and not p.get('regions') and not p.get('nationwide'):raise ValueError('지역 또는 기관을 선택하세요. 전국은 별도 선택해야 합니다.')
    with db.connect() as c:
        agencies=db.rows(c,"SELECT * FROM agencies WHERE active=1 OR (id IN ('region-29','region-46') AND EXISTS (SELECT 1 FROM budget_editions e JOIN documents d ON d.edition_id=e.id WHERE e.agency_id=agencies.id))")
        agencies=[a for a in agencies if (not p.get('agency_ids') or a['id'] in p['agency_ids']) and (not p.get('regions') or a['region_code'] in p['regions'] or ('JG' in p['regions'] and a['region_code'] in ('29','46'))) and (not p.get('agency_type') or a['type']==p['agency_type'])]
        eids=[edition(c,{**p,'agency_id':a['id']}) for a in agencies]
        run=c.execute('INSERT INTO search_runs(scope_snapshot,keyword_snapshot,options,started_at,status) VALUES(?,?,?,?,?)',(db.dumps({**p,'agency_ids':[a['id'] for a in agencies]}),db.dumps(terms),db.dumps({'mode':mode,'ignore_space':ignore,'exclude':exclude}),db.now(),'검색중')).lastrowid
        all_complete=bool(eids);total=0
        for eid in eids:
            e=c.execute('SELECT * FROM budget_editions WHERE id=?',(eid,)).fetchone()
            complete=e['collection_status']=='수집완료' and e['analysis_status']=='분석완료'
            all_complete=all_complete and complete
            its=db.rows(c,'SELECT i.* FROM budget_items i JOIN documents d ON d.id=i.document_id WHERE d.edition_id=? AND d.latest=1 ORDER BY i.id',(eid,))
            revenue_pages={(r['document_id'],r['page']) for r in db.rows(c,"SELECT pg.document_id,pg.page,pg.text FROM document_pages pg JOIN documents d ON d.id=pg.document_id WHERE d.edition_id=? AND d.latest=1 AND pg.text LIKE '%세입%'",(eid,)) if parsers.is_revenue_page(r['text'])}
            its=[it for it in its if (it['document_id'],it['page']) not in revenue_pages]
            matched=[];seen={};possible=Counter((i['department'],i['account'],i['normalized_name'],i['amount_krw']) for i in its)
            for it in its:
                s=parsers.norm(it['raw_name'],ignore)
                found=[t for t in terms if parsers.norm(t,ignore) in s]
                if not found or (mode=='AND' and len(found)!=len(terms)) or any(parsers.norm(t,ignore) in s for t in exclude if t.strip()):continue
                exact=(it['department'],it['account'],it['page_digest'],it['row_no'],it['normalized_name'],it['amount_krw'])
                if exact in seen:
                    # Only a byte-equivalent extracted page and matching row position confirm overlap.
                    c.execute('UPDATE search_hits SET duplicate_status=? WHERE run_id=? AND item_id=?',('원문 동일 페이지 중복 제외',run,seen[exact]));continue
                seen[exact]=it['id'];matched.append(it)
                dup='중복후보(검토필요)' if possible[(it['department'],it['account'],it['normalized_name'],it['amount_krw'])]>1 else ''
                c.execute('INSERT INTO search_hits(run_id,item_id,matched_terms,duplicate_status) VALUES(?,?,?,?)',(run,it['id'],db.dumps(found),dup))
            ids={x['id'] for x in matched};overlap=set()
            lookup={x['id']:x for x in its}
            for it in matched:
                parent=it['parent_id']
                while parent:
                    if parent in ids:overlap.update((parent,it['id']))
                    parent=lookup.get(parent,{}).get('parent_id')
            for iid in overlap:c.execute('UPDATE search_hits SET overlap_flag=1 WHERE run_id=? AND item_id=?',(run,iid))
            n=len(matched);total+=n
            status=('검색완료(발견)' if n else '검색완료(미발견)') if complete else '부분검색'
            c.execute('INSERT INTO search_run_agencies VALUES(?,?,?,?,?)',(run,eid,status,n,int(complete)))
        status=('검색완료(발견)' if total else '검색완료(미발견)') if all_complete else '부분검색'
        c.execute('UPDATE search_runs SET finished_at=?,status=? WHERE id=?',(db.now(),status,run))
    return {'id':run,'hit_count':total,'status':status}

def hits(c,run):
    return db.rows(c,'''SELECT i.*,h.matched_terms,h.duplicate_status,h.overlap_flag,
       a.name agency,a.region_code,e.fiscal_year,e.budget_type,e.revision_no,e.approval_status,
       d.filename,d.source_url,d.file_url,d.doc_type,d.latest,
       COALESCE(p.review_status,CASE WHEN i.amount_krw IS NULL OR i.amount_status!='직접확인' THEN '금액확인필요' ELSE '미검토' END) review_status,p.display_name_override,p.amount_override,p.override_reason,
       p.previous_project,p.tender_month,p.bid_month,p.tender_type,p.owner,p.grade,p.memo,p.previous_item_id
       FROM search_hits h JOIN budget_items i ON i.id=h.item_id JOIN documents d ON d.id=i.document_id
       JOIN budget_editions e ON e.id=d.edition_id JOIN agencies a ON a.id=e.agency_id
       LEFT JOIN selected_projects p ON p.item_id=i.id WHERE h.run_id=? ORDER BY a.region_code,a.name,d.id,i.page,i.row_no''',(run,))

def review(iid,p):
    fields=['review_status','display_name_override','amount_override','override_reason','previous_project','tender_month','bid_month','tender_type','owner','grade','memo']
    with db.connect() as c:
        if not c.execute('SELECT 1 FROM budget_items WHERE id=?',(iid,)).fetchone():raise ValueError('항목 없음')
        if p.get('review_status','미검토') not in ('미검토','채택','제외','금액확인필요'):raise ValueError('검토상태 오류')
        if 'amount_override' in p and p['amount_override'] is not None:
            if not isinstance(p['amount_override'],int) or not p.get('override_reason','').strip():raise ValueError('정정액은 정수 원 단위이며 근거가 필수입니다.')
        before=c.execute('SELECT * FROM selected_projects WHERE item_id=?',(iid,)).fetchone()
        c.execute('INSERT OR IGNORE INTO selected_projects(item_id) VALUES(?)',(iid,))
        for f in fields:
            if f in p:c.execute(f'UPDATE selected_projects SET {f}=? WHERE item_id=?',(p[f],iid))
        db.audit(c,'사용자검토정정',iid,dict(before) if before else None,p)
    return {'ok':True}
