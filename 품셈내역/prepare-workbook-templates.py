"""Prepare the built-in workbook assets from the approved v1.3.0 templates."""
import argparse
import json
from copy import copy
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

from openpyxl import load_workbook
from openpyxl.packaging.core import DocumentProperties

from browser_engine import TEMPLATE_HASHES, unpack_templates

FONT_NAME = json.loads(Path(__file__).with_name("company-format.json").read_text(encoding="utf-8"))["font"]


def prepare_templates(source, destination):
    with TemporaryDirectory() as directory:
        folder = Path(directory)
        unpack_templates(source, folder)
        templates = {}
        for name in TEMPLATE_HASHES:
            workbook = load_workbook(folder / name, keep_links=False)
            workbook.properties = DocumentProperties(creator=None, lastModifiedBy=None)
            if name == "cover_summary_template.xlsx":
                for address in ("Y33", "Y34", "Z34"):
                    workbook["갑지"][address] = None
            if name == "final_sheet_template.xlsx":
                for defined_name in list(workbook.defined_names.values()):
                    if defined_name.type == "ERROR":
                        del workbook.defined_names[defined_name.name]
            # A new package contains the workbook layout, with fresh caches and no printer binary.
            for sheet in workbook:
                sheet.page_setup.id = None
                for cell in sheet._cells.values():
                    if cell.value is None and not cell.has_style:
                        continue
                    font = copy(cell.font)
                    font.name = FONT_NAME
                    font.scheme = None
                    cell.font = font
            with BytesIO() as template:
                workbook.save(template)
                templates[name] = template.getvalue()
        with ZipFile(destination, "w", ZIP_DEFLATED) as archive:
            for name, content in templates.items():
                archive.writestr(name, content)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    prepare_templates(args.source, args.destination)
