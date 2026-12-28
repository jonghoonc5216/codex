import hashlib
import re
from dataclasses import asdict
from pathlib import Path

import pdfplumber

from converter import extract_pdf, parse_work_items, table_has_expected_shape


CHAPTER = re.compile(r"^제\s*(\d+)\s*장\s*(.+)$")
FOOTER = re.compile(r"^-\s*(\d+)\s*-$")
LEADER = re.compile(r"[·ㆍ.…‥⋯]{2,}\s*(\d+)\s*$")
TITLES = {
    "기본설계": "기본설계",
    "실시설계": "실시설계",
    "기본및실시설계": "기본 및 실시설계",
    "bf예비인증": "BF 예비인증",
    "bf(barrierfree)예비인증": "BF 예비인증",
}


def compact(text):
    return re.sub(r"\s+", "", text).casefold()


def build_catalog(path, progress=lambda *_: None):
    with pdfplumber.open(path) as document:
        if len(document.pages) > 200:
            raise ValueError("원본 PDF는 200쪽까지 분석할 수 있습니다.")
        contents = {}
        candidates = {}
        published = ""
        for page in document.pages:
            number = page.page_number
            progress(2 + round(67 * number / len(document.pages)), f"품셈 목차 분석 중 ({number}/{len(document.pages)}쪽)")
            lines = [line.strip() for line in (page.extract_text() or "").splitlines() if line.strip()]
            if number == 1:
                for line in lines:
                    match = re.fullmatch(r"(20\d{2})\s*[.년]\s*(0?[1-9]|1[0-2])\s*[.월]?", line)
                    if match:
                        published = f"{match[1]}.{int(match[2]):02}"
                        break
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
            if not lines or "기준인원수" not in compact(" ".join(lines)) or "기본업무" not in compact(" ".join(lines)):
                page.close()
                continue
            heading = next((CHAPTER.match(re.sub(r"^조경\s*설계\s*", "", line)) for line in lines[:4]
                            if CHAPTER.match(re.sub(r"^조경\s*설계\s*", "", line))), None)
            printed = next((FOOTER.fullmatch(line)[1] for line in reversed(lines[-4:]) if FOOTER.fullmatch(line)), None)
            if heading and (title := TITLES.get(compact(heading[2]))):
                if any(table_has_expected_shape(table) and parse_work_items(table) for table in page.extract_tables()):
                    candidates.setdefault((int(heading[1]), title), []).append((number, int(printed) if printed else None))
            page.close()
        page_count = len(document.pages)

    expected = set(TITLES.values())
    if {title for _, title in contents} != expected or len(contents) != len(expected):
        raise ValueError("목차에서 기본설계·실시설계·기본 및 실시설계·BF 예비인증 4개 항목을 모두 확인할 수 없습니다. 텍스트가 포함된 조경설계 표준품셈 전체 PDF인지 확인해 주세요.")
    entries = []
    ordered = sorted(contents.items(), key=lambda entry: entry[1])
    for index, ((chapter, title), toc_page) in enumerate(ordered):
        next_page = ordered[index + 1][1] if index + 1 < len(ordered) else None
        pages = [(number, printed) for number, printed in candidates.get((chapter, title), [])
                 if printed is None or toc_page <= printed and (next_page is None or printed < next_page)]
        if not pages:
            raise ValueError(f"{title}의 기준인원수 표를 찾지 못했습니다. 개정판 원본의 장 제목과 표 형식을 확인해 주세요.")
        physical = [number for number, _ in pages]
        progress(70 + index * 7, f"{title} 기준인원수 표 확인 중")
        result = extract_pdf(path, physical)
        rows = [
            {"label": item.label, "unit": item.unit if not getattr(item, "sub_items", None) else "",
             "values": item.values if not item.display_only and not getattr(item, "sub_items", None) else [],
             "group": bool(getattr(item, "sub_items", None)), "factor": item.factor_symbol}
            for parent in result.items for item in [parent, *parent.sub_items]
        ]
        source = {"items": [asdict(item) for item in result.items], "warnings": result.warnings,
                  "headers": result.header_lines, "notes": result.note_lines}
        entries.append({"chapter": chapter, "title": title, "toc": toc_page, "pages": physical, "rows": rows, "source": source})
    return {"published": published, "pageCount": page_count, "entries": entries,
            "pdfHash": hashlib.sha256(Path(path).read_bytes()).hexdigest()}
