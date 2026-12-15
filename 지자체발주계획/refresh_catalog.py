"""Build a public index of official budget attachments without downloading PDFs."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sys
import tempfile
from urllib.parse import urlsplit
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parent
TIMEZONE = timezone(timedelta(hours=9), "KST")
PUBLIC_CATALOG = (
    "https://jonghoonc5216.github.io/codex/"
    "%EC%A7%80%EC%9E%90%EC%B2%B4%EB%B0%9C%EC%A3%BC%EA%B3%84%ED%9A%8D/catalog.json"
)


def empty_catalog():
    return {"version": 1, "entries": {}}


def restore(previous):
    try:
        with urlopen(PUBLIC_CATALOG, timeout=15) as response:
            deployed = json.loads(response.read(12 * 1024 * 1024))
    except (OSError, ValueError) as exc:
        print(f"Published catalog unavailable: {exc}")
        return previous
    if not isinstance(deployed, dict) or deployed.get("version") != 1 or not isinstance(deployed.get("entries"), dict):
        return previous
    for key, entry in deployed["entries"].items():
        current = previous["entries"].get(key)
        if not current or entry["checkedAt"] > current["checkedAt"]:
            previous["entries"][key] = entry
    return previous


def public_url(url):
    if not url:
        return ""
    parsed = urlsplit(url)
    allowed = (
        parsed.scheme in {"https", "http"}
        and parsed.hostname
        and parsed.username is None
        and parsed.password is None
    )
    return url if allowed else ""


def discover(agency, year, checks):
    from app import collectors, publication

    # The official HTML is reused across the approved/draft checks for an agency.
    with collectors.listing_session(seconds=24):
        for budget_type, revision, approval in checks:
            scope = {
                "fiscal_year": year,
                "budget_type": budget_type,
                "revision_no": revision,
                "approval_status": approval,
            }
            result = publication.check(agency, scope)
            checked_at = datetime.now(TIMEZONE).isoformat(timespec="seconds")
            if result["status"] == "확인오류":
                yield None
                continue
            source = public_url(result["source_url"])
            files = []
            for candidate in result["candidates"]:
                listing = public_url(candidate.get("source_url")) or source
                page_only = candidate.get("download_method") in {"POST", "SESSION"}
                direct = "" if page_only else public_url(candidate["url"])
                if direct or listing:
                    files.append({
                        "label": candidate.get("department") or candidate.get("label") or candidate["filename"],
                        "name": candidate["filename"],
                        "url": direct,
                        "source": listing,
                    })
            yield {
                "agency": agency["id"], "year": year, "type": budget_type,
                "revision": revision, "approval": approval, "checkedAt": checked_at,
                "verified": result["verified_scope"], "source": source, "files": files,
            }


def collect(catalog, years, names):
    from app import db

    db.init()
    registry = json.loads((ROOT / "budget_search/app/agency_registry.json").read_text(encoding="utf-8"))
    agency_ids = {agency["id"] for agency in registry["agencies"]}
    with db.connect() as conn:
        agencies = db.rows(conn, "SELECT * FROM agencies ORDER BY name")
    agencies = [
        agency for agency in agencies
        if agency["id"] in agency_ids and (not names or any(name in agency["name"] for name in names))
    ]
    if not agencies:
        raise ValueError("No matching agencies")

    annual = [("본예산", 0, "확정"), ("본예산", 0, "예산안")]
    task_count = len(agencies) * len(years)
    errors = found = 0

    def check_agency(job):
        agency, year = job
        return list(discover(agency, year, annual))

    with ThreadPoolExecutor(max_workers=8) as workers:
        jobs = ((agency, year) for year in years for agency in agencies)
        for index, results in enumerate(workers.map(check_agency, jobs), 1):
            for result in results:
                if result is None:
                    errors += 1
                    continue
                key = ":".join(str(result[field]) for field in ("agency", "year", "type", "revision", "approval"))
                current = catalog["entries"].get(key)
                if result["files"] or not current or not current["files"]:
                    catalog["entries"][key] = result
                found += len(result["files"])
            if index % 25 == 0 or index == task_count:
                print(f"Checked {index}/{task_count} agency-years, {found} file links, {errors} unavailable scopes", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--restore", action="store_true")
    parser.add_argument("--refresh", action="store_true")
    parser.add_argument("--year", type=int, action="append")
    parser.add_argument("--agency", action="append")
    args = parser.parse_args()
    catalog = json.loads(args.output.read_text(encoding="utf-8")) if args.output.is_file() else empty_catalog()
    if args.restore:
        restore(catalog)
    if args.refresh:
        sys.path.insert(0, str(ROOT / "budget_search"))
        now = datetime.now(TIMEZONE)
        latest = now.year + (now.month >= 11)
        with tempfile.TemporaryDirectory(prefix="budget-catalog-") as work:
            os.environ["BUDGET_DATA_DIR"] = work
            collect(catalog, args.year or [latest, latest - 1], args.agency)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temp_path = args.output.with_suffix(".tmp")
    temp_path.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    temp_path.replace(args.output)


if __name__ == "__main__":
    main()
