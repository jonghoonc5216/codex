"""Build the published catalog from the original standards before deployment."""
import argparse
import json
from pathlib import Path

from catalog import build_catalog
from national_catalog import national_catalog


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("standard", choices=["landscape", "national"])
    parser.add_argument("pdf", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    catalog = (build_catalog if args.standard == "landscape" else national_catalog)(args.pdf)
    args.output.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
