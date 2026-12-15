"""Package the two PC tools with an empty workbook and a shared data location."""

import argparse
from io import BytesIO
from pathlib import Path
import struct
import zipfile
import zlib

from openpyxl import load_workbook
from openpyxl.packaging.core import DocumentProperties


PROJECT = Path(__file__).resolve().parents[1]
PC = PROJECT / "pc"
PROCESSOR = PC / "budget_search"
TEMPLATE = Path("templates/budget_template.xlsx")
COOKIE = struct.Struct("!8sIIII64s")
TOC_ENTRY = struct.Struct("!IIIIBc")
ARCHIVE_MAGIC = b"MEI\x0c\x0b\x0a\x0b\x0e"


def blank_workbook(data):
    workbook = load_workbook(BytesIO(data), keep_links=False)
    workbook.properties = DocumentProperties(creator="지자체 예산서 검색")
    for sheet in workbook:
        sheet["A3"] = "부서 :"
        for row in sheet.iter_rows(min_row=6):
            for cell in row:
                if cell.value is not None:
                    cell.value = None
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def clean_embedded_workbook(executable):
    data = bytearray(executable.read_bytes())
    footer_at = data.rfind(ARCHIVE_MAGIC)
    if footer_at < 0:
        raise ValueError("The collector does not contain a PyInstaller archive")
    magic, length, toc_offset, toc_size, version, library = COOKIE.unpack_from(data, footer_at)
    archive_start = footer_at + COOKIE.size - length
    toc_start = archive_start + toc_offset
    if toc_start + toc_size != footer_at:
        raise ValueError("Unexpected collector archive format")
    toc = bytearray(data[toc_start:footer_at])
    position = 0
    replacement = None
    while position < len(toc):
        entry_size, offset, packed_size, unpacked_size, is_compressed, kind = TOC_ENTRY.unpack_from(toc, position)
        if entry_size < TOC_ENTRY.size:
            raise ValueError("Unexpected collector table entry")
        name = toc[position + TOC_ENTRY.size:position + entry_size].rstrip(b"\0").decode()
        if name.replace("\\", "/") == TEMPLATE.as_posix():
            if replacement is not None:
                raise ValueError("Unexpected duplicate workbook")
            at = archive_start + offset
            packed = bytes(data[at:at + packed_size])
            original = zlib.decompress(packed) if is_compressed else packed
            if len(original) != unpacked_size:
                raise ValueError("Invalid collector workbook")
            cleaned = blank_workbook(original)
            replacement = zlib.compress(cleaned, level=9)
            data[at:at + packed_size] = bytes(packed_size)
            TOC_ENTRY.pack_into(toc, position, entry_size, toc_offset, len(replacement), len(cleaned), 1, kind)
        position += entry_size
    if replacement is None:
        raise ValueError("No workbook was found in the collector")
    footer = COOKIE.pack(magic, length + len(replacement), toc_offset + len(replacement), toc_size, version, library)
    return data[:toc_start] + replacement + toc + footer + data[footer_at + COOKIE.size:]


def package(executable, output):
    clean_exe = clean_embedded_workbook(executable)
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(".tmp")
    with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as bundle:
        bundle.writestr("BudgetCollect.exe", clean_exe)
        for name in ("01-collect.cmd", "02-organize.cmd"):
            text = (PC / name).read_text(encoding="ascii")
            bundle.writestr(name, text.replace("\n", "\r\n").encode("ascii"))
        bundle.write(PC / "사용방법.txt", "사용방법.txt")
        for name in ("launcher.py", "find_python.bat", "install.bat", "start.bat", "requirements.txt",
                     "docs/agency_import_example.csv"):
            bundle.write(PROCESSOR / name, f"budget_search/{name}")
        bundle.write(PROCESSOR / TEMPLATE, "budget_search/" + TEMPLATE.as_posix())
        for path in sorted((PROCESSOR / "app").rglob("*")):
            if path.is_file() and path.suffix in {".py", ".sql", ".json", ".css", ".html", ".js"}:
                bundle.write(path, path.relative_to(PC).as_posix())
    with zipfile.ZipFile(temporary) as bundle:
        if bundle.testzip():
            raise ValueError("The ZIP failed its integrity check")
    temporary.replace(output)
    print(f"{output.name}: {output.stat().st_size:,} bytes")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("executable", type=Path, help="Original Windows collector")
    parser.add_argument("--output", type=Path, default=PROJECT / "download" / "municipal-budget-tools-win64.zip")
    args = parser.parse_args()
    workbook_path = PROCESSOR / TEMPLATE
    workbook_path.write_bytes(blank_workbook(workbook_path.read_bytes()))
    package(args.executable, args.output)


if __name__ == "__main__":
    main()
