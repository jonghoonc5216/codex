"""Render the published standards' coefficient tables as small, lazy-loaded images."""
import argparse
import json
from io import BytesIO
from pathlib import Path
from subprocess import run

import pdfplumber
from PIL import Image

from catalog_tables import FACTOR_HEADING, FOOTER


SOURCES = {
    "landscape": "standard.pdf",
    "national": "national-standard.pdf",
    "traffic": "traffic-standard.pdf",
    "traffic-evaluation": "traffic-evaluation-standard.pdf",
    "environment-impact": "environment-impact-standard.pdf",
    "disaster": "disaster-standard.pdf",
}


def build_reference_assets(folder, kinds):
    output = folder / "factor-pages"
    output.mkdir(exist_ok=True)
    manifest_path = folder / "factor-references.json"
    manifest = json.loads(manifest_path.read_text("utf-8")) if manifest_path.exists() else {}
    for kind in kinds:
        catalog = json.loads((folder / f"{kind}-catalog.json").read_text("utf-8"))
        if kind == "disaster":
            groups = json.loads((folder / "disaster-pages.json").read_text("utf-8")).values()
        else:
            groups = [entry["factorPages"] for entry in catalog["entries"]]
        pages = sorted({number for group in groups for number in group})
        pdf_path = folder / SOURCES[kind]
        with pdfplumber.open(pdf_path, pages=pages) as pdf:
            for page in pdf.pages:
                number = page.page_number
                lines = page.extract_text_lines(return_chars=False)
                heading = next((line for line in lines if FACTOR_HEADING.match(line["text"])), None)
                top = max(0, heading["top"] - 10) if heading else 0
                body = [line for line in lines if line["bottom"] > top and not FOOTER.fullmatch(line["text"])]
                bottom = min(page.height, max(line["bottom"] for line in body) + 14)
                left = max(0, min(line["x0"] for line in body) - 12)
                right = min(page.width, max(line["x1"] for line in body) + 12)
                png = run(
                    ["pdftoppm", "-f", str(number), "-l", str(number), "-singlefile", "-gray",
                     "-scale-to", "1450", "-png", str(pdf_path)],
                    check=True, capture_output=True,
                ).stdout
                with Image.open(BytesIO(png)) as image:
                    y_scale = image.height / page.height
                    x_scale = image.width / page.width
                    image.crop((int(left * x_scale), int(top * y_scale), int(right * x_scale), int(bottom * y_scale))).save(
                        output / f"{kind}-{number}.webp", "WEBP", quality=84, method=6,
                    )
                page.close()
        manifest[kind] = {"pdfHash": catalog["pdfHash"], "pages": pages}
    manifest_path.write_text(json.dumps(manifest, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("standards", nargs="*", metavar="STANDARD")
    requested = parser.parse_args().standards
    if set(requested) - SOURCES.keys():
        parser.error(f"표준품셈 종류: {', '.join(SOURCES)}")
    build_reference_assets(Path(__file__).resolve().parent, requested or SOURCES)
