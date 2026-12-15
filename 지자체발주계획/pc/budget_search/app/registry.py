"""Versioned public agency master; internal IDs are never official agency codes."""
import json
from . import db

def metadata():
    return json.loads((db.ROOT/'app/agency_registry.json').read_text(encoding='utf-8'))

def seed(c):
    data=metadata()
    # One-time migration leaves all documents, editions and user-edited URLs intact.
    if c.execute('SELECT 1 FROM schema_migrations WHERE version=2').fetchone():
        if not c.execute('SELECT 1 FROM schema_migrations WHERE version=3').fetchone():
            c.execute("UPDATE agencies SET name='양구군' WHERE id='local-51-양구' AND name='양구'")
            for r in data['agencies']:
                if r['id'] in ('local-28-제물포구','local-28-영종구','local-28-검단구'):
                    c.execute("UPDATE agencies SET homepage_url=? WHERE id=? AND homepage_url=''",(r['homepage_url'],r['id']))
            c.execute('INSERT INTO schema_migrations VALUES(3,?)',(db.now(),))
        return
    for r in data['agencies']:
        old=c.execute('SELECT * FROM agencies WHERE id=?',(r['id'],)).fetchone()
        if old:
            if '자리표시자' in old['name'] or '광역본청' in old['name']:
                c.execute('UPDATE agencies SET name=? WHERE id=?',(r['name'],r['id']))
            if not old['homepage_url']:
                c.execute('UPDATE agencies SET homepage_url=? WHERE id=?',(r['homepage_url'],r['id']))
        else:
            c.execute('INSERT INTO agencies(id,name,region_code,type,parent_id,homepage_url,source,memo) VALUES(?,?,?,?,?,?,?,?)',
                (r['id'],r['name'],r['region_code'],r['type'],None if r['type']=='광역' else 'region-'+('JG' if r['region_code'] in ('29','46') else r['region_code']),r['homepage_url'],data['source'],data['note']))
    # The old headquarters stay accessible for old budgets, but are not current targets.
    c.execute("UPDATE agencies SET active=0,memo=memo||' / 2026-07-01 통합 이전 기관' WHERE id IN ('region-29','region-46')")
    c.execute('INSERT INTO schema_migrations VALUES(2,?)',(db.now(),))
    c.execute('INSERT INTO schema_migrations VALUES(3,?)',(db.now(),))

def public_metadata():
    m=metadata()
    return {k:v for k,v in m.items() if k not in ('agencies','baseline')}

def seed_budget_links(c):
    if c.execute('SELECT 1 FROM schema_migrations WHERE version=5').fetchone():return
    from .publication import is_main_page
    links=json.loads((db.ROOT/'app/budget_links.json').read_text(encoding='utf-8'))
    for link in links:
        agency=c.execute('SELECT * FROM agencies WHERE id=?',(link['agency_id'],)).fetchone()
        if agency and is_main_page(agency['budget_url'],agency['homepage_url']):
            c.execute('UPDATE agencies SET budget_url=? WHERE id=?',(link['url'],agency['id']))
            db.audit(c,'예산정보URL초기반영',agency['id'],{'budget_url':agency['budget_url']},link)
        if agency and link.get('homepage_url') and agency['homepage_url']==link.get('previous_homepage_url'):
            c.execute('UPDATE agencies SET homepage_url=? WHERE id=?',(link['homepage_url'],agency['id']))
    c.execute('INSERT OR IGNORE INTO schema_migrations VALUES(4,?)',(db.now(),))
    c.execute('INSERT INTO schema_migrations VALUES(5,?)',(db.now(),))

def seed_budget_page_checks(c):
    if c.execute('SELECT 1 FROM schema_migrations WHERE version=6').fetchone():return
    path=db.ROOT/'app/budget_page_seed.json'
    if not path.is_file():return
    from .budget_inspection import save
    for row in json.loads(path.read_text(encoding='utf-8')):
        current=c.execute('SELECT checked_at FROM budget_page_checks WHERE agency_id=? AND fiscal_year=?',(row['agency_id'],row['fiscal_year'])).fetchone()
        if not current or current['checked_at']<row['checked_at']:save(c,row['agency_id'],row,sync_publication=False)
    c.execute('INSERT INTO schema_migrations VALUES(6,?)',(db.now(),))

def sync_regional_adapters(c):
    if c.execute('SELECT 1 FROM schema_migrations WHERE version=7').fetchone():return
    for aid,adapter in [('local-46-강진군','gangjin'),('local-46-광양시','gwangyang')]:
        c.execute("UPDATE agencies SET adapter=? WHERE id=? AND adapter IN ('generic',?)",(adapter,aid,adapter))
    c.execute("UPDATE agencies SET budget_url=? WHERE id=? AND budget_url IN ('',?)",('https://gwangyang.go.kr/menu.es?mid=a11202016201','local-46-광양시','https://gwangyang.go.kr/menu.es?mid=a11202016204'))
    from .budget_inspection import save
    observations=db.rows(c,"SELECT * FROM budget_page_checks WHERE status='게시확인' AND fiscal_year<=2026")
    for r in observations:
        r['details']=json.loads(r['details']);save(c,r['agency_id'],r)
    c.execute('INSERT INTO schema_migrations VALUES(7,?)',(db.now(),))
