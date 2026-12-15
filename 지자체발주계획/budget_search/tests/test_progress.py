import json
from app import db,jobs
from test_core import isolated,params


def task_for(kind='auto_collect',files=None):
    target={'agency_id':'boseong'}
    if files is not None:target['files']=files
    j=jobs.create(kind,params(),[target])
    with db.connect() as c:return dict(c.execute('SELECT * FROM job_tasks WHERE job_id=?',(j['id'],)).fetchone())


def test_progress_distinguishes_unknown_and_known_file_totals():
    task=task_for()
    with db.connect() as c:
        row=jobs.progress_states(c)[0]
        assert row['total_files'] is None and row['progress']==0
    cp={'agency_id':'boseong','files':[{'filename':'one.pdf'},{'filename':'two.pdf'}],'index':1}
    jobs.set_phase(task,cp,'원문 분석 중','two.pdf')
    with db.connect() as c:
        c.execute('UPDATE job_tasks SET progress=1 WHERE id=?',(task['id'],))
        row=jobs.progress_states(c)[0]
        assert row['total_files']==2 and row['progress']==1
        assert row['phase']=='원문 분석 중' and row['current_file']=='two.pdf'
        assert 'checkpoint' not in row
        saved=json.loads(c.execute('SELECT checkpoint FROM job_tasks WHERE id=?',(task['id'],)).fetchone()[0])
        assert saved['index']==1 and len(saved['files'])==2


def test_confirmation_failure_is_visible_in_progress():
    task=task_for('inspection')
    with db.connect() as c:
        c.execute('UPDATE job_tasks SET checkpoint=?,status=? WHERE id=?',(db.dumps({'inspection':{'status':'확인오류','details':{'error':'site unavailable'}}}),'완료',task['id']))
        row=jobs.progress_states(c)[0]
        assert row['inspection_error'] and row['last_error']=='site unavailable'
        assert row['total_files'] is None


def test_paused_job_preserves_partial_progress_and_current_file():
    task=task_for('upload',[{'filename':'one.pdf'},{'filename':'two.pdf'}])
    jobs.set_phase(task,json.loads(task['checkpoint']),'원문 분석 중','two.pdf')
    jobs.control(task['job_id'],'pause')
    with db.connect() as c:
        c.execute('UPDATE job_tasks SET progress=1 WHERE id=?',(task['id'],))
        row=jobs.progress_states(c)[0]
        assert row['job_status']=='일시중지' and row['progress']==1 and row['total_files']==2
        assert row['current_file']=='two.pdf'
