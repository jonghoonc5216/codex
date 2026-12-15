"""Explicitly load an actual public department PDF for a reproducible walkthrough."""
from . import db,services,exporter

def main():
    db.init()
    p={'agency_id':'suncheon','fiscal_year':2026,'budget_type':'본예산','revision_no':0,'approval_status':'확정',
       'source_url':'https://www.suncheon.go.kr/kr/open/0006/0014/0024/0001/',
       'file_url':'https://www.suncheon.go.kr/kr/down/news/news_2026_1/t45.pdf','department':'산림자원과'}
    result=services.ingest((db.ROOT/'docs'/'samples'/'suncheon_2026_forest.pdf').read_bytes(),'suncheon_2026_forest.pdf',p)
    search=services.search({**p,'agency_ids':['suncheon'],'terms':['실시설계'],'mode':'OR','ignore_space':True})
    path=exporter.export(search['id'],all_results=True)
    print(db.dumps({'document':result,'search':search,'export':str(path),'note':'실제 2026년 부서 1개 자료. 기관 전체 수집완료 아님. 관심사업 채택은 원문 확인 후 사용자가 지정하세요.'}))

if __name__=='__main__':main()
