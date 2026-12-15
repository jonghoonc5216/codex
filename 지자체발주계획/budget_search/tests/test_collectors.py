import pytest
from app import db,collectors
from test_core import isolated,params

@pytest.mark.parametrize('adapter,html,expected',[
 ('jeonnam','<html><a href="/2026/1.pdf" title="2026년 본예산 일반회계 세출예산서">다운</a><a href="/2025/1.pdf" title="2025년 본예산 일반회계 세출예산서">다운</a><a href="/2026/2.pdf" title="2026년 1회 추경 일반회계 세출예산서">다운</a></html>',1),
 ('boseong','<html><table><caption>2026년 예산서 다운로드</caption><tr><td>산림과</td><td><a href="/contents/22.pdf" title="본예산 산림과 PDF다운로드">다운</a></td><td><a href="/contents/01/22.pdf" title="1회추경 산림과 PDF다운로드">다운</a></td></tr></table></html>',1),
 ('suncheon','<html><a href="/kr/down/news/news_2026_1/t45.pdf">산림자원과</a><a href="/kr/down/news/news_2026_1/a00.pdf">예산총칙</a></html>',1),
 ('imsil','<html><h3>2026년 본예산</h3><h5>부서별 세출예산사업명세서</h5><ul><li>산림녹지과<a href="/board/download.imsil?fileSid=1">다운로드</a></li></ul><h5>세입예산사업명세서</h5><a href="/board/download.imsil?fileSid=2">세입</a></html>',1),
 ('generic','<html><a href="/2026.pdf">세출</a><a href="/2026in.pdf">세입</a><a href="/AdbeRd.zip">아크로뱃 설치</a></html>',1)])
def test_adapters_filter_budget_documents(monkeypatch,adapter,html,expected):
    monkeypatch.setattr(collectors,'fetch',lambda u,limit=None:(html.encode(),{'content-type':'text/html'},u))
    agency={'id':'test','budget_url':'https://example.go.kr/budget','adapter':adapter}
    assert len(collectors.discover(agency,params(fiscal_year=2026))['candidates'])==expected
    if adapter!='generic':assert not collectors.discover(agency,params(fiscal_year=2027))['candidates']
