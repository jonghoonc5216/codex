"""Extract the workbook engine (no desktop launch code) from the v1.3.0 source."""
import ast
import sys
from pathlib import Path

source = Path(sys.argv[1]).read_text(encoding="utf-8-sig")
tree = ast.parse(source)
first_gui = next(node.lineno for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "legacy_launch_gui")
core = "".join(source.splitlines(keepends=True)[:first_gui - 1]).rstrip() + "\n"
for name in ("argparse", "datetime as dt", "subprocess", "sys"):
    core = core.replace(f"import {name}\n", "")
for name in ("DEFAULT_TEMPLATE", "DEFAULT_PDF", "DEFAULT_OUTPUT"):
    core = "".join(line for line in core.splitlines(keepends=True) if not line.startswith(f"{name} = "))
core = core.replace(
    "    progress_file: Path | None = None,\n) -> list[ExtractResult]:",
    "    progress_file: Path | None = None,\n    progress=None,\n"
    "    source_pages: dict[str, list[int]] | None = None,\n) -> list[ExtractResult]:",
)
start = core.index("def build_workbook(")
head, tail = core[:start], core[start:]
tail = tail.replace(
    "    pdf_paths = [Path(path) for path in pdf_paths]",
    "    def report(percent, message):\n"
    "        if progress is not None:\n"
    "            progress(percent, message)\n"
    "        else:\n"
    "            write_progress(progress_file, percent, message)\n\n"
    "    pdf_paths = [Path(path) for path in pdf_paths]",
)
offset = tail.index("    pdf_paths = [")
tail = tail[:offset] + tail[offset:].replace("write_progress(progress_file, ", "report(").replace(
    "write_progress(\n            progress_file,\n", "report(\n"
)
head = head.replace("def extract_pdf(pdf_path: Path)", "def extract_pdf(pdf_path: Path, pages: list[int] | None = None)")
head = head.replace(
    "    with pdfplumber.open(pdf_path) as pdf:\n        for page_index, page in enumerate(pdf.pages, start=1):",
    "    with pdfplumber.open(pdf_path, pages=pages) as pdf:\n"
    "        for page in pdf.pages:\n            page_index = page.page_number",
)
tail = tail.replace(
    "        result = extract_pdf(pdf_path)",
    "        pages = source_pages.get(pdf_path.name) if source_pages else None\n"
    "        result = extract_pdf(pdf_path, pages) if pages is not None else extract_pdf(pdf_path)",
)
head = head.replace("            note_cell.value = value\n",
                    "            note_cell.value = value\n"
                    "            if not note_refs:\n"
                    "                note_cell.data_type = 's'\n")
Path(__file__).with_name("converter.py").write_text(head + tail, encoding="utf-8")
