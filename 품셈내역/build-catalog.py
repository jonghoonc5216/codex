"""Build the published catalog from the original standards before deployment."""
import argparse
import json
from pathlib import Path

from catalog import build_catalog
from field_catalog import pdf_catalog
from national_catalog import national_catalog
from traffic_catalog import evaluation_catalog, traffic_catalog


BUILDERS = {
    "landscape": build_catalog,
    "national": national_catalog,
    "environment-impact": lambda path: pdf_catalog(path, "environment-impact"),
    "traffic": traffic_catalog,
    "traffic-evaluation": evaluation_catalog,
}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("standard", choices=BUILDERS)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    catalog = BUILDERS[args.standard](args.pdf)
    args.output.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
