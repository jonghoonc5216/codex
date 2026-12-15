"""Conservative extraction: explicit current-budget cells only, never arithmetic inference."""
import re
import os,time
import hashlib
import unicodedata
import zipfile
from decimal import Decimal, InvalidOperation
from pathlib import Path
from html.parser import HTMLParser
import xml.etree.ElementTree as ET

VERSION = '1.0.0'
MAX_FILE = 512 * 1024 * 1024
MAX_EXPANDED = 400 * 1024 * 1024
UNITS = {'원':1,'천원':1000,'백만원':1000000}
NUMBER = re.compile(r'^[+\-△▲]?\s*\d[\d,]*(?:\.\d+)?$')

def norm(text, ignore_space=True):
    s = unicodedata.normalize('NFC', str(text or ''))
    return re.sub(r'\s+', '' if ignore_space else ' ', s).strip()

def unit_from(text):
    matches=re.findall(r'단\s*위\s*[:：]\s*(백\s*만\s*원|천\s*원|원)',text)
    units={norm(m) for m in matches}
    return next(iter(units)) if len(units)==1 else None

def money(value, unit):
    raw = '' if value is None else str(value).strip()
    if unit not in UNITS or not NUMBER.fullmatch(raw):
        return None,raw,'미확인'
    try:
        n = Decimal(raw.replace(',','').replace('△','-').replace('▲','-')) * UNITS[unit]
        if n != n.to_integral_value() or abs(n) > 9_000_000_000_000_000_000:
            return None,raw,'미확인'
        return int(n),raw,'직접확인'
    except InvalidOperation:
        return None,raw,'미확인'

def safe_zip(path):
    z = zipfile.ZipFile(path)
    total = 0
    if len(z.infolist()) > 2000:
        z.close(); raise ValueError('ZIP 파일 수 제한 초과')
    for i in z.infolist():
        name = i.filename.replace('\\','/')
        total += i.file_size
        if name.startswith('/') or '..' in name.split('/') or ':' in name or i.flag_bits & 1 or total > MAX_EXPANDED:
            z.close(); raise ValueError('안전하지 않거나 너무 큰 ZIP')
    return z

def kind_of(path, filename):
    with Path(path).open('rb') as stream:b = stream.read(512)
    ext = Path(filename).suffix.lower()
    if b.startswith(b'%PDF-'):
        if ext not in ('.pdf',''): raise ValueError('확장자와 PDF 내용 불일치')
        return 'pdf'
    if b.startswith(b'PK'):
        with safe_zip(path) as z:
            names = z.namelist()
        if '[Content_Types].xml' in names and 'xl/workbook.xml' in names:
            if ext != '.xlsx': raise ValueError('XLSX 확장자 불일치')
            return 'xlsx'
        if 'Contents/content.hpf' in names or any(re.fullmatch(r'Contents/section\d+\.xml',x) for x in names):
            if ext != '.hwpx': raise ValueError('HWPX 확장자 불일치')
            return 'hwpx'
        if ext != '.zip': raise ValueError('지원하지 않는 ZIP 문서')
        return 'zip'
    if ext in ('.html','.htm') and b.lstrip().lower().startswith((b'<!doctype html',b'<html',b'<table')):
        return 'html'
    if b.startswith(bytes.fromhex('D0CF11E0A1B11AE1')) and ext == '.hwp':
        return 'hwp'
    raise ValueError('지원 형식: PDF, XLSX, HWPX, HTML, ZIP. 파일의 실제 형식도 일치해야 합니다.')

def item(name, value, unit, page, locator, excerpt, dept='', account='', row=0, x=0):
    amount, raw, status = money(value,unit)
    return dict(raw_name=name.strip(),amount_krw=amount,amount_raw=raw,unit=unit,
                amount_status=status,department=dept,account=account,page=page,
                bbox_or_locator=locator,raw_excerpt=excerpt,row_no=row,x=x)

def digest(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()

def table_items(tables, dept='', account=''):
    items,pages = [],[]
    for page,(title,rs) in enumerate(tables,1):
        text = '\n'.join('\t'.join('' if c is None else str(c) for c in r) for r in rs)
        unit = unit_from(text)
        current = name_col = dept_col = None
        good_header = False
        for row,r in enumerate(rs,1):
            row_unit=unit_from(' '.join(str(c or '') for c in r))
            if row_unit:unit=row_unit
            cells = [norm(c) for c in r]
            cols = [i for i,s in enumerate(cells) if s in ('예산액','당해예산액','당해연도예산액','편성액','금액','본예산액','경정예산액')]
            if cols:
                current = cols[0]
                names = [i for i,s in enumerate(cells) if any(t in s for t in ('사업명','항목명','산출기초','세부사업','편성목')) and i != current]
                if names:
                    name_col=names[0]; good_header=True
                    dept_col=next((i for i,s in enumerate(cells) if s in ('부서','부서명','담당부서')),None)
                continue
            if name_col is None or name_col >= len(r): continue
            name = str(r[name_col] or '').strip()
            if not name or not re.search(r'[가-힣A-Za-z]',name) or unit_from(name): continue
            if norm(name) in ('합계','총계','세출예산사업명세서'): continue
            d = str(r[dept_col] or dept) if dept_col is not None and dept_col < len(r) else dept
            value=r[current] if current < len(r) else None
            it=item(name,value,unit,page,{'sheet':title,'row':row,'name_col':name_col+1,'amount_col':current+1},' | '.join(str(c or '') for c in r),d,account,row)
            it['page_digest']=digest(text);items.append(it)
        pages.append(dict(page=page,locator=title,text=text,status='분석완료' if good_header else '분석오류',error='' if good_header else '항목명/당해 예산액 헤더 식별 실패',digest=digest(text)))
    return items,pages

class HTMLTables(HTMLParser):
    def __init__(self):
        super().__init__();self.tables=[];self.rows=None;self.row=None;self.cell=None;self.depth=0;self.complex=False;self.complex_tables=[]
    def handle_starttag(self,tag,attrs):
        if tag=='table':
            self.depth+=1
            if self.depth==1:self.rows=[];self.complex=False
            else:self.complex=True
        if self.depth!=1:return
        if tag=='tr':self.row=[]
        if tag in ('td','th'):
            self.cell=''
            if any(dict(attrs).get(k,'1')!='1' for k in ('colspan','rowspan')):self.complex=True
        if tag=='br' and self.cell is not None:self.cell+='\n'
    def handle_data(self,s):
        if self.cell is not None:self.cell+=s
    def handle_endtag(self,tag):
        if tag=='table':
            if self.depth==1 and self.rows is not None:self.tables.append(self.rows);self.complex_tables.append(self.complex)
            self.depth-=1;return
        if self.depth!=1:return
        if tag in ('td','th') and self.cell is not None:
            if self.row is not None:self.row.append(self.cell.strip())
            self.cell=None
        if tag=='tr' and self.row is not None:self.rows.append(self.row);self.row=None

def decode_html(b):
    for enc in ('utf-8-sig','cp949'):
        try:return b.decode(enc)
        except UnicodeDecodeError:pass
    return b.decode('utf-8',errors='replace')

def parse(path, kind, dept='', account='', progress=None):
    if kind=='pdf':return parse_pdf(path,dept,account,progress=progress)
    if kind=='xlsx':
        from openpyxl import load_workbook
        with safe_zip(path):pass
        w=load_workbook(path,data_only=True,read_only=True)
        try:
            tables=[]
            for s in w:
                if s.max_row > 100000 or s.max_column > 1000:raise ValueError('시트 크기 제한 초과')
                tables.append((s.title,list(s.values)))
            return table_items(tables,dept,account)
        finally:w.close()
    if kind=='html':
        text=decode_html(Path(path).read_bytes());p=HTMLTables();p.feed(text)
        tables=[]
        for n,rs in enumerate(p.tables,1):
            # Unit outside the table is valid document evidence, never a default.
            if p.complex_tables[n-1]:
                tables.append((f'표 {n} (병합/중첩 구조: 분석 미지원)',[['병합/중첩 표는 원본 확인 필요']]))
            else:tables.append((f'표 {n}',[[f'(단위:{unit_from(text)})']] + rs if unit_from(text) else rs))
        return table_items(tables,dept,account) if tables else ([],[dict(page=1,locator='HTML',text=text,status='분석오류',error='지원 가능한 표 없음',digest=digest(text))])
    if kind=='hwpx':
        tables=[]
        with safe_zip(path) as z:
            for name in sorted(z.namelist()):
                if not re.fullmatch(r'Contents/section\d+\.xml',name):continue
                b=z.read(name)
                if b'<!DOCTYPE' in b or b'<!ENTITY' in b:raise ValueError('XML 외부/내부 엔터티 금지')
                root=ET.fromstring(b);alltext=' '.join(n.text or '' for n in root.iter() if n.tag.split('}')[-1]=='t')
                for n,t in enumerate(x for x in root.iter() if x.tag.split('}')[-1]=='tbl'):
                    rs=[]
                    unsupported=any((x.tag.split('}')[-1]=='cellSpan' and (int(x.attrib.get('colSpan','1'))>1 or int(x.attrib.get('rowSpan','1'))>1)) for x in t.iter())
                    if unsupported:
                        tables.append((name+f' 표{n+1}',[['병합 HWPX 표는 원본 확인 필요']]));continue
                    if unit_from(alltext):rs.append([f'(단위:{unit_from(alltext)})'])
                    for tr in t:
                        if tr.tag.split('}')[-1]!='tr':continue
                        rs.append([''.join(v.text or '' for v in tc.iter() if v.tag.split('}')[-1]=='t') for tc in tr if tc.tag.split('}')[-1]=='tc'])
                    tables.append((name+f' 표{n+1}',rs))
        return table_items(tables,dept,account) if tables else ([],[dict(page=1,locator='HWPX',text='',status='분석오류',error='지원 가능한 표 없음',digest=digest(''))])
    return [],[dict(page=1,locator=kind,text='',status='분석오류',error='HWP 변환기 미설치: PDF 또는 HWPX로 변환 후 업로드',digest=digest(''))]

def grouped_words(words):
    lines=[]
    for w in sorted(words,key=lambda w:(w[1],w[0])):
        match=next((l for l in reversed(lines[-4:]) if abs(l[0]-w[1])<2.5),None)
        if match is None:lines.append([w[1],[w]])
        else:match[1].append(w)
    return [(y,sorted(ws,key=lambda w:w[0])) for y,ws in lines]

def verify_pdf_scope(path,year,budget_type,revision,*,source_scope=None,approval_status=None):
    import fitz
    with fitz.open(path) as doc:
        text=norm(' '.join(doc[n].get_text() for n in range(min(5,len(doc)))))
    years=set(re.findall(r'(20\d{2})년도?',text))
    if str(year) not in years:raise ValueError('자동수집 원문에서 선택한 회계연도를 확인하지 못했습니다. 원문을 확인해 직접 업로드하세요.')
    # Strong article evidence can identify the main budget when the cover only says 예산안.
    proof=bool(source_scope and source_scope.get('proof')=='official_explicit_edition' and all(source_scope.get(k)==v for k,v in dict(fiscal_year=year,budget_type=budget_type,revision_no=revision,approval_status=approval_status).items()))
    first=re.search(r'(20\d{2})년도?',text)
    if first and first[1]!=str(year):raise ValueError('공식 게시글과 PDF 앞부분의 회계연도가 다릅니다.')
    draft=bool(re.search(r'본예산(?:서)?(?:\(안\)|안)|년도예산(?:서)?(?:\(안\)|안)',text[:1500]))
    if approval_status=='확정' and draft:raise ValueError('확정 예산서로 선택했으나 원문은 예산안입니다.')
    if budget_type=='본예산':
        if re.search(r'(?:제)?[1-9]\d*회(?:추가경정|추경)',text[:1500]):raise ValueError('본예산 게시글과 달리 PDF는 추경입니다.')
        if not any(t in text for t in ('본예산','당초예산')) and not proof:raise ValueError('원문에서 본예산 구분을 확인하지 못했습니다.')
    if budget_type=='추경' and not (re.search(rf'추경{revision}회',text) or re.search(rf'(?:제)?{revision}회(?:추가경정|추경)',text)):raise ValueError('원문에서 선택한 추경 회차를 확인하지 못했습니다.')


def is_revenue_page(text):
    value=norm(text[:1400])
    revenue=any(x in value for x in ('세입예산사업명세서','세입예산명세서','세입예산서','세입총괄표'))
    spending=any(x in value for x in ('세출예산사업명세서','세출예산명세서'))
    return revenue and not spending


def parse_pdf(path, dept='', account='', progress=None):
    import fitz
    items,pages=[],[]
    active_dept,active_account=dept,account
    began=time.monotonic();time_limit=max(10,min(300,float(os.environ.get('BUDGET_ANALYSIS_SECONDS','120'))))
    with fitz.open(path) as doc:
        if len(doc)>15000:raise ValueError('PDF 페이지 수 제한 초과')
        for pn,page in enumerate(doc,1):
            if time.monotonic()-began>time_limit:
                reason=f'분석 시간 한도로 {pn}쪽 이후 미분석 · 원문 수동 확인 필요'
                pages.append(dict(page=pn,locator=f'PDF {pn}쪽 이후 미분석',text='',status='분석오류',error=reason,digest=digest('')))
                break
            if progress:progress(pn,len(doc))
            text=page.get_text(); dg=digest(text)
            if is_revenue_page(text):
                pages.append(dict(page=pn,locator=f'PDF {pn}쪽',text=text,status='대상제외(세입)',error='사용자 수집 범위: 세출 자료만 검색·분석',digest=dg));continue
            words=page.get_text('words');lines=grouped_words(words)
            dm=re.search(r'부서\s*[:：]\s*([^\n]+)',text)
            pd=dm.group(1).strip() if dm else active_dept
            active_dept=pd
            am=re.search(r'(일반회계|[^\s]+특별회계)',text)
            ac=am.group(1) if am else active_account
            active_account=ac
            u=unit_from(text)
            heads=[w for w in words if norm(w[4]) in ('예산액','경정예산액','당해예산액') and w[1]<page.rect.height*.45]
            current=min(heads,key=lambda w:w[0]) if heads else None
            # Some PDFs separate the three Korean syllables into individual words.
            if current is None:
                for y,ws in lines:
                    for i in range(len(ws)-2):
                        if ''.join(w[4] for w in ws[i:i+3])=='예산액' and y<page.rect.height*.45:
                            ww=ws[i:i+3];current=(ww[0][0],y,ww[-1][2],max(w[3] for w in ww),'예산액');break
                    if current:break
            status='분석완료';error=''
            if not text.strip() or '\ufffd' in text:
                status='분석오류';error='스캔/OCR 필요 또는 깨진 문자'
            elif not current:
                status='분석오류';error='당해 예산액 열 식별 실패 (목차/총괄/비표준 페이지 포함)'
            pages.append(dict(page=pn,locator=f'PDF {pn}쪽',text=text,status=status,error=error,digest=dg))
            if not current:continue
            right_heads=[w for w in words if w[0]>current[2]+15 and abs(w[1]-current[1])<20 and any(t in norm(w[4]) for t in ('전년도','기정','비교','예산액','증감'))]
            next_head=min(right_heads,key=lambda w:w[0]) if right_heads else None
            next_x=(next_head[0]+next_head[2])/2 if next_head else current[2]+110
            # Header is centered inside the amount column. Use midpoint to next column.
            right=((current[0]+current[2])/2+next_x)/2
            left=current[0]-35
            page_items=[]
            for rn,(y,ws) in enumerate(lines,1):
                if y<=current[3]+3 or y>page.rect.height-25:continue
                name_ws=[w for w in ws if w[0]<left]
                amount_ws=[w for w in ws if w[0]>=left and w[2]<=right+3 and NUMBER.fullmatch(w[4])]
                name=' '.join(w[4] for w in name_ws).strip()
                excerpt=' '.join(w[4] for w in ws)
                # Funding breakdown and multiplication formula are not an item's explicit amount.
                if name and re.match(r'^[\d,\.]+\s*원',name):
                    if len(amount_ws)==1 and page_items:
                        prev=page_items[-1]
                        if prev['amount_raw']=='' and 0<y-prev['_bottom']<19:
                            a,raw,st=money(amount_ws[0][4],u)
                            prev.update(amount_krw=a,amount_raw=raw,amount_status='구조연결(검토필요)' if a is not None else st)
                            prev['bbox_or_locator']['bbox'][3]=max(w[3] for w in ws)
                            prev['bbox_or_locator']['bbox'][2]=max(prev['bbox_or_locator']['bbox'][2],max(w[2] for w in ws))
                            prev['raw_excerpt']+='\n'+excerpt
                    continue
                if any(norm(w[4]) in ('국','도','군','시','균','기','특','채','기금','도비','국비','시비','군비') for w in ws):continue
                if not name:
                    if len(amount_ws)==1 and page_items and all(NUMBER.fullmatch(w[4]) for w in ws):
                        prev=page_items[-1]
                        if prev['amount_raw']=='' and 0<y-prev['_bottom']<19:
                            a,raw,st=money(amount_ws[0][4],u)
                            prev.update(amount_krw=a,amount_raw=raw,amount_status='구조연결(검토필요)' if a is not None else st)
                            prev['bbox_or_locator']['bbox'][3]=max(w[3] for w in ws)
                            prev['bbox_or_locator']['bbox'][2]=max(prev['bbox_or_locator']['bbox'][2],max(w[2] for w in ws))
                            prev['raw_excerpt']+='\n'+excerpt
                    continue
                if not re.search(r'[가-힣]',name) or unit_from(name) or any(k in norm(name) for k in ('부서ㆍ정책','세출예산사업명세서','전년도예산액')):continue
                if page_items and not re.match(r'^[○◎●□◇◆▪▶\d]',name) and 0<y-page_items[-1]['_bottom']<4 and abs(name_ws[0][0]-page_items[-1]['x'])<5:
                    prev=page_items[-1];prev['raw_name']+=name;prev['raw_excerpt']+='\n'+excerpt;prev['_bottom']=max(w[3] for w in ws)
                    if len(amount_ws)==1:
                        a,raw,st=money(amount_ws[0][4],u);prev.update(amount_krw=a,amount_raw=raw,amount_status='구조연결(검토필요)' if a is not None else st)
                    prev['bbox_or_locator']['bbox'][2]=max(prev['bbox_or_locator']['bbox'][2],max(w[2] for w in ws));prev['bbox_or_locator']['bbox'][3]=max(w[3] for w in ws)
                    continue
                value=amount_ws[0][4] if len(amount_ws)==1 else None
                bbox=[min(w[0] for w in ws),min(w[1] for w in ws),max(w[2] for w in ws),max(w[3] for w in ws)]
                it=item(name,value,u,pn,{'bbox':bbox},excerpt,pd,ac,rn,name_ws[0][0]);it['page_digest']=dg;it['_bottom']=bbox[3];page_items.append(it)
            items.extend(page_items)
    return items,pages
