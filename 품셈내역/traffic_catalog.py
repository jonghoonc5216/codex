"""Source tables for the traffic-engineering standard and impact assessment notice."""

import hashlib
import re
from pathlib import Path

import pdfplumber

from catalog_tables import compact, normalize_text, page_lines, reference_lines
from field_catalog import CHAPTER, HEADING
from quantity_catalog import resource


TRAFFIC_GRADES = ("기술사", "특급기술자", "고급기술자", "중급기술자", "초급기술자", "보조원")
TRAFFIC_RATE_INDICES = (0, 1, 2, 3, 4, 6)
VALUE = re.compile(r"(?:\d[\d,]*(?:\.\d+)?|\.\d+)")
GROUP = re.compile(r"^\d+\.\s*")
SUBTITLE = re.compile(r"^\((\d+)\)\s+(.+)$")
SYMBOLS = "①②③④⑤⑥⑦⑧⑨⑩㉮㉯㉰㉱㉲㉳㉴㉵"
VERIFIED_TRAFFIC_HASH = "6531e4f4085481286f51ed2488e67408eea73b5dc00d63aad7bbec5372b22b26"
VERIFIED_EVALUATION_HASH = "7a26e12b8d2aff890105ab46bcb25ecacd3785330b3a661983ebc8f249e0bbe1"


def coefficient_details(pages, file):
    descriptions = {}
    for number in pages:
        for table in file.pages[number-1].extract_tables():
            for row in table:
                cells = [normalize_text(cell) for cell in row]
                for index,cell in enumerate(cells):
                    if len(cell) > 1 and cell[0] in SYMBOLS and any(c.isalpha() for c in cell[1:]):
                        descriptions.setdefault(cell[0], []).append((cell[1:].strip(), cells[index+1:]))
    return descriptions


def traffic_tables(document, start, end):
    """Group table continuations with the preceding scheme inside one TOC section."""
    groups, references = [], []
    for number in range(start,end):
        page = document.pages[number-1]
        text = page.extract_text() or ""
        lines = page_lines(text)
        if lines and compact(lines[0]).endswith("부록"):
            break
        compact_text = compact(text)
        if "기준인원" in compact_text and "기본업무" in compact_text:
            for table in page.find_tables():
                cells = table.extract()
                header = cells[0]
                if not any("환산" in (cell or "") for cell in header) or "단위" not in header:
                    continue
                before = page.crop((0,0,page.width,max(table.bbox[1],1))).extract_text() or ""
                subtitle = next((match[2] for line in reversed(page_lines(before)) if (match:=SUBTITLE.fullmatch(line))), None)
                if subtitle or not groups:
                    groups.append({"subtitle":subtitle,"tables":[],"pages":[],"notes":[]})
                group = groups[-1]
                group["tables"].append(cells)
                group["pages"].append(number)
                group["notes"].extend(line for line in lines if re.match(r"주\s*\d",line))
        if any(re.match(r"^[마바사]\s*\.\s*(?:환산|보정|적용)계수",line) for line in lines) or (
                groups and "구분항목세부내용" in compact_text):
            references.append(number)
        page.close()
    return groups,references


def traffic_basis(group, code, name, references, document, verified):
    quantities, resources = {}, []
    descriptions = coefficient_details(references, document)
    rounding = 2 if code in ("2-12","5-3") else 1
    parent, sector = "", ""
    for table in group["tables"]:
        header = table[0]
        unit_col = header.index("단위")
        factor_col = next(i for i,value in enumerate(header) if "환산" in (value or ""))
        grade_columns = table[1][unit_col+1:factor_col]
        grades = [compact(label or "") for label in grade_columns]
        if grades not in [list(TRAFFIC_GRADES[:n]) for n in (5,6)]:
            raise ValueError(f"{code} {name}: 인력 등급 배열을 확인해 주세요.")
        correction_cols = range(factor_col+1,len(header))
        symbols = [compact(table[1][i] or "") for i in correction_cols]
        unit = ""
        for row in table[2:]:
            if row[unit_col] is not None:
                unit = normalize_text(row[unit_col])
            label = normalize_text(" ".join(c or "" for c in row[:unit_col]))
            if not label:
                continue
            rate_values = [normalize_text(c) for c in row[unit_col+1:factor_col]]
            if not any(VALUE.fullmatch(v) for v in rate_values):
                if code == "3-1" and label in ("교통/토목","정보통신"):
                    sector = label
                elif not unit:
                    parent = label
                continue
            factors = list(dict.fromkeys(s for s in (row[factor_col] or "") if s in SYMBOLS))
            if not factors or not unit:
                raise ValueError(f"{code} {name}: {label}의 원단위 또는 환산계수를 확인해 주세요.")
            for i,symbol in zip(correction_cols,symbols,strict=True):
                mark = compact(row[i] or "")
                if mark in {"●","○","◯"} and symbol in SYMBOLS:
                    factors.append(symbol)
                elif mark not in {"","-","–"}:
                    raise ValueError(f"{code} {name}: {label}의 보정계수 표시를 확인해 주세요.")
            if any(v not in {"","-","–"} and not VALUE.fullmatch(v) for v in rate_values):
                raise ValueError(f"{code} {name}: {label}의 소요인력 값을 확인해 주세요.")
            values = [float(v.replace(",","")) if VALUE.fullmatch(v) else None for v in rate_values]
            label = " · ".join(part for part in (sector,parent,label) if part)
            resources.extend(traffic_resources(label,unit,values+[None]*(6-len(values)),factors))
    if not resources:
        raise ValueError(f"{code} {name}: 산정할 소요인력 표에 수치가 없습니다.")
    all_symbols = {key for row in resources for key in row["corrections"]}
    for symbol in (symbol for symbol in SYMBOLS if symbol in all_symbols):
        candidates = descriptions.get(symbol,[])
        labels = {label for label,_ in candidates}
        description = next(iter(labels)) if len(labels)==1 else ("환산계수" if symbol <= "⑩" else "보정계수")
        kwargs = {}
        if candidates and all(
            compact(label) == "식" and values and re.fullmatch(r"[∙·•]?1(?:\.0+)?",compact(values[0]))
            for label,values in candidates
        ) and all(compact(row["basisUnit"]) in ("식","1식") for row in resources if symbol in row["corrections"]):
            kwargs["initial"] = 1
        quantities[symbol] = configuration(symbol,f"{symbol} {description}",decimals=rounding,**kwargs)
    guidance = "원본 기준인원수에 업무별 환산·보정계수를 곱합니다. 원본 기준을 펼쳐 필요한 적용값을 입력하세요."
    if verified:
        quantities,guidance = verified_traffic_factors(code,quantities,guidance)
    refs = [
        {"page":p,"lines":reference_lines(page_lines(document.pages[p-1].extract_text() or ""))}
        for p in references
    ]
    return {"code":code,"title":name,"chapter":int(code[0]),"pages":sorted(set(group["pages"])),
            "toc":group["pages"][0]-3,"rows":[],"quantities":list(quantities.values()),"resources":resources,
            "rounding":rounding,"costRates":{"overhead":110,"technical":20},
            "factorPages":references,"reference":refs,
            "guidance":guidance,
            "notes":list(dict.fromkeys(group["notes"]))}


def verified_traffic_factors(code,quantities,guidance):
    if code in ("2-1","2-2","2-3","2-4","2-5"):
        rural = code=="2-2" and "②" in quantities
        key = "②" if rural else "①"
        floor, base = (30000,60000) if rural else (0 if code=="2-1" else 50000,100000)
        label = "행정인구 (동지역 제외, 명)" if rural else "발주연도 행정인구 (명)"
        quantities[key].update(derived="traffic-population",minimum=floor,base=base)
        quantities = {"population":configuration("population",label,min=1),**quantities}
        quantities["③" if code=="2-2" else "②"].setdefault("initial",1)
        if code=="2-1":
            quantities["㉮"].update(choices=[
                ["0.8","기본계획 변경"],["0.9","기본계획 변경 및 중기계획"],["1","기본 또는 중기계획"],
            ])
        if code=="2-4":
            quantities["㉮"].update(choices=[["0.9","기타지역"],["1","경기도"],["1.1","특별·광역시"]])
        population = f"max(인구, {floor:,})" if floor else "인구"
        guidance += f" 사업규모 환산계수 {key} = ({population} ÷ {base:,})^0.4, 소수점 첫째 자리까지."
    if code == "5-5":
        quantities["①"].update(label="① 계획면적 환산계수",derived="traffic-area")
        quantities["②"].setdefault("initial",1)
        quantities = {"area":configuration("area","계획면적 (㎡)",area=True),**quantities}
        guidance += " ① = (max(사업면적, 30,000) ÷ 100,000)^0.6, 소수점 첫째 자리까지."
    return quantities,guidance


def traffic_catalog(path, progress=lambda *_:None):
    path = Path(path)
    pdf_hash = hashlib.sha256(path.read_bytes()).hexdigest()
    with pdfplumber.open(path) as document:
        cover = compact(document.pages[0].extract_text() or "")
        if "교통표준품셈" not in cover or len(document.pages) < 185:
            raise ValueError("교통 표준품셈 전체 PDF를 선택해 주세요.")
        edition = re.search(r"(20\d{2})\.\s*(0[1-9]|1[0-2])\.",cover)
        if not edition:
            raise ValueError("교통 표준품셈의 공표연월을 확인할 수 없습니다.")
        contents, chapters, entries = [], {}, []
        for page in document.pages[1:3]:
            for line in page_lines(page.extract_text() or ""):
                if m:=HEADING.fullmatch(line):
                    contents.append((m[1],m[2],int(m[3])+3))
                if m:=CHAPTER.fullmatch(line):
                    chapters[int(m[1])] = m[2]
        if len(contents)!=35 or len({code for code,_,_ in contents})!=35:
            raise ValueError("교통 표준품셈의 2~5장 업무 목차 35개를 대조할 수 없습니다.")
        for i,(code,title,start) in enumerate(contents):
            end = contents[i+1][2] if i+1<len(contents) else len(document.pages)+1
            progress(5+round(i/len(contents)*90),f"{code} {title} 기준표 확인 중")
            groups,references = traffic_tables(document,start,end)
            if not groups:
                raise ValueError(f"{code} {title}의 기준인원수를 확인할 수 없습니다.")
            for group in groups:
                name = title if not group["subtitle"] or compact(title)==compact(group["subtitle"]) else f"{title} · {group['subtitle']}"
                entries.append(traffic_basis(group,code,name,references,document,pdf_hash==VERIFIED_TRAFFIC_HASH))
        if len(entries)!=48:
            raise ValueError(f"교통 표준품셈 48개 세부업무 중 {len(entries)}개의 산정표를 확인했습니다.")
        return {"schema":2,"published":f"{edition[1]}.{edition[2]}","pageCount":len(document.pages),
                "pdfHash":pdf_hash,"chapters":chapters,"entries":entries}


def traffic_resources(label, unit, values, corrections, **options):
    return [
        resource(label, grade, "인·일", value, corrections=corrections, rateIndex=index, basisUnit=unit, **options)
        for grade, index, value in zip(TRAFFIC_GRADES, TRAFFIC_RATE_INDICES, values, strict=True)
        if value and value > 0
    ]


def configuration(key, label, **settings):
    return {"key": key, "label": label, **settings}


def evaluation_catalog(path, progress=lambda *_: None):
    """The 2021 notice, Appendix (Article 5(2)), and the formula on the following page."""
    path = Path(path)
    pdf_hash = hashlib.sha256(path.read_bytes()).hexdigest()
    if pdf_hash != VERIFIED_EVALUATION_HASH:
        raise ValueError("교통영향평가 산정기준의 개정판은 산식 검증이 필요합니다. 현재 검증본을 유지합니다.")
    with pdfplumber.open(path) as pdf:
        if len(pdf.pages) != 5 or "교통영향평가대행비용산정기준" not in compact(pdf.pages[0].extract_text() or ""):
            raise ValueError("교통영향평가 대행비용 산정기준 전체 PDF를 선택해 주세요.")
        appendix, formula = pdf.pages[3:5]
        formula_text = compact(formula.extract_text() or "")
        if any(marker not in formula_text for marker in ("대상사업범위증가", "도시교통정비지역(1.0)", "교통권역(0.7)", "약식교통영향평가(0.7)")):
            raise ValueError("사업규모·가중치의 적용기준을 확인할 수 없습니다.")
        table = next((t for t in appendix.extract_tables() if len(t[0]) == 9 and
                      compact(t[0][3] or "") == "기술사" and compact(t[0][-1] or "") == "보조"),None)
        if table is None:
            raise ValueError("별표의 6개 직급별 소요인력 표를 확인할 수 없습니다.")
        quantities = [
            configuration("scope", "대상사업 범위 X (Y와 같은 단위)", min=0.000001),
            configuration("basis-scope", "법정 대상사업 기준 Y (X와 같은 단위)", min=0.000001),
            configuration("project-kind", "대상사업", choices=[["1","건축물"],["1.3","개발사업"],["0","도로·철도사업"]]),
            configuration("road-weight", "도로·철도 가중치 (1.0~1.2)", min=1, max=1.2, initial=1,
                          when={"key":"project-kind","value":0}),
            configuration("region", "대상 지역", choices=[["1","도시교통정비지역"],["0.7","교통권역"]]),
            configuration("assessment-mode", "평가 유형", choices=[["1","일반"],["0.7","약식"],["2","변경심의"]], initial=1),
            configuration("scope-factor", "사업범위 할증률 α", derived="evaluation-scope"),
            configuration("project-factor", "대상사업 가중치", derived="evaluation-project"),
            configuration("assessment-factor", "약식 가중치", derived="evaluation-mode"),
            configuration("simulation", "시뮬레이션 분석", choices=[["0","제외"],["1","포함"]], initial=0),
            configuration("construction", "공사 중 교통처리대책", choices=[["0","제외"],["1","포함"]], initial=0),
        ]
        resources = []
        checks = [0.] * 6
        group = ""
        totals = None
        category_key = ""
        for cells in table[1:]:
            if cells[0]:
                marker = normalize_text(cells[0])
                if GROUP.match(marker):
                    group = marker
                    category_key = "review-" + marker.split(".")[0]
                    quantities.append(configuration(
                        category_key, group, choices=[["0","제외"],["1","포함"]],
                        when={"key":"assessment-mode","value":2}, otherwise=1,
                    ))
            label = normalize_text(" ".join(cell or "" for cell in cells[1:3]))
            nums = [normalize_text(cell) for cell in cells[-6:]]
            if compact(cells[0] or "") == "합계":
                totals = [float(value) for value in nums]
            if not group or not label or compact(label) in {"계","소계","합계"} or not all(VALUE.fullmatch(value) for value in nums):
                continue
            values = [float(value.replace(",","")) for value in nums]
            checks = [a+b for a,b in zip(checks,values,strict=True)]
            factors = ["scope-factor","project-factor","region","assessment-factor",category_key]
            if "시뮬레이션" in label:
                factors.append("simulation")
            if "공사중교통처리대책" in compact(label):
                factors.append("construction")
            resources.extend(traffic_resources(f"{group} · {label}","기준사업",values,factors))
        if len(resources) != 25 * 6 or totals is None or any(abs(total-check) > .005 for total,check in zip(totals,checks,strict=True)):
            raise ValueError("교통영향평가 별표의 세부공정과 직급별 합계가 원본과 일치하지 않습니다.")
        entry = {
            "code":"별표","title":"교통영향평가 대행","pages":[4,5],"toc":4,"rows":[],
            "quantities":quantities,"resources":resources,"costRates":{"overhead":110,"technical":20},
            "costBounds":{"overhead":{"min":110,"max":120},"technical":{"min":20,"max":40}},
            "factorPages":[5],
            "reference":[{"page":5,"lines":reference_lines(page_lines(formula.extract_text() or ""))}],
            "guidance":"별표 기준인원수 × (대상사업 범위 X ÷ 법정 기준 Y)^0.4 × 사업·지역·약식 가중치",
            "notes":["국토교통부고시 제2021-186호 별표 및 제5조~제8조를 적용했습니다.",
                     "대상사업 범위와 법정 기준은 같은 단위로 입력합니다. 변경심의는 해당 공정을 선택합니다.",
                     "현황조사비·여비·차량임차료 등은 별도 직접경비에 입력합니다."],
        }
    progress(95,"교통영향평가 산정기준 대조 완료")
    return {"schema":2,"published":"2021.02.15","pageCount":5,
            "pdfHash":pdf_hash,"entries":[entry]}
