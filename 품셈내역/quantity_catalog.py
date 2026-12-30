"""Catalogs for the published disaster, surveying and ground-investigation tables."""

import hashlib
import json
import re
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile


DISASTER_GROUPS = [
    ("2-1-1", "도 자연재해저감 종합계획", 3),
    ("2-1-2", "시·군 자연재해저감 종합계획", 4),
    ("2-2", "우수유출저감대책", 1),
    ("2-3", "소하천정비종합계획", 3),
    ("2-4", "소규모 공공시설 안전점검 및 정비계획", 1),
    ("2-5", "댐·저수지 비상대처계획", 2),
    ("3-1", "자연재해위험개선지구 정비·실시계획", 1),
    ("3-2", "우수유출저감시설 실시계획", 1),
    ("3-3", "소하천정비사업 실시설계", 3),
    ("3-4", "소규모 공공시설 정비사업 실시계획", 1),
    ("3-5", "침수흔적도 작성", 1),
    ("4-1-1", "재해영향성검토(광역계획)", 1),
    ("4-1-2", "재해영향성검토(일반사업계획)", 1),
    ("4-1-3", "재해영향평가(면개념사업)", 2),
    ("4-1-4", "재해영향평가(선개념사업)", 2),
    ("4-1-5", "소규모 재해영향평가", 2),
    ("4-2", "재해복구사업 분석·평가", 1),
    ("4-3", "자연재해위험개선지구 정비사업 분석·평가", 1),
]
DISASTER_ANCHORS = (
    "도 자연재해저감 종합계획 수립", "자연재해저감 종합계획 수립", "우수유출저감대책 수립",
    "소하천정비종합계획", "소규모공공시설 안전점검 및 정비계획", "댐ㆍ저수지 비상대처계획 수립",
    "자연재해위험개선지구", "우수유출저감시설 실시계획", "소하천정비사업 실시설계",
    "소규모 공공시설 정비사업 실시계획", "침수흔적도 작성", "재해영향성검토(광역계획)",
    "재해영향성검토(일반사업계획)", "재해영향평가(면개념사업)", "재해영향평가(선개념사업)",
    "소규모 재해영향평가", "재해복구사업 분석평가", "자연재해위험개선지구 정비사업 분석·평가",
)
GRADES = ("기술사","특급기술자","고급기술자","중급기술자","초급기술자","중급숙련기술자","초급숙련기술자")
GRADE_INDICES = (0,1,2,3,4,6,7)
NUMBER = re.compile(r"\d+(?:\.\d+)?")


def resource(label, rate, unit, basis, quantity=None, **options):
    return {"label":label, "rateKey":rate, "rateLabel":rate, "unit":unit,
            "basis":basis, "quantity":quantity, **options}


def disaster_tables(path):
    path = Path(path)
    with ZipFile(path) as archive:
        members = [item for item in archive.infolist() if re.fullmatch(r"Contents/section\d+.xml",item.filename)]
        if not members or sum(item.file_size for item in members) > 35_000_000:
            raise ValueError("방재분야 표준품셈 HWPX 전체 원본을 확인해 주세요.")
        source = [archive.read(item) for item in members]
    roots = [ElementTree.fromstring(part) for part in source]
    text = re.sub(r"\s+","", " ".join(roots[0].itertext())[:4000])
    edition = re.search(r"행정안전부고시제(20\d{2})[-–](\d+)호",text)
    if not edition or "방재분야표준품셈" not in text:
        raise ValueError("행정안전부 방재분야 표준품셈 HWPX를 선택해 주세요.")
    tables = []
    for root in roots:
        for table in root.findall(".//{*}tbl"):
            rows = [
                [" ".join(" ".join(cell.itertext()).split()) for cell in row.findall("{*}tc")]
                for row in table.findall("{*}tr")
            ]
            if len(rows) > 3 and "소요인력" in re.sub(r"\s","", " ".join(rows[0])) and len(rows[1]) in (6,7):
                if re.sub(r"\s","", rows[1][0]) == "기술사":
                    tables.append(rows)
    if len(tables) != sum(count for _,_,count in DISASTER_GROUPS):
        raise ValueError("기존 산정표와 원단위·등급 구성이 달라 기준을 확인해 주세요.")
    return edition, tables


def disaster_catalog(path, progress=lambda *_: None):
    path = Path(path)
    edition, tables = disaster_tables(path)
    entries = []
    offset = 0
    for (code, title, table_count), anchor in zip(DISASTER_GROUPS,DISASTER_ANCHORS,strict=True):
        if re.sub(r"\s","",anchor) not in re.sub(r"\s","",tables[offset][2][0]):
            raise ValueError(f"{title}의 원본 표 제목 또는 배치가 달라 기준을 다시 확인해 주세요.")
        quantities, resources, notes = {}, [], []
        for table in tables[offset:offset + table_count]:
            corrected = "보정계수" in table[0]
            first_rate = 3 if corrected else 2
            end_rate = first_rate + len(table[1])
            for row in table[2:]:
                if len(row) < end_rate or not row[1] or not any(NUMBER.fullmatch(v) for v in row[first_rate:end_rate]):
                    continue
                label, unit = row[:2]
                factors = []
                unit = re.sub(r"\s+","",unit)
                if corrected and row[2]:
                    for symbol in re.findall(r"_(?:\{\s*([0-9]+(?:-[0-9]+)?)\s*\}|\s*([0-9]+(?:-[0-9]+)?))", row[2]):
                        name = next(value for value in symbol if value)
                        key = "alpha-" + name
                        quantities.setdefault(key,{"key":key,"label":f"보정계수 α{name}"})
                        factors.append(key)
                    if not factors:
                        key = f"adjust-{len(quantities)+1}"
                        quantities[key] = {"key":key,"label":f"{label} 보정계수 ({row[2]})"}
                        factors.append(key)
                quantity = None
                if not factors and unit not in ("식","1식","1건","건","항목"):
                    quantity = f"qty-{len(quantities)+1}"
                    quantities[quantity] = {"key":quantity,"label":f"{label} 적용 배수 (기준 {unit})"}
                for grade, rate_index, value in zip(GRADES,GRADE_INDICES,row[first_rate:end_rate]):
                    if NUMBER.fullmatch(value) and float(value) > 0:
                        resources.append(resource(label,grade,"인·일",float(value),quantity,
                                                   corrections=factors,rateIndex=rate_index))
                if len(row) > end_rate and row[end_rate]:
                    notes.append(f"{label} · {row[end_rate]}")
        offset += table_count
        if not resources:
            raise ValueError(f"{title}의 소요인력 기준을 확인해 주세요.")
        entries.append({"code":code,"chapter":int(code[0]),"title":title,"toc":code,"pages":[],"rows":[],
                        "quantities":list(quantities.values()),"resources":resources,
                        "costRates":{"overhead":110,"technical":20},
                        "guidance":"공식 소요인력 표의 직급별 원단위를 적용합니다. 원본 조항의 보정계수 또는 원단위 대비 배수를 입력하세요.",
                        "notes":["제경비 110~120%, 기술료 20~40% 중 사업에 적용할 요율을 입력합니다. 직접경비는 실비를 입력합니다.",
                                 *dict.fromkeys(notes)]})
        progress(10 + round(offset / len(tables) * 85), title + " 소요인력 확인 중")
    return {"schema":2,"published":f"제{edition[1]}-{edition[2]}호","pageCount":None,
            "chapters":{2:"기본계획",3:"실시계획",4:"평가"},
            "pdfHash":hashlib.sha256(path.read_bytes()).hexdigest(),"entries":entries}


def quantity_pdf_revision(path, baseline):
    """Keep the verified quantities attached to the exact source edition."""
    if hashlib.sha256(Path(path).read_bytes()).hexdigest() != baseline.get("pdfHash"):
        raise ValueError("이 원본은 수량표 개정 검증이 필요합니다. 현재 검증본을 유지합니다.")
    return baseline
