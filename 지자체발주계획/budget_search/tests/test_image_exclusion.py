import json
import pytest
from pathlib import Path
from app import db,jobs,services,collectors,publication,document_policy,parsers
from test_core import isolated,params


def image_pdf(tmp_path,mixed=False):
    import fitz
    image=fitz.Pixmap(fitz.csRGB,fitz.IRect(0,0,30,30),False);image.clear_with(200)
    path=tmp_path/('mixed.pdf' if mixed else 'image.pdf')
    with fitz.open() as doc:
        page=doc.new_page();page.insert_image(fitz.Rect(30,30,560,800),stream=image.tobytes('png'))
        if mixed:
            page=doc.new_page();page.insert_text((30,40),'예산서 텍스트 본문 사업명 예산액 직접 확인 가능한 문구입니다. '*3,fontname='korea',fontsize=7)
        doc.save(path)
    return path


def test_sample_classifier_keeps_mixed_text_document(tmp_path):
    assert document_policy.classify_pdf(image_pdf(tmp_path))['image']
    assert not document_policy.classify_pdf(image_pdf(tmp_path,mixed=True))['image']


def test_manual_image_upload_is_saved_but_never_fully_analyzed(monkeypatch,tmp_path):
    source=image_pdf(tmp_path)
    monkeypatch.setattr(parsers,'parse',lambda *a,**kw:pytest.fail('full image analysis'))
    r=services.ingest(source,'image.pdf',params())
    assert r['skipped'] and r['parse_status']=='분석제외(이미지형)'
    with db.connect() as c:
        assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==1
        assert c.execute('SELECT count(*) FROM budget_items').fetchone()[0]==0
        assert c.execute('SELECT analysis_status FROM budget_editions').fetchone()[0]=='분석제외(이미지형)'


def test_known_goheung_image_keeps_publication_and_skips_network(monkeypatch):
    profile=json.loads(Path(document_policy.__file__).with_name('document_profiles.json').read_text(encoding='utf-8'))[0]
    p=params(agency_id='local-46-고흥군',approval_status='예산안')
    f=dict(url=profile['file_url'],filename=profile['filename'])
    with db.connect() as c:
        a=dict(c.execute('SELECT * FROM agencies WHERE id=?',(p['agency_id'],)).fetchone())
        publication.save_discovery(c,a,p,dict(candidates=[f],verified_scope=True))
        assert c.execute('SELECT status FROM publication_checks').fetchone()[0]=='공개'
    monkeypatch.setattr(collectors,'download_candidate',lambda *a,**kw:pytest.fail('known image downloaded'))
    job=jobs.create('collect',p,[dict(agency_id=p['agency_id'],files=[f],index=0)])
    with db.connect() as c:task=dict(c.execute('SELECT * FROM job_tasks WHERE job_id=?',(job['id'],)).fetchone())
    assert jobs.task_work(task)
    with db.connect() as c:
        assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==0
        e=c.execute('SELECT * FROM budget_editions').fetchone()
        assert e['collection_status']=='자동수집 제외(이미지형)'
        assert c.execute('SELECT status FROM publication_checks').fetchone()[0]=='공개'
        assert jobs.progress_states(c)[0]['excluded_files']==1


def test_new_image_pdf_is_excluded_before_original_registration(monkeypatch,tmp_path):
    source=image_pdf(tmp_path);f=dict(url='https://official.go.kr/2027.pdf',filename='2027.pdf')
    monkeypatch.setattr(collectors,'download_candidate',lambda *a,**kw:(source.read_bytes(),{},f['url']))
    monkeypatch.setattr(services,'ingest',lambda *a,**kw:pytest.fail('image registered or analyzed'))
    job=jobs.create('collect',params(),[dict(agency_id='boseong',files=[f],index=0)])
    with db.connect() as c:task=dict(c.execute('SELECT * FROM job_tasks WHERE job_id=?',(job['id'],)).fetchone())
    assert jobs.task_work(task)
    with db.connect() as c:
        assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==0
        assert c.execute('SELECT progress FROM job_tasks').fetchone()[0]==1


def test_large_unverified_file_is_deferred_without_claiming_image(monkeypatch):
    f=dict(url='https://official.go.kr/large.pdf',filename='large.pdf')
    def download(*a,**kw):raise collectors.AutomaticCollectionDeferred('용량 한도 초과 · 이미지 여부 미확인')
    monkeypatch.setattr(collectors,'download_candidate',download)
    job=jobs.create('collect',params(),[dict(agency_id='boseong',files=[f],index=0)])
    with db.connect() as c:task=dict(c.execute('SELECT * FROM job_tasks WHERE job_id=?',(job['id'],)).fetchone())
    assert jobs.task_work(task)
    with db.connect() as c:
        assert c.execute('SELECT collection_status FROM budget_editions').fetchone()[0]=='자동수집 보류'
        assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==0


def test_expired_transfer_does_not_reach_network(monkeypatch):
    monkeypatch.setattr(collectors,'_fetch_uncached',lambda *a,**kw:pytest.fail('expired transfer'))
    with collectors.transfer_session(seconds=0),pytest.raises(TimeoutError):collectors.fetch('https://official.go.kr/a.pdf')
