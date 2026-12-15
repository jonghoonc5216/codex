"""Explicit official article/attachment evidence; no inferred fiscal year or edition."""
import re
from pathlib import PurePosixPath
from urllib.parse import urljoin,urlsplit,unquote
from . import parsers,regional_budget,budget_navigation


def same_host(a,b):
    return (urlsplit(a).hostname or '').lower().removeprefix('www.')==(urlsplit(b).hostname or '').lower().removeprefix('www.')


def matching_scope(text,p):
    compact=parsers.norm(text)
    # Multiple budget years/editions in one label are ambiguous.
    years=set(re.findall(r'(20\d{2})년도?',compact))
    if len(years)>1:return None
    scope=regional_budget.edition_from_title(text)
    return scope if scope and all(scope[k]==p[k] for k in ('fiscal_year','budget_type','revision_no','approval_status')) else None


def evidence(link,page_title,p):
    own=' '.join((link.get('title',''),link.get('text',''))).strip()
    own_years=set(re.findall(r'(20\d{2})년도?',parsers.norm(own)))
    if own_years and own_years!={str(p['fiscal_year'])}:return None
    direct=regional_budget.edition_from_title(own)
    if direct:
        return own if matching_scope(own,p) else None
    sources=[link.get('context',''),link.get('heading',''),page_title]
    scopes=[regional_budget.edition_from_title(s) for s in sources]
    scopes=[s for s in scopes if s]
    if not scopes or any(any(s[k]!=p[k] for k in ('fiscal_year','budget_type','revision_no','approval_status')) for s in scopes):return None
    if p['approval_status']=='확정' and re.search(r'예산(?:서)?(?:\(안\)|안(?!내))',parsers.norm(own)):return None
    # Do not collect unrelated linked PDFs from the surrounding navigation/footer.
    if not own and not matching_scope(link.get('context',''),p):return None
    generic_label=parsers.norm(own) in ('다운로드','다운','첨부','파일','보기','바로보기','원문보기','PDF보기','PDF다운로드')
    department=bool(re.search(r'(?:과|실|읍|면|센터|사업소)(?:\.pdf|\.xlsx|\.hwpx|\.zip)?$',own,re.I))
    if own and not re.search(r'예산|세출|명세|회계',own) and not generic_label and not department:return None
    return ' / '.join(s for s in sources if matching_scope(s,p))


def filename(link,url,p):
    for value in (link.get('text','').strip(),unquote(PurePosixPath(urlsplit(url).path).name)):
        match=re.search(r'([^/\\<>:]+\.(?:pdf|xlsx|hwpx|hwp|zip))$',value,re.I)
        if match:return match[1].strip()
    return f"{p['fiscal_year']}_{p['budget_type']}_{p['approval_status']}.pdf"


def attachments(links,text,final,p):
    title=budget_navigation.parse(text).title
    found=[]
    for link in links:
        target=urljoin(final,link['url'])
        if not same_host(target,final) or urlsplit(target).scheme not in ('http','https'):continue
        if not re.search(r'\.(?:pdf|xlsx|hwpx|hwp|zip)(?:$|\?)|filedown|download',target,re.I):continue
        label=' '.join((link.get('text',''),link.get('title',''),link.get('context','')))
        if re.search(r'세입|총괄|총칙|보도자료|기금운용',label):continue
        proof=evidence(link,title,p)
        if proof:
            found.append(dict(url=target,filename=filename(link,target,p),label=label.strip() or proof,source_url=final,download_method='GET_STREAM',scope_evidence={**{k:p[k] for k in ('fiscal_year','budget_type','revision_no','approval_status')},'proof':'official_explicit_edition','text':proof,'source_url':final}))
    return list({f['url']:f for f in found}.values())
