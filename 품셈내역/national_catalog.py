import hashlib
import re
from pathlib import Path

import pdfplumber

from catalog_tables import (
    FACTOR_HEADING, FOOTER, basis_tables, coefficient_fields, compact,
    notes_from, page_lines, parse_rows, reference_lines,
)


CONTENTS = re.compile(r"^((?:\d+-\d+)|제2장)\s+(.+?)\s*[·ㆍ.…‥⋯]{3,}\s*(\d+)$")
SUBTITLE = re.compile(r"^\((\d+)\)\s+(.+)$")


def split_variants(code, variants):
    if code == "12-3":
        if [v["title"] for v in variants] != ["도시계획 기초조사", "환경성 검토", "경관성 검토"]:
            raise ValueError("12-3 기초조사의 세부 표 구성을 확인해 주세요.")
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
        if not any(row["label"].startswith("5. 스마트도시 시민 리빙랩") for row in basis["rows"]):
            raise ValueError("12-4 퍼실리테이션과 리빙랩의 표 구성을 확인해 주세요.")
        return [
            dict(basis, title=title, rows=[
                row for row in basis["rows"] if row["label"].startswith("5.") == living_lab
            ])
            for title, living_lab in [("도시계획 퍼실리테이션", False), ("스마트도시 시민 리빙랩", True)]
        ]
    return variants


def national_catalog(path, progress=lambda *_: None):
    path = Path(path)
    with pdfplumber.open(path) as pdf:
        page_count = len(pdf.pages)
        cover = compact(pdf.pages[0].extract_text() or "")
        edition = re.search(r"(20\d{2})[.년](0?[1-9]|1[0-2])(?:[.월])", cover)
        if not 100 <= page_count <= 600 or "국토계획표준품셈" not in cover or not edition:
            raise ValueError("공표일과 목차가 들어 있는 국토계획 표준품셈 전체 PDF를 선택해 주세요.")
        lines_by_page = {}
        for page in pdf.pages:
            number = page.page_number
            if number == 1 or number % 12 == 0:
                progress(round(number / page_count * 55), f"국토계획 목차 확인 중 ({number}/{page_count}쪽)")
            lines_by_page[number] = page_lines(page.extract_text() or "")
            page.close()

        first = next((number for number in range(2, min(page_count, 20))
                      if any(compact(line) == "1-1목적" for line in lines_by_page[number])
                      and any(FOOTER.fullmatch(line) and FOOTER.fullmatch(line)[1] == "1"
                              for line in lines_by_page[number][-4:])), None)
        if not first:
            raise ValueError("국토계획 총칙의 인쇄 1쪽을 확인할 수 없습니다.")
        offset = first - 1
        contents = []
        chapters = {}
        appendix = page_count - offset + 1
        for number in range(2, first):
            for line in lines_by_page[number]:
                if chapter := re.fullmatch(r"제(\d+)장\s+(.+?)\s*[·ㆍ.…‥⋯]{3,}\s*\d+", line):
                    chapters[int(chapter[1])] = chapter[2].strip()
                match = CONTENTS.fullmatch(line)
                if match and not match[1].startswith("1-"):
                    contents.append((match[1], match[2].strip(), int(match[3])))
                if tail := re.fullmatch(r"\[부록\].+?[·ㆍ.…‥⋯]{3,}\s*(\d+)", line):
                    appendix = int(tail[1])
        codes = {code for code, _, _ in contents}
        locations = [toc for _, _, toc in contents]
        if len(codes) < 52 or len(codes) != len(contents) or locations != sorted(set(locations)) or locations[-1] >= appendix:
            raise ValueError("국토계획 원본의 업무 목차와 인쇄 쪽을 대조할 수 없습니다.")

        entries = []
        for index, (code, title, toc) in enumerate(contents):
            progress(56 + round(index / len(contents) * 38), f"국토계획 기준표 확인 중 ({index + 1}/{len(contents)})")
            end = contents[index + 1][2] if index + 1 < len(contents) else appendix
            variants, reference_pages = [], []
            variant_title = title
            for number in range(toc + offset, end + offset):
                lines = lines_by_page[number]
                header = " ".join(lines[:8])
                if any(FACTOR_HEADING.match(line) for line in lines) or "구분항목세부내용" in compact(header):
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
                if not footer or int(footer.strip("- ")) + offset != number:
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
                next_page = variants[i + 1]["pages"][0] if i + 1 < len(variants) else end + offset
                nearby = [page for page in reference_pages if variant["pages"][-1] <= page < next_page]
                factor_pages = [] if variant.get("reviewOnly") else nearby or reference_pages
                if not variant.get("reviewOnly") and not factor_pages:
                    raise ValueError(f"{code} {variant['title']}: 환산계수 원본 쪽 확인 필요")
                coefficient_lines = [line for page in factor_pages for line in lines_by_page[page]]
                reference = [{"page": page, "lines": reference_lines(lines_by_page[page])} for page in factor_pages]
                entry = dict(variant, code=code, section=title, toc=toc, factorPages=factor_pages, reference=reference,
                             chapter=int(re.search(r"\d+", code)[0]), factors=coefficient_fields(rows, coefficient_lines))
                if code == "6-1" and "코디네이터" in variant["title"]:
                    entry["reviewOnly"] = "개인 계약 기술료와 제경비 적용 기준이 달라 원본 기준과 주석을 확인해 별도 산정합니다."
                entries.append(entry)
        return {"published": f"{edition[1]}.{int(edition[2]):02}", "pageCount": page_count, "chapters": chapters,
                "pdfHash": hashlib.sha256(path.read_bytes()).hexdigest(), "entries": entries, "schema": 2}
