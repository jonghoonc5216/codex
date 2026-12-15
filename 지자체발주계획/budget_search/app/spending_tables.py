"""General annual budget tables: classify by the row header, not filename numbering."""
import re
from html.parser import HTMLParser
from urllib.parse import urljoin,urlsplit
from . import parsers,regional_budget,budget_navigation,scoped_links


def page_scope(text,title,p):
    title_scope=regional_budget.edition_from_title(title)
    if title_scope and any(title_scope[k]!=p[k] for k in ('fiscal_year','budget_type','revision_no','approval_status')):return None
    scope=regional_budget.edition_from_title(text)
    if scope:return scope if all(scope[k]==p[k] for k in ('fiscal_year','budget_type','revision_no','approval_status')) else None
    # Annual pages often omit 本예산 and 년: require a year-specific budget title and
    # a spending-ledger row; then independently require 本예산 and year in the PDF.
    compact=parsers.norm(text or title)
    years=set(re.findall(r'20\d{2}',compact))
    if years!={str(p['fiscal_year'])} or '예산' not in compact:return None
    if p['budget_type']!='본예산' or p['revision_no']:return None
    if re.search(r'추경|추가경정',compact):return None
    draft=bool(re.search(r'예산(?:서)?(?:안(?!내)|\(안\))',compact+parsers.norm(title)))
    if draft!=(p['approval_status']=='예산안'):return None
    return {k:p[k] for k in ('fiscal_year','budget_type','revision_no','approval_status')}


def discover(text,final,p,links):
    title=budget_navigation.parse(text).title
    table=regional_budget.Cells();table.feed(text)
    labels={l['url']:l.get('text','').strip() or l.get('title','').strip() for l in links}
    section=title;found=[]
    for row in table.rows:
        cells=[];seen=set()
        for c in row:
            if id(c) not in seen:cells.append(c);seen.add(id(c))
        if not cells:continue
        if not any(c['links'] for c in cells):
            heading=' '.join(c['text'] for c in cells)
            if re.search(r'20\d{2}',heading) and '예산' in heading:section=heading
            continue
        # A rowspan ledger label applies to every department cell in that row.
        ledger=parsers.norm(cells[0]['text'])
        if '세출' not in ledger or not re.search(r'(?:예산)?(?:사업)?명세|세출예산서|세출예산내역',ledger):continue
        if re.search(r'세입|총괄|총칙|예산규모|결산',ledger):continue
        scope=page_scope(section,title,p)
        if not scope:continue
        account='특별회계' if '특별회계' in ledger else '일반회계' if '일반회계' in ledger else ''
        for cell in cells:
            for link in cell['links']:
                target=urljoin(final,link['url'])
                if not scoped_links.same_host(target,final) or urlsplit(target).scheme not in ('http','https'):continue
                if not re.search(r'\.(?:pdf|xlsx|hwpx|hwp|zip)(?:$|\?)|filedown|download',target,re.I):continue
                own=labels.get(link['url'],'')
                if re.search(r'세입|총괄|총칙|규모|설치|결산',own):continue
                years=set(re.findall(r'20\d{2}',urlsplit(target).path))
                if years and str(p['fiscal_year']) not in years:continue
                own_scope=regional_budget.edition_from_title(own)
                if own_scope and any(own_scope[k]!=p[k] for k in scope):continue
                found.append(dict(url=target,filename=scoped_links.filename(dict(text=own),target,p),label=cells[0]['text']+' / '+own,department=own if own and '회계' not in own else '',account=own if '특별회계' in own else account,source_url=final,download_method='GET_STREAM',spending_only=True,scope_evidence={**scope,'proof':'official_year_spending_section','text':section+' / '+cells[0]['text'],'source_url':final,'require_pdf_scope':True}))
    if not found:found=section_files(text,final,p,title)
    return list({f['url']:f for f in found}.values())


def excluded_urls(text):
    table=regional_budget.Cells();table.feed(text);result=set()
    for row in table.rows:
        if not row:continue
        first=parsers.norm(row[0]['text'])
        if '세입' in first and '세출' not in first or any(x in first for x in ('총괄','총칙','예산규모')):
            for cell in row:
                result.update(link['url'] for link in cell['links'])
    return result


class SectionLinks(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True);self.heading='';self.year_heading='';self.capture=None;self.buffer='';self.anchor=None;self.links=[]
    def handle_starttag(self,tag,attrs):
        attrs=dict(attrs)
        if re.fullmatch(r'h[1-6]',tag) or tag in ('p','div') and any(re.fullmatch(r'h[1-6]',c) for c in attrs.get('class','').split()):
            self.capture=tag;self.buffer=''
        if tag=='a' and attrs.get('href'):self.anchor=dict(url=attrs['href'],text='',heading=self.heading,year_heading=self.year_heading)
    def handle_data(self,text):
        if self.capture:self.buffer+=text+' '
        if self.anchor is not None:self.anchor['text']+=text
    def handle_endtag(self,tag):
        if tag==self.capture:
            self.heading=' '.join(self.buffer.split())
            if re.search(r'20\d{2}',self.heading) and '예산' in self.heading:self.year_heading=self.heading
            self.capture=None
        if tag=='a' and self.anchor is not None:self.links.append(self.anchor);self.anchor=None


def section_files(text,final,p,title):
    parser=SectionLinks();parser.feed(text);found=[]
    for link in parser.links:
        heading=parsers.norm(link['heading'])
        if '세출' not in heading or '세입' in heading or not re.search(r'명세|세출예산서|세출예산내역',heading) or re.search(r'총괄|총칙|규모',heading):continue
        context=link['year_heading']+' '+link['heading']
        scope=page_scope(context,title,p)
        if not scope:continue
        target=urljoin(final,link['url']);own=link['text'].strip()
        if not scoped_links.same_host(target,final) or urlsplit(target).scheme not in ('http','https'):continue
        if not re.search(r'\.(?:pdf|xlsx|hwpx|hwp|zip)(?:$|\?)|filedown|download',target,re.I):continue
        if re.search(r'세입|총괄|총칙|규모|설치|결산',own):continue
        years=set(re.findall(r'20\d{2}',urlsplit(target).path))
        if years and str(p['fiscal_year']) not in years:continue
        own_scope=regional_budget.edition_from_title(own)
        if own_scope and any(own_scope[k]!=p[k] for k in scope):continue
        found.append(dict(url=target,filename=scoped_links.filename(link,target,p),label=link['heading']+' / '+own,department=own if re.search(r'과|실|읍|면|센터|사업소',own) else '',account='특별회계' if '특별회계' in heading else '일반회계' if '일반회계' in heading else '',source_url=final,download_method='GET_STREAM',spending_only=True,scope_evidence={**scope,'proof':'official_year_spending_section','text':context,'source_url':final,'require_pdf_scope':True}))
    return found
