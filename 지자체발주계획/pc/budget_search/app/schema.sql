CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
INSERT OR IGNORE INTO schema_migrations VALUES(1,datetime('now'));
CREATE TABLE IF NOT EXISTS agencies(
 id TEXT PRIMARY KEY, official_code TEXT UNIQUE, name TEXT NOT NULL, region_code TEXT NOT NULL,
 type TEXT NOT NULL DEFAULT '기초',parent_id TEXT REFERENCES agencies(id), homepage_url TEXT DEFAULT '',
 budget_url TEXT DEFAULT '',adapter TEXT DEFAULT 'generic',source TEXT DEFAULT '',verified_at TEXT,
 active INTEGER NOT NULL DEFAULT 1, memo TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS budget_editions(
 id INTEGER PRIMARY KEY,agency_id TEXT NOT NULL REFERENCES agencies(id),fiscal_year INTEGER NOT NULL,
 budget_type TEXT NOT NULL,revision_no INTEGER NOT NULL DEFAULT 0,approval_status TEXT NOT NULL DEFAULT '확정',
 edition_version INTEGER NOT NULL DEFAULT 1, collection_status TEXT NOT NULL DEFAULT '미확인',
 analysis_status TEXT NOT NULL DEFAULT '분석대기',expected_count INTEGER,expected_manifest TEXT DEFAULT '[]',
 completeness_evidence TEXT DEFAULT '',checked_at TEXT,error TEXT DEFAULT '',
 UNIQUE(agency_id,fiscal_year,budget_type,revision_no,approval_status));
CREATE TABLE IF NOT EXISTS documents(
 id INTEGER PRIMARY KEY,edition_id INTEGER NOT NULL REFERENCES budget_editions(id),source_url TEXT DEFAULT '',
 file_url TEXT DEFAULT '',filename TEXT NOT NULL,sha256 TEXT NOT NULL,local_path TEXT NOT NULL,
 doc_type TEXT NOT NULL,department TEXT DEFAULT '',account TEXT DEFAULT '',parse_status TEXT DEFAULT '분석대기',
 parser_version TEXT NOT NULL, created_at TEXT NOT NULL,latest INTEGER NOT NULL DEFAULT 1,
 version INTEGER NOT NULL DEFAULT 1,source_key TEXT NOT NULL,error TEXT DEFAULT '',mime TEXT DEFAULT '',
 UNIQUE(edition_id,sha256));
CREATE TABLE IF NOT EXISTS document_pages(
 document_id INTEGER NOT NULL REFERENCES documents(id),page INTEGER NOT NULL,locator TEXT NOT NULL,
 text TEXT NOT NULL,status TEXT NOT NULL,error TEXT DEFAULT '',digest TEXT NOT NULL,
 PRIMARY KEY(document_id,page));
CREATE TABLE IF NOT EXISTS budget_items(
 id INTEGER PRIMARY KEY,document_id INTEGER NOT NULL REFERENCES documents(id),parent_id INTEGER REFERENCES budget_items(id),
 hierarchy_level INTEGER NOT NULL DEFAULT 0,hierarchy_path TEXT DEFAULT '',department TEXT DEFAULT '',account TEXT DEFAULT '',
 raw_name TEXT NOT NULL,normalized_name TEXT NOT NULL,amount_krw INTEGER,amount_raw TEXT DEFAULT '',unit TEXT,
 amount_status TEXT NOT NULL,vat_status TEXT DEFAULT '미확인',page INTEGER NOT NULL,
 bbox_or_locator TEXT NOT NULL,raw_excerpt TEXT NOT NULL,stable_key TEXT NOT NULL UNIQUE,
 logical_key TEXT NOT NULL,page_digest TEXT NOT NULL,row_no INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS keyword_sets(id INTEGER PRIMARY KEY,name TEXT NOT NULL,version INTEGER NOT NULL,options TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS keywords(id INTEGER PRIMARY KEY,set_id INTEGER NOT NULL REFERENCES keyword_sets(id),term TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,UNIQUE(set_id,term));
CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY,type TEXT NOT NULL,status TEXT NOT NULL,target TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,last_error TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS job_tasks(id INTEGER PRIMARY KEY,job_id INTEGER NOT NULL REFERENCES jobs(id),edition_id INTEGER REFERENCES budget_editions(id),status TEXT NOT NULL DEFAULT '대기',attempts INTEGER NOT NULL DEFAULT 0,progress INTEGER DEFAULT 0,last_error TEXT DEFAULT '',checkpoint TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS search_runs(id INTEGER PRIMARY KEY,scope_snapshot TEXT NOT NULL,keyword_snapshot TEXT NOT NULL,options TEXT NOT NULL,started_at TEXT NOT NULL,finished_at TEXT,status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS search_run_agencies(run_id INTEGER NOT NULL REFERENCES search_runs(id),edition_id INTEGER NOT NULL REFERENCES budget_editions(id),status TEXT NOT NULL,hit_count INTEGER NOT NULL,completeness INTEGER NOT NULL,PRIMARY KEY(run_id,edition_id));
CREATE TABLE IF NOT EXISTS search_hits(run_id INTEGER NOT NULL REFERENCES search_runs(id),item_id INTEGER NOT NULL REFERENCES budget_items(id),matched_terms TEXT NOT NULL,duplicate_status TEXT DEFAULT '',overlap_flag INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(run_id,item_id));
CREATE TABLE IF NOT EXISTS selected_projects(
 id INTEGER PRIMARY KEY,item_id INTEGER NOT NULL UNIQUE REFERENCES budget_items(id),review_status TEXT DEFAULT '미검토',
 display_name_override TEXT,amount_override INTEGER,override_reason TEXT DEFAULT '',previous_project TEXT DEFAULT '',
 tender_month TEXT DEFAULT '',bid_month TEXT DEFAULT '',tender_type TEXT DEFAULT '',owner TEXT DEFAULT '',grade TEXT DEFAULT '',memo TEXT DEFAULT '',
 previous_item_id INTEGER REFERENCES budget_items(id));
CREATE TABLE IF NOT EXISTS audit_logs(id INTEGER PRIMARY KEY,action TEXT NOT NULL,entity_id TEXT NOT NULL,before_json TEXT,after_json TEXT,timestamp TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS edition_scope ON budget_editions(fiscal_year,budget_type,revision_no,approval_status,agency_id);
CREATE INDEX IF NOT EXISTS item_document ON budget_items(document_id);
CREATE INDEX IF NOT EXISTS item_name ON budget_items(normalized_name);
CREATE INDEX IF NOT EXISTS doc_hash ON documents(sha256);
CREATE INDEX IF NOT EXISTS tasks_pending ON job_tasks(status,job_id);
CREATE TABLE IF NOT EXISTS publication_checks(
 edition_id INTEGER PRIMARY KEY REFERENCES budget_editions(id),status TEXT NOT NULL,
 checked_at TEXT NOT NULL,source_url TEXT DEFAULT '',note TEXT DEFAULT '',
 candidates TEXT NOT NULL DEFAULT '[]',verified_scope INTEGER NOT NULL DEFAULT 0,
 snapshot TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS budget_page_checks(
 agency_id TEXT NOT NULL REFERENCES agencies(id),fiscal_year INTEGER NOT NULL,
 status TEXT NOT NULL,description TEXT NOT NULL,source_url TEXT DEFAULT '',checked_at TEXT NOT NULL,
 details TEXT NOT NULL DEFAULT '{}',PRIMARY KEY(agency_id,fiscal_year));
