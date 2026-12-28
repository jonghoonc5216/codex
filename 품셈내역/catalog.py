import hashlib
import re
from pathlib import Path

import pdfplumber

from catalog_tables import (
    FACTOR_HEADING, FOOTER, basis_tables, coefficient_fields, compact, notes_from,
    page_lines, parse_rows, reference_lines,
)


CHAPTER = re.compile(r"^제\s*(\d+)\s*장\s*(.+)$")
LEADER = re.compile(r"[·ㆍ.…‥⋯]{2,}\s*(\d+)\s*$")
REVIEWED_RULES = {
    "기본설계": "01aff2714d27aa995046e232dcb80f2cc0a602ea82d037baff5ce66f65fae46c",
    "실시설계": "c6f20235f11948b8f2dc4e7cb52bf0c94ec042041512d824aa59a714951eea62",
    "기본 및 실시설계": "01aff2714d27aa995046e232dcb80f2cc0a602ea82d037baff5ce66f65fae46c",
    "BF 예비인증": "33f757374573a3cb04cb1f30f8c8f7f3f0a0304e8449bcbfe23bd95d43d53415",
}
TITLES = {
    "기본설계": "기본설계",
    "실시설계": "실시설계",
    "기본및실시설계": "기본 및 실시설계",
    "bf예비인증": "BF 예비인증",
    "bf(barrierfree)예비인증": "BF 예비인증",
}


def build_catalog(path, progress=lambda *_: None):
    pdf_hash = hashlib.sha256(Path(path).read_bytes()).hexdigest()
    with pdfplumber.open(path) as document:
        if len(document.pages) > 200:
            raise ValueError("원본 PDF는 200쪽까지 분석할 수 있습니다.")
        contents = {}
        candidates = {}
        references = {}
        published = ""
        rounding = 2
        for page in document.pages:
            number = page.page_number
            progress(2 + round(67 * number / len(document.pages)), f"품셈 목차 분석 중 ({number}/{len(document.pages)}쪽)")
            lines = page_lines(page.extract_text() or "")
            if number == 1:
                for line in lines:
                    match = re.fullmatch(r"(20\d{2})\s*[.년]\s*(0?[1-9]|1[0-2])\s*[.월]?", line)
                    if match:
                        published = f"{match[1]}.{int(match[2]):02}"
                        break
            if number <= 12:
                clause = re.search(r"각기본업무별환산계수,보정계수,투입인원수는소수점(둘째|셋째)자리에서반올림",
                                   compact(" ".join(lines)))
                if clause:
                    rounding = 1 if clause[1] == "둘째" else 2
            for line in lines:
                chapter = CHAPTER.match(line)
                if not chapter:
                    continue
                leader = LEADER.search(chapter[2])
                if not leader:
                    continue
                title = TITLES.get(compact(chapter[2][:leader.start()]))
                if title:
                    contents[(int(chapter[1]), title)] = int(leader[1])
            heading = next((CHAPTER.match(re.sub(r"^조경\s*설계\s*", "", line)) for line in lines[:4]
                            if CHAPTER.match(re.sub(r"^조경\s*설계\s*", "", line))), None)
            printed = next((FOOTER.fullmatch(line)[1] for line in reversed(lines[-4:]) if FOOTER.fullmatch(line)), None)
            if heading and (title := TITLES.get(compact(heading[2]))):
                key = (int(heading[1]), title)
                if any(FACTOR_HEADING.match(line) for line in lines):
                    references.setdefault(key, []).append((number, lines))
                text = compact(" ".join(lines))
                if "기준인원수" in text and "기본업무" in text:
                    rows = [row for table in basis_tables(page) for row in parse_rows(table, title)]
                    if rows:
                        candidates.setdefault(key, []).append((number, int(printed) if printed else None, rows, notes_from(lines)))
            page.close()
        page_count = len(document.pages)

    expected = set(TITLES.values())
    if {title for _, title in contents} != expected or len(contents) != len(expected):
        raise ValueError("목차에서 기본설계·실시설계·기본 및 실시설계·BF 예비인증 4개 항목을 모두 확인할 수 없습니다. 텍스트가 포함된 조경설계 표준품셈 전체 PDF인지 확인해 주세요.")
    entries = []
    ordered = sorted(contents.items(), key=lambda entry: entry[1])
    for index, ((chapter, title), toc_page) in enumerate(ordered):
        next_page = ordered[index + 1][1] if index + 1 < len(ordered) else None
        key = (chapter, title)
        pages = [page for page in candidates.get(key, [])
                 if page[1] is None or toc_page <= page[1] and (next_page is None or page[1] < next_page)]
        if not pages:
            raise ValueError(f"{title}의 기준인원수 표를 찾지 못했습니다. 개정판 원본의 장 제목과 표 형식을 확인해 주세요.")
        progress(70 + index * 7, f"{title} 기준인원수 표 확인 중")
        rows = [row for _, _, page_rows, _ in pages for row in page_rows]
        factor_pages = references.get(key, [])
        if not any(row["values"] for row in rows) or not factor_pages:
            raise ValueError(f"{title}의 기준인원수 또는 환산·보정계수 기준을 확인할 수 없습니다.")
        rule = None
        if len(factor_pages) == 1 and rounding == 1:
            lines = factor_pages[0][1]
            start = next(i for i, line in enumerate(lines) if FACTOR_HEADING.match(line))
            signed_text = compact(" ".join(line for line in lines[start:] if not FOOTER.fullmatch(line)))
            if hashlib.sha256(signed_text.encode()).hexdigest() == REVIEWED_RULES.get(title):
                rule = "bf" if title == "BF 예비인증" else "area"
        entries.append({
            "chapter": chapter, "title": title, "toc": toc_page,
            "pages": [page[0] for page in pages], "rows": rows,
            "notes": [note for _, _, _, page_notes in pages for note in page_notes],
            "factorPages": [number for number, _ in factor_pages],
            "reference": [{"page": number, "lines": reference_lines(lines)} for number, lines in factor_pages],
            "factors": coefficient_fields(rows, [line for _, lines in factor_pages for line in lines]),
            "rule": rule, "rounding": rounding,
        })
    return {"published": published, "pageCount": page_count, "entries": entries, "pdfHash": pdf_hash, "schema": 2}
