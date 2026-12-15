import os
import json
import sqlite3
from pathlib import Path
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(os.environ.get('BUDGET_DATA_DIR', ROOT / 'data')).resolve()
REGIONS = {'11':'서울','26':'부산','27':'대구','28':'인천','29':'광주','30':'대전','31':'울산','36':'세종','41':'경기','43':'충북','44':'충남','46':'전남','47':'경북','48':'경남','50':'제주','51':'강원','52':'전북'}
REGIONS['JG']='전남·광주(통합)'

def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')

def dumps(obj):
    return json.dumps(obj, ensure_ascii=False)

class ManagedConnection(sqlite3.Connection):
    def __exit__(self,*args):
        try:return super().__exit__(*args)
        finally:self.close()

def connect():
    DATA.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DATA / 'budget.sqlite3', timeout=30,factory=ManagedConnection)
    c.row_factory = sqlite3.Row
    c.execute('PRAGMA foreign_keys=ON')
    c.execute('PRAGMA journal_mode=WAL')
    return c

def rows(c, sql, args=()):
    return [dict(r) for r in c.execute(sql, args)]

def audit(c, action, entity, before, after):
    c.execute('INSERT INTO audit_logs(action,entity_id,before_json,after_json,timestamp) VALUES(?,?,?,?,?)',
              (action, str(entity), dumps(before), dumps(after), now()))

def init():
    for folder in ('originals','exports','backups'):
        (DATA / folder).mkdir(parents=True, exist_ok=True)
    with connect() as c:
        c.executescript((ROOT / 'app' / 'schema.sql').read_text(encoding='utf-8'))
        sources = {
          '대구':('https://www.daegu.go.kr','https://jumin.daegu.go.kr/budget/information/informationBudgetBill.do','daegu'),
          '전남':('https://www.jeonnam.go.kr','https://www.jeonnam.go.kr/contentsView.do?menuId=jeonnam0305031200','jeonnam'),
        }
        for code, name in REGIONS.items():
            home, url, adapter = sources.get(name, ('','','generic'))
            c.execute('INSERT OR IGNORE INTO agencies(id,name,region_code,type,homepage_url,budget_url,adapter,source) VALUES(?,?,?,?,?,?,?,?)',
                ('region-'+code, name+' 광역본청',code,'광역',home,url,adapter,'지역 선택용 초기 등록. 공식 기관코드 및 최신 기관명 미대조'))
        old=c.execute('SELECT * FROM agencies WHERE id=?',('region-27',)).fetchone()
        if old and (not old['budget_url'] or old['adapter']=='daegu'):
            c.execute('UPDATE agencies SET name=?,homepage_url=?,budget_url=?,adapter=?,source=?,verified_at=?,memo=? WHERE id=?',
              ('대구광역시 본청','https://www.daegu.go.kr',sources['대구'][1],'daegu','대구시 공식 대구살림통합공개 세입세출예산서 / 2026-12-07',now(),'2027년은 현재 본예산(안) 공개. 검색 시 예산안 선택. 공식기관코드는 별도 대조 필요.','region-27'))
        for ident,name,region,url,adapter in [
          ('boseong','보성군','46','https://www.boseong.go.kr/www/open_data/budget/budget_bill','boseong'),
          ('suncheon','순천시','46','https://www.suncheon.go.kr/kr/open/0006/0014/0024/0001/','suncheon'),
          ('buan','부안군','52','https://www.buan.go.kr/index.buan?menuCd=DOM_000000105006003000','generic'),
          ('imsil','임실군','52','https://www.imsil.go.kr/index.imsil?menuCd=DOM_000000104004001048','imsil')]:
            c.execute('INSERT OR IGNORE INTO agencies(id,name,region_code,type,parent_id,budget_url,adapter,source) VALUES(?,?,?,?,?,?,?,?)',
                (ident,name,region,'기초','region-'+region,url,adapter,'공식 예산공개 페이지 후보 / 기관코드 미대조'))
        c.execute('INSERT OR IGNORE INTO keyword_sets(id,name,version,options) VALUES(1,?,1,?)',('기본 검색어',dumps({'mode':'OR','ignore_space':True,'exclude':[]})))
        if not c.execute('SELECT 1 FROM keywords LIMIT 1').fetchone():
            c.executemany('INSERT INTO keywords(set_id,term,enabled) VALUES(1,?,1)',[(x,) for x in ['기본계획','조성계획','실시설계','기본구상','타당성','파크골프장']])
        from .registry import seed,seed_budget_links,seed_budget_page_checks,sync_regional_adapters
        seed(c)
        seed_budget_links(c)
        seed_budget_page_checks(c)
        sync_regional_adapters(c)

if __name__ == '__main__':
    init()
    print(DATA / 'budget.sqlite3')
