"""Build the published catalog from the original standards before deployment."""
import argparse
import hashlib
import json
import re
from pathlib import Path

import pdfplumber

from catalog import build_catalog, compact
from converter import normalize_text


CONTENTS = re.compile(r"^((?:\d+-\d+)|제2장)\s+(.+?)\s*[·ㆍ.…‥⋯]{3,}\s*(\d+)$")
SUBTITLE = re.compile(r"^\((\d+)\)\s+(.+)$")
NUMBER = re.compile(r"(?:\d[\d,]*(?:\.\d+)?)")
CONVERSION = "①②③④⑤⑥⑦⑧"
CORRECTION = "㉮㉯㉰㉱"
MARKS = {"●", "○", "◯"}
OFFSET = 5


def page_lines(text):
    return [line.strip() for line in text.splitlines() if line.strip()]


def basis_tables(page):
    for table in page.extract_tables():
        if table and "기준인원수" in compact(" ".join(cell or "" for cell in table[0])) and len(table[0]) >= 8:
            yield table


def parse_rows(table, code):
    unit_column = next(i for i, value in enumerate(table[0]) if compact(value or "") == "단위")
    factor_column = unit_column + 6
    correction_columns = [
        next(symbol for row in table[1:3] if column < len(row) and (symbol := row[column] or "") and symbol in CORRECTION)
        for column in range(factor_column + 1, len(table[0]))
    ]
    # The first page of 9-1 has a second, partially merged task label column.
    parent_label = ""
    for cells in table[1:]:
        unit = cells[unit_column] or ""
        factor = cells[factor_column] or ""
        label = normalize_text(cells[0])
        detail = normalize_text(cells[1]) if unit_column == 2 else ""
        if label:
            parent_label = label
        if detail:
            label = f"{parent_label} {detail}"
        if not label:
            continue
        values = cells[unit_column + 1:factor_column]
        if not any(re.search(r"\d", value or "") for value in values):
            yield {"label": label, "unit": "", "values": []}
            continue
        if not unit and not factor and all(not value or value == "0.0" for value in values):
            yield {"label": label, "unit": "", "values": [],
                   "referenceValues": [float(value) if value else None for value in values]}
            continue
        if not unit or not factor or not all(char in CONVERSION for char in re.sub(r"[\s,]", "", factor)):
            raise ValueError(f"{code} {label}: 기준 단위 또는 환산계수 셀 확인 필요")
        adjustments = []
        for symbol, mark in zip(correction_columns, cells[factor_column + 1:], strict=True):
            if mark and mark.strip() not in MARKS:
                raise ValueError(f"{code} {label}: 보정계수 기호 {mark!r} 확인 필요")
            if mark:
                adjustments.append(symbol)

        # 12-3 prints separate population- and area-based values in the same cells.
        units = unit.splitlines()
        separate = len(units) > 1
        if separate and code != "12-3":
            raise ValueError(f"{code} {label}: 복수 단위 확인 필요")
        amounts = [value.splitlines() if separate and value else [value] * len(units) for value in values]
        factors = factor.splitlines() if separate else [factor]
        for index, (basis_unit, symbols) in enumerate(zip(units, factors, strict=True)):
            numbers = []
            alternative = None
            for column, variants in enumerate(amounts):
                raw = normalize_text(variants[index])
                if raw.startswith("(") and raw.endswith(")"):
                    alternative = (column, float(raw[1:-1]))
                    numbers.append(None)
                elif raw and NUMBER.fullmatch(raw):
                    numbers.append(float(raw.replace(",", "")))
                elif not raw or raw in {"-", "–"}:
                    numbers.append(None)
                else:
                    raise ValueError(f"{code} {label}: 기준인원수 값 {raw!r} 확인 필요")
            row = {"label": label, "unit": basis_unit, "values": numbers,
                   "factor": ", ".join(char for char in symbols if char in CONVERSION)}
            if adjustments:
                row["adjustments"] = adjustments
            if alternative:
                source_grade = 2 if code == "6-1" else 1
                grade, amount = alternative
                if code not in {"6-1", "12-4"} or grade != 0 or numbers[source_grade] != amount:
                    raise ValueError(f"{code} {label}: 대체 기술등급 확인 필요")
                row["alternative"] = source_grade
            yield row


def notes_from(lines):
    start = next((i for i, line in enumerate(lines) if re.match(r"^주\s*1\)", line)), len(lines))
    notes = []
    for line in lines[start:]:
        if re.fullmatch(r"-\s*\d+\s*-", line) or re.match(r"^[마바사]\.\s*(?:환산계수|보정계수)", line):
            break
        if notes and not re.match(r"^(?:주\s*)?\d+\)", line):
            notes[-1] += " " + line
        else:
            notes.append(line)
    return notes


def split_variants(code, variants):
    if code == "12-3":
        basic = variants[0]
        traffic = {"title": "교통성 검토", "pages": variants[-1]["pages"], "rows": [], "notes": [],
                   "reviewOnly": "원본에서 교통 표준품셈을 적용하도록 안내하는 항목입니다."}
        return [
            dict(basic, title=f"도시계획 기초조사 ({label} 기준)",
                 rows=[row for row in basic["rows"] if not row["values"] or row["factor"] == symbol])
            for label, symbol in [("인구", "①"), ("면적", "②")]
        ] + [variants[1], traffic, *variants[2:]]
    if code == "12-4":
        basis, = variants
        return [
            dict(basis, title=title, rows=[
                row for row in basis["rows"] if row["label"].startswith("5.") == living_lab
            ])
            for title, living_lab in [("도시계획 퍼실리테이션", False), ("스마트도시 시민 리빙랩", True)]
        ]
    return variants


def coefficient_fields(rows, lines):
    symbols = {symbol for row in rows if row["values"]
               for symbol in row["factor"] if symbol in CONVERSION}
    corrections = {symbol for row in rows for symbol in row.get("adjustments", [])}
    fields = []
    for symbol in sorted(symbols):
        field = {"symbol": symbol, "label": "환산계수"}
        matches = [line for line in lines if line.startswith(symbol)]
        # Only an explicit fixed factor with no competing definition can default to 1.
        if matches and all(re.fullmatch(rf"{symbol}\s*식\s*[∙•]\s*1\.0+(?:\s+반올림)?", line) for line in matches):
            if all(row["unit"] == "식" for row in rows if symbol in row.get("factor", "")):
                field["default"] = 1
        fields.append(field)
    fields.extend({"symbol": symbol, "label": "보정계수"} for symbol in sorted(corrections))
    return fields


def national_catalog(path):
    with pdfplumber.open(path) as pdf:
        page_count = len(pdf.pages)
        cover = compact(pdf.pages[0].extract_text() or "")
        if page_count != 346 or "국토계획표준품셈" not in cover or "2026.01." not in cover:
            raise ValueError("2026.01 공표 국토계획 표준품셈 346쪽 원본이 필요합니다.")
        lines_by_page = {}
        for page in pdf.pages:
            lines_by_page[page.page_number] = page_lines(page.extract_text() or "")
            page.close()

        contents = []
        chapters = {}
        for number in (2, 3, 4):
            for line in lines_by_page[number]:
                if chapter := re.fullmatch(r"제(\d+)장\s+(.+?)\s*[·ㆍ.…‥⋯]{3,}\s*\d+", line):
                    chapters[int(chapter[1])] = chapter[2].strip()
                match = CONTENTS.fullmatch(line)
                if match and not match[1].startswith("1-"):
                    contents.append((match[1], match[2].strip(), int(match[3])))
        if len(contents) != 52:
            raise ValueError("국토계획 목차의 52개 업무 항목을 확인할 수 없습니다.")

        entries = []
        for index, (code, title, toc) in enumerate(contents):
            end = contents[index + 1][2] if index + 1 < len(contents) else 339
            variants, reference_pages = [], []
            variant_title = title
            for number in range(toc + OFFSET, end + OFFSET):
                lines = lines_by_page[number]
                header = " ".join(lines[:8])
                if any(re.match(r"^[마바사]\s*\.\s*(?:환산계수|보정계수)", line) for line in lines) or "구분항목세부내용" in compact(header):
                    reference_pages.append(number)
                if code in {"11-1", "11-3"}:
                    for i, line in enumerate(lines[:5]):
                        if re.match(r"^\d+\)\s+", line) and any("정의" in following for following in lines[i+1:i+3]):
                            variant_title = line.split(")", 1)[1].strip()
                full_text = compact(" ".join(lines))
                if "기준인원수" not in full_text or "기본업무" not in full_text:
                    continue
                page = pdf.pages[number - 1]
                tables = list(basis_tables(page))
                page.close()
                if not tables:
                    continue
                footer = next((line for line in reversed(lines[-4:]) if re.fullmatch(r"-\s*\d+\s*-", line)), "")
                if not footer or int(footer.strip("- ")) + OFFSET != number:
                    raise ValueError(f"{code}: PDF {number}쪽 인쇄 페이지 확인 필요")
                for line in lines[1:]:
                    if "기준인원수" in line or "기본업무" in line:
                        break
                    if match := SUBTITLE.fullmatch(line):
                        variant_title = match[2]
                    if code == "6-3" and re.match(r"^[①②③]\s+", line):
                        variant_title = line[1:].strip()
                if not variants or variants[-1]["title"] != variant_title:
                    variants.append({"title": variant_title, "pages": [], "rows": [], "notes": []})
                variant = variants[-1]
                variant["pages"].append(number)
                for table in tables:
                    variant["rows"].extend(parse_rows(table, code))
                variant["notes"].extend(notes_from(lines))
            if not variants:
                raise ValueError(f"{code} {title}: 기준인원수 표를 찾을 수 없습니다.")
            variants = split_variants(code, variants)
            for i, variant in enumerate(variants):
                rows = variant["rows"]
                if not variant.get("reviewOnly") and not any(row["values"] for row in rows):
                    raise ValueError(f"{code} {variant['title']}: 기준인원수 수치 확인 필요")
                next_page = variants[i + 1]["pages"][0] if i + 1 < len(variants) else end + OFFSET
                nearby = [page for page in reference_pages if variant["pages"][-1] <= page < next_page]
                factor_pages = [] if variant.get("reviewOnly") else nearby or reference_pages
                if not variant.get("reviewOnly") and not factor_pages:
                    raise ValueError(f"{code} {variant['title']}: 환산계수 원본 쪽 확인 필요")
                coefficient_lines = [line for page in factor_pages for line in lines_by_page[page]]
                entry = dict(variant, code=code, section=title, toc=toc, factorPages=factor_pages,
                             chapter=int(re.search(r"\d+", code)[0]), factors=coefficient_fields(rows, coefficient_lines))
                if code == "6-1" and "코디네이터" in variant["title"]:
                    entry["reviewOnly"] = "개인 계약 기술료와 제경비 적용 기준이 달라 원본 기준과 주석을 확인해 별도 산정합니다."
                entries.append(entry)
        return {"published": "2026.01", "pageCount": page_count, "chapters": chapters,
                "pdfHash": hashlib.sha256(path.read_bytes()).hexdigest(), "entries": entries}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("standard", choices=["landscape", "national"])
    parser.add_argument("pdf", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    catalog = (build_catalog if args.standard == "landscape" else national_catalog)(args.pdf)
    args.output.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
