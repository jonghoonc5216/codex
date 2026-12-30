"""Build calculation catalogs from the published environment and traffic tables."""

import hashlib
import re
from pathlib import Path

import pdfplumber

from catalog_tables import compact, coefficient_fields, notes_from, page_lines, parse_rows, reference_lines


PUBLICATIONS = {
    "environment-small": ("소규모환경영향평가및사후환경영향조사", 5),
    "environment-impact": ("환경영향평가대행", 3),
    "environment-strategic": ("전략환경영향평가대행", 6),
}
HEADING = re.compile(r"^([2-9]\d*\s*[-‐–]\s*\d+)\.?\s+(.+?)\s*[·ㆍ.…‥⋯]{3,}\s*(\d+)$")
CHAPTER = re.compile(r"^제\s*(\d+)\s*장\s+(.+?)\s*[·ㆍ.…‥⋯]{3,}\s*\d+$")


def pdf_catalog(path, standard, progress=lambda *_: None):
    path = Path(path)
    title, minimum = PUBLICATIONS[standard]
    with pdfplumber.open(path) as document:
        page_count = len(document.pages)
        cover = compact(document.pages[0].extract_text() or "")
        date = re.search(r"(20\d{2})[.년](0?[1-9]|1[0-2])(?:[.월])", cover)
        if title not in cover or not date or (standard == "environment-impact" and
                any(mark in cover for mark in ("전략환경", "소규모환경"))):
            raise ValueError("선택한 분야의 공표 표지와 전체 원본 PDF를 확인해 주세요.")
        contents, chapters, lines = [], {}, {}
        first = None
        appendix = None
        for page in document.pages[:15]:
            number = page.page_number
            page_lines_ = page_lines(page.extract_text() or "")
            if any(re.fullmatch(r"-\s*1\s*-", line) for line in page_lines_) and "총칙" in "".join(page_lines_[:6]):
                first = number
                break
            for line in page_lines_:
                if part := CHAPTER.fullmatch(line):
                    chapters[int(part[1])] = part[2]
                if match := HEADING.fullmatch(line):
                    contents.append((re.sub(r"\s", "", match[1]).replace("‐", "-").replace("–", "-"), match[2], int(match[3])))
                if match := re.fullmatch(r"\[부록[^\]]*\]\s+.+?[·ㆍ.…‥⋯]{3,}\s*(\d+)", line):
                    appendix = min(appendix or int(match[1]),int(match[1]))
        if first is None or len(contents) < minimum:
            raise ValueError("목차와 본문의 인쇄 쪽수를 대조할 수 없습니다.")
        if len({code for code, _, _ in contents}) != len(contents):
            raise ValueError("목차에 중복된 품셈 코드가 있습니다.")
        last = appendix or page_count - first + 2
        entries = []
        for index, (code, name, start) in enumerate(contents):
            end = contents[index + 1][2] if index + 1 < len(contents) else last
            if not 1 <= start < end <= last:
                raise ValueError(f"{code}의 본문 쪽수를 확인해 주세요.")
            progress(15 + round(80 * index / len(contents)), f"{name} 기준표 확인 중")
            tables = []
            pages, factor_pages, notes = [], [], []
            problems = []
            for number in range(start + first - 1, end + first - 1):
                page = document.pages[number - 1]
                text = page.extract_text() or ""
                lines[number] = page_lines(text)
                if "기준인원" in compact(text) and "기본업무" in compact(text):
                    for table in page.extract_tables():
                        header = compact(" ".join(cell or "" for cell in table[0])) if table else ""
                        if "기준인원" not in header or "환산" not in header or len(table[0]) < 8:
                            continue
                        pages.append(number)
                        try:
                            tables.extend(list(parse_rows(table, code)))
                        except (ValueError, StopIteration, IndexError):
                            problems.append(f"PDF {number}쪽의 특수 단위 또는 표 구조를 원본에서 확인해 주세요.")
                        notes.extend(notes_from(lines[number]))
                elif "환산계수및보정계수" in compact(text) or "구분항목세부내용" in compact(text):
                    if pages:
                        factor_pages.append(number)
                page.close()
                if factor_pages and number == factor_pages[-1] and standard.startswith("environment-"):
                    break
            refs = [{"page": page, "lines": reference_lines(lines[page])} for page in factor_pages]
            factors = coefficient_fields(tables, [line for page in factor_pages for line in lines[page]])
            for factor in factors:
                if not "default" in factor and factor["symbol"] == "①":
                    if any(re.search(r"①\s*식\s*[∙·•]?\s*1(?:\.0+)?\s*$", line)
                           for page in factor_pages for line in lines[page]):
                        factor["default"] = 1
            entry = {
                "code": code, "title": name, "chapter": int(code.split("-")[0]), "toc": start,
                "pages": sorted(set(pages)) or [start + first - 1], "rows": tables, "factors": factors,
                "reference": refs, "factorPages": factor_pages, "notes": notes,
            }
            if problems or not factors or not any(row["values"] for row in tables):
                entry["reviewOnly"] = " ".join(problems) or "기준인원수와 환산계수를 확인할 수 있어야 내역에 포함할 수 있습니다."
            entries.append(entry)
        if not any(not entry.get("reviewOnly") for entry in entries):
            raise ValueError("산정 가능한 기준인원수 표를 확인하지 못했습니다.")
    return {"schema": 2, "published": f"{date[1]}.{int(date[2]):02}", "pageCount": page_count,
            "pdfHash": hashlib.sha256(path.read_bytes()).hexdigest(), "chapters": chapters, "entries": entries}
