"""Publish the construction and environment wages from the association's ETIS notice."""

import argparse
import json
import re
from datetime import datetime, timezone
from html import unescape
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

ETIS = "https://www.etis.or.kr"
BOARD = "boardId=TOTALBBS&categorygroup2=TB050&leftParam=1&topParam=3"
BOARD_LIST = f"{ETIS}/bbsList.do?{BOARD}"
PUBLISHED = "https://jonghoonc5216.github.io/codex/%ED%92%88%EC%85%88%EB%82%B4%EC%97%AD/labor-rates.json"
GRADES = ("기술사", "특급기술자", "고급기술자", "중급기술자", "초급기술자",
          "고급숙련기술자", "중급숙련기술자", "초급숙련기술자")


def fetch(url, referer=BOARD_LIST, limit=3_000_000):
    request = Request(url, headers={"User-Agent": "SamAn engineering wage update", "Referer": referer})
    with urlopen(request, timeout=20) as response:
        contents = response.read(limit + 1)
    if len(contents) > limit:
        raise ValueError("공식 자료의 크기를 확인해 주세요.")
    return contents


def latest_notice(html):
    notices = []
    for number, title in re.findall(r"goDetail\('([0-9]+)'\);?[^>]*>([^<]+)", html):
        title = re.sub(r"\s+", "", unescape(title))
        if match := re.fullmatch(r"(20\d{2})년도?엔지니어링업체임금실태조사(?:결과)?공표(?:\(정정\))?", title):
            notices.append((int(match[1]), number))
    if not notices:
        raise ValueError("임금실태조사 공표를 찾지 못했습니다.")
    return max(notices)


def annual_workbook_url(html, board):
    for row in re.findall(r"<tr\b[^>]*>(?:(?!<tr\b).)*?</tr>", html, re.I | re.S):
        if "노임단가" not in row or "연도별" not in row:
            continue
        attachment = re.search(r"value=['\"](TOTALBBS,\d+_\d+\.xls)['\"]", row, re.I)
        download = re.search(r'goDownLoadView\("\d+","' + board + r'","(\d+)"\)', row)
        if attachment and download:
            query = urlencode({"boardNo": board, "fileSeq": download[1], "downloadFile": attachment[1]})
            return f"{ETIS}/bbsFileDownload.do?{query}"
    raise ValueError("공식 연도별 노임단가 XLS 첨부파일을 찾지 못했습니다.")


def survey_year(value):
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = str(value).strip()
    return int(text) if re.fullmatch(r"20\d{2}", text) else None


def construction_rates(workbook, notice_year, source):
    import xlrd

    try:
        book = xlrd.open_workbook(file_contents=workbook)
    except (xlrd.biffh.XLRDError, xlrd.compdoc.CompDocError) as error:
        raise ValueError("공식 XLS를 열 수 없습니다.") from error
    sheet = next((sheet for sheet in book.sheets() if re.sub(r"\s+", "", sheet.name) == "7개기술부문"), None)
    if (sheet is None or sheet.nrows < 11 or not sheet.ncols
            or re.sub(r"\s+", "", str(sheet.cell_value(0, 0))) != "단위:원"
            or tuple(str(sheet.cell_value(row, 0)).strip() for row in range(3, 11)) != GRADES):
        raise ValueError("공식 XLS의 기술등급 배열을 확인해 주세요.")
    results = {}
    year = None
    for column in range(1, sheet.ncols):
        header = survey_year(sheet.cell_value(1, column))
        if header:
            year = header
        sector = {"건설": "rates", "환경": "environment"}.get(str(sheet.cell_value(2, column)).strip())
        if year is None or year < 2022 or not sector:
            continue
        values = [sheet.cell_value(row, column) for row in range(3, 11)]
        if any(type(value) not in (int, float) or not 1 <= value <= 10_000_000 or value != int(value) for value in values):
            raise ValueError("건설·환경부문 기술등급별 일 노임단가가 올바르지 않습니다.")
        # The annual table is labeled by survey year. The published rates apply from the following January.
        effective_year = str(year + 1)
        record = results.setdefault(effective_year, {
            "effective": f"{effective_year}-01-01",
            "source": source,
        })
        if sector in record:
            raise ValueError("한 해의 기술부문 열이 중복되었습니다.")
        record[sector] = [int(value) for value in values]
    if not results or int(max(results)) != notice_year + 1 or any(
        not {"rates", "environment"} <= record.keys() for record in results.values()
    ):
        raise ValueError("공표문 조사연도와 XLS의 최신 연도가 일치하지 않습니다.")
    return results


def previous_catalog():
    try:
        result = json.loads(fetch(PUBLISHED, limit=50_000))
        return result if isinstance(result, dict) and isinstance(result.get("years"), dict) else {}
    except (OSError, ValueError) as error:
        print(f"공개 단가 이력 확인 불가: {error}")
        return {}


def update(seed, previous):
    years = {year: {**seed["years"].get(year, {}), **previous.get("years", {}).get(year, {})}
             for year in seed["years"].keys() | previous.get("years", {}).keys()}
    checked_at = max(seed["checkedAt"], previous.get("checkedAt", ""))
    check = "unavailable"
    try:
        year, board = latest_notice(fetch(BOARD_LIST).decode("utf-8"))
        source = f"{ETIS}/bbsView.do?{BOARD}&boardNo={board}"
        check = "pending"
        attachment = annual_workbook_url(fetch(source).decode("utf-8"), board)
        verified = construction_rates(fetch(attachment, referer=source), year, source)
        if max(verified) < max(years):
            raise ValueError("공개된 적용연도보다 이전 공표가 조회되었습니다.")
        for effective, record in verified.items():
            earlier = years.get(effective, {})
            if any(earlier.get(sector) != record[sector] for sector in ("rates", "environment")) or not earlier.get("source") or effective == max(verified):
                years[effective] = record
        checked_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        check = "verified"
        print(f"ETIS 건설·환경부문 최신 공표: {year + 1}년 적용")
    except (OSError, ValueError, ImportError) as error:
        print(f"기존 검증 자료 유지: {error}")
    return {"checkedAt": checked_at, "check": check, "years": years}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("seed", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    seed = json.loads(args.seed.read_text(encoding="utf-8"))
    catalog = update(seed, previous_catalog())
    args.output.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
