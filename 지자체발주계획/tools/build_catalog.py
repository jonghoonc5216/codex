"""Build the public directory from public indexes and verified attachment listings."""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "catalog"
PROCESSOR = ROOT / "pc" / "budget_search"
REGIONS = {
    "11": "서울", "26": "부산", "27": "대구", "28": "인천", "29": "광주",
    "30": "대전", "31": "울산", "36": "세종", "41": "경기", "43": "충북",
    "44": "충남", "46": "전남", "47": "경북", "48": "경남", "50": "제주",
    "51": "강원", "52": "전북", "JG": "전남·광주",
}
REGION_ALIASES = {"전라북도": "전북", "전라남도": "전남", "충청북도": "충북", "충청남도": "충남",
                  "경상북도": "경북", "경상남도": "경남"}
LOFIN = "https://www.lofin365.go.kr/portal/LF2210000.do"
API_SOURCE = "https://www.data.go.kr/data/15138708/openapi.do"
ARCHIVE = "https://huggingface.co/datasets/eddmpython/cleangov-local-documents"


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    temp.replace(path)


def public_url(value):
    if not value or any(char.isspace() for char in value.strip()):
        return ""
    value = value.strip()
    try:
        parts = urlsplit(value)
        if parts.scheme in {"http", "https"} and parts.hostname and not parts.username and not parts.password:
            return value
    except ValueError:
        pass
    return ""


def archived_links(rows):
    output = {}
    prefixes = sorted([*REGION_ALIASES, *REGIONS.values()], key=len, reverse=True)
    for row in rows:
        region_name = row["wa_laf_hg_nm"].strip()
        region = next((short for name, short in REGION_ALIASES.items() if region_name.startswith(name)),
                      next((short for short in REGIONS.values() if region_name.startswith(short)), ""))
        name = re.sub(r"\s+", "", row["laf_hg_nm"])
        prefix = next((prefix for prefix in prefixes if name.startswith(prefix)), "")
        municipality = name.removeprefix(prefix)
        link = public_url(row["lnk_url_nm"])
        if region and municipality and link:
            output[(region, municipality)] = {"url": link, "source": "지방재정365", "year": int(row["fyr"])}
    return output


def verified_files(agency, year):
    from app import collectors, publication

    results = {}
    with collectors.listing_session(seconds=22):
        for approval in ("확정", "예산안"):
            scope = dict(fiscal_year=year, budget_type="본예산", revision_no=0, approval_status=approval)
            result = publication.check(agency, scope)
            if not result["verified_scope"]:
                continue
            records = []
            for file in result["candidates"]:
                source = public_url(file.get("source_url")) or public_url(result["source_url"])
                url = "" if file.get("download_method") in {"POST", "SESSION"} else public_url(file["url"])
                if not (url or source):
                    continue
                records.append({
                    "year": year, "type": scope["budget_type"], "approval": approval,
                    "label": file.get("department") or file.get("label") or file["filename"],
                    "filename": file["filename"], "url": url, "source": source,
                })
            if records:
                results[f"{agency['id']}:{year}:{approval}"] = records
    return results


def refresh(registry, year, listings, agency_names):
    sys.path.insert(0, str(PROCESSOR))
    with TemporaryDirectory(prefix="municipal-public-index-") as work:
        os.environ["BUDGET_DATA_DIR"] = work
        from app import db

        db.init()
        roster = {agency["id"] for agency in registry["agencies"]
                  if not agency_names or any(name in agency["name"] for name in agency_names)}
        with db.connect() as conn:
            agencies = [row for row in db.rows(conn, "SELECT * FROM agencies ORDER BY name") if row["id"] in roster]
        if not agencies:
            raise ValueError("No matching agencies")
        with ThreadPoolExecutor(max_workers=8) as workers:
            futures = [workers.submit(verified_files, agency, year) for agency in agencies]
            for index, future in enumerate(as_completed(futures), 1):
                listings.update(future.result())
                if index % 25 == 0 or index == len(agencies):
                    print(f"Checked {index}/{len(agencies)} agencies for {year}", flush=True)
    return datetime.now(timezone.utc).date().isoformat()


def build(registry, current_links, archive, listings, checked):
    published = {}
    for key, files in listings.items():
        agency_id = key.split(":", 1)[0]
        published.setdefault(agency_id, []).extend(files)
    checked_links = {item["agency_id"]: item for item in current_links if public_url(item["url"])}
    old_links = archived_links(archive)
    agencies = []
    for agency in registry["agencies"]:
        agency_id = agency["id"]
        code = agency["region_code"]
        name = agency["name"]
        previous = old_links.get((REGIONS[code], "본청" if agency["type"] == "광역" else name))
        verified = checked_links.get(agency_id)
        current = {"url": public_url(verified["url"]), "source": "기관 예산서 메뉴"} if verified else None
        if current and previous and current["url"].rstrip("&/") == previous["url"].rstrip("&/"):
            previous = None
        files = sorted(published.get(agency_id, []), key=lambda file: (-file["year"], file["approval"], file["label"]))
        agencies.append({
            "id": agency_id, "name": name, "region": code, "kind": agency["type"],
            "homepage": public_url(agency["homepage_url"]), "budget": current or previous,
            "archive": previous if current else None, "files": files,
        })
    return {
        "version": 1, "registryDate": registry["asof"], "listingDate": checked,
        "regions": REGIONS, "agencies": agencies,
        "sources": {"registry": registry["source"], "lofin": LOFIN, "api": API_SOURCE, "archive": ARCHIVE},
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--year", type=int, help="Refresh verified public listings for this fiscal year")
    parser.add_argument("--agency", action="append", default=[], help="Only refresh matching institutions")
    args = parser.parse_args()
    registry = read(PROCESSOR / "app" / "agency_registry.json")
    current_links = read(PROCESSOR / "app" / "budget_links.json")
    archive = read(DATA / "lofin-archive-2025.json")
    output = DATA / "catalog.json"
    existing = read(output) if output.exists() else {}
    listings = {}
    for agency in existing.get("agencies", []):
        for file in agency["files"]:
            key = f"{agency['id']}:{file['year']}:{file['approval']}"
            listings.setdefault(key, []).append(file)
    checked = existing.get("listingDate", "")
    if args.year:
        checked = refresh(registry, args.year, listings, args.agency)
    catalog = build(registry, current_links, archive, listings, checked)
    write(output, catalog)
    agencies = catalog["agencies"]
    print(f"{len(agencies)} institutions, {sum(bool(a['budget']) for a in agencies)} budget links, {sum(len(a['files']) for a in agencies)} file references")


if __name__ == "__main__":
    main()
