"""팀원 WorkbookData의 고정 열/조경 2단 헤더를 읽는다. 원본은 수정하지 않는다."""
import sys, io, json, zipfile, datetime, math, re
import openpyxl
sys.stdout.reconfigure(encoding='utf-8')

def text(v): return str(v).strip() if v is not None else ''
def numeric(v):
    try:
        n=float(text(v).replace(',',''))
        return n if math.isfinite(n) else None
    except (ValueError,TypeError): return None
def day(v):
    if isinstance(v,(datetime.datetime,datetime.date)): return v.strftime('%Y-%m-%d')
    for f in ('%Y-%m-%d %H:%M:%S','%Y-%m-%d','%Y.%m.%d','%Y/%m/%d'):
        try: return datetime.datetime.strptime(text(v),f).strftime('%Y-%m-%d')
        except ValueError: pass
    return None
def read(content):
    with zipfile.ZipFile(io.BytesIO(content)) as z:
        if len(z.infolist())>10000 or sum(i.file_size for i in z.infolist())>100*1024*1024: raise ValueError('엑셀 압축 해제 크기가 너무 큽니다.')
        if any(i.flag_bits&1 for i in z.infolist()): raise ValueError('암호가 설정된 엑셀은 읽을 수 없습니다.')
        for i in z.infolist():
            if i.filename.endswith('.xml'):
                data=z.read(i)
                if b'<!DOCTYPE' in data or b'<!ENTITY' in data: raise ValueError('외부 XML 참조가 있는 엑셀은 지원하지 않습니다.')
    w=openpyxl.load_workbook(io.BytesIO(content),read_only=True,data_only=True,keep_links=False)
    try:
        s=w.active
        if s.max_row>20000 or s.max_column>1000: raise ValueError('실적 엑셀은 20,000행·1,000열 이내로 올려주세요.')
        rows=s.iter_rows(values_only=True); h1=next(rows); h2=next(rows)
        for col,label in {0:'회사명',3:'준공일',6:'법령',7:'법령_세부',8:'용역명1',12:'총계약금액',13:'삼안지분금액'}.items():
            if col>=len(h1) or re.sub(r'\s+','',text(h1[col]))!=label: raise ValueError('팀원 실적 엑셀의 고정 열 구조가 다릅니다: '+label)
        tech={}; on=False
        for i,(group,name) in enumerate(zip(h1,h2)):
            if text(group)=='조경': on=True
            elif on and text(group): break
            if on and text(name):
                if text(name) in tech: raise ValueError('조경 기술자 이름이 중복됩니다. 동명이인 열을 구분하세요.')
                tech[text(name)]=i
        if not tech: raise ValueError('조경 분야 기술자 2단 헤더를 찾지 못했습니다.')
        records=[]; missing_date=missing_amount=missing_name=unknown_nature=unusual_marker=0
        for i,row in enumerate(rows,start=3):
            if not any(row[:15]): continue
            get=lambda c: row[c] if c<len(row) else None
            name=text(get(8))
            missing_name+=not bool(name)
            completed=day(get(3)); total=numeric(get(12)); share=numeric(get(13))
            missing_date+=completed is None; missing_amount+=total is None or share is None
            unknown_nature+=not bool(text(get(5)))
            unusual_marker+=sum(1 for n,c in tech.items() if get(c) not in (None,'') and text(get(c))!=n)
            records.append(dict(row=i,company=text(get(0)),completed=completed,nature=text(get(5)),law=text(get(6)),lawDetail=text(get(7)),service=name,amountTotal=total,amountShare=share,technicians=[n for n,c in tech.items() if get(c) not in (None,'')]))
        if not records: raise ValueError('실적 엑셀에 데이터가 없습니다.')
        warnings=[]
        if missing_date: warnings.append(f'준공일 확인 필요 {missing_date}행: 기간 조건을 적용하면 해당 행은 제외됩니다.')
        if missing_amount: warnings.append(f'금액 확인 필요 {missing_amount}행: 해당 금액의 조건을 적용하면 그 행은 제외됩니다.')
        if missing_name: warnings.append(f'용역명 확인 필요 {missing_name}행: 법령 키워드로 집계될 수 있으며 행 번호로 구분합니다.')
        if unknown_nature: warnings.append(f'공공·민간 구분 미기재 {unknown_nature}행: 기존 프로그램과 같이 집계 대상에 포함되므로 원본 확인이 필요합니다.')
        if unusual_marker: warnings.append(f'기술자 이름과 다른 참여 표기 {unusual_marker}칸: 기존 프로그램과 같이 비어 있지 않은 칸을 참여로 간주합니다. 참여 증빙을 확인하세요.')
        return dict(sheet=s.title,records=records,technicians=list(tech),companies=sorted(set(r['company'] for r in records)),warnings=warnings,unit='백만원')
    finally: w.close()
try:
    result=read(sys.stdin.buffer.read(10*1024*1024+1))
except Exception as e: result={'error':str(e)[:400]}
sys.stdout.write(json.dumps(result,ensure_ascii=False))
