from __future__ import annotations

import ast
import copy
import json
import math
import os
import re
from dataclasses import dataclass, field
from itertools import groupby
from pathlib import Path
from typing import Iterable
from xml.etree.ElementTree import fromstring

import openpyxl
from openpyxl.cell.cell import MergedCell
from openpyxl.styles import Alignment, Border, Color, Font, PatternFill, Side
from openpyxl.utils import column_index_from_string, get_column_letter
from openpyxl.worksheet.pagebreak import Break, RowBreak


LOCAL_TEMPLATE = Path(__file__).with_name("template.xlsx")
COVER_SUMMARY_TEMPLATE = Path(__file__).with_name("cover_summary_template.xlsx")
OPTIONAL_SHEET_TEMPLATE = Path(__file__).with_name("optional_sheet_templates.xlsx")
FINAL_SHEET_TEMPLATE = Path(__file__).with_name("final_sheet_template.xlsx")
FEE_RULES = json.loads(Path(__file__).with_name("fee-rules.json").read_text(encoding="utf-8"))
COMPANY_FORMAT = json.loads(Path(__file__).with_name("company-format.json").read_text(encoding="utf-8"))

AMOUNT_TEMPLATE_SHEET = "실시계획인가"
WORKLOAD_TEMPLATE_SHEET = "실시계획인가 소요작업량"
COVER_TEMPLATE_SHEET = "갑지"
SUMMARY_TEMPLATE_SHEET = "0.총괄"
COVER_SHEET = "00.갑지"
SUMMARY_SHEET = "00.총괄"
OPTION_BASIC_INTERPOLATION = "기본 및 실시설계(조경, 토목)_직선보간법"
ROAD_DESIGN_OPTIONS = {
    "basic": ("기본설계", True, 1),
    "detailed": ("실시설계", False, 1),
    "interpolation": ("기본 및 실시설계", False, FEE_RULES["road"]["combinedMultiplier"]),
    OPTION_BASIC_INTERPOLATION: ("기본 및 실시설계", False, FEE_RULES["road"]["combinedMultiplier"]),
}
ROAD_DESIGN_STANDARD = "https://www.law.go.kr/LSW/flDownload.do?flSeq=171715195#page=14"
OPTION_NONE = ""

INVALID_SHEET_CHARS = re.compile(r"[\[\]:*?/\\']")


def write_progress(progress_file: Path | None, percent: int, message: str) -> None:
    """Write conversion progress without making a reporting failure fatal."""
    if progress_file is None:
        return
    progress_file = Path(progress_file)
    temporary = progress_file.with_name(f".{progress_file.name}.{os.getpid()}.tmp")
    payload = {
        "percent": max(0, min(100, int(percent))),
        "message": message,
    }
    try:
        progress_file.parent.mkdir(parents=True, exist_ok=True)
        temporary.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(temporary, progress_file)
    except OSError:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass


def clear_personal_workbook_properties(workbook: openpyxl.Workbook) -> None:
    workbook.properties.creator = None
    workbook.properties.lastModifiedBy = None


@dataclass
class WorkSubItem:
    label: str
    unit: str
    values: list[float | None]
    factor_symbol: str
    display_only: bool = False


@dataclass
class WorkItem:
    label: str
    unit: str
    values: list[float | None]
    factor_symbol: str
    sub_items: list[WorkSubItem] = field(default_factory=list)
    display_only: bool = False


@dataclass
class ExtractResult:
    pdf_path: Path
    page_count: int
    raw_tables: list[list[list[str]]]
    header_lines: list[str]
    note_lines: list[str]
    items: list[WorkItem]
    warnings: list[str]
    raw_sheet_refs: dict[str, list[str]] = field(default_factory=dict)
    amount_entries: list[dict[str, object]] = field(default_factory=list)
    coefficients: dict[str, float] = field(default_factory=dict)
    coefficient_pages: list[int] = field(default_factory=list)
    coefficient_standard: str = "national"
    coefficient_rule: str | None = None
    coefficient_inputs: list[dict] = field(default_factory=list)
    coefficient_formulas: dict[str, dict] = field(default_factory=dict)
    facility_area: float | None = None
    application_ratio: float = 1.0
    workload_digits: int = 2
    labor_rates: list[float] | None = None
    labor_sector: str = "건설"
    quantity_plan: dict | None = None
    labor_rate_year: int | None = None
    quantity_company_format: bool = False


def normalize_text(value: object) -> str:
    return re.sub(r"\s+", " ", str(value or "").replace("\n", " ")).strip()


def parse_number(value: object) -> float | None:
    text = normalize_text(value).replace(",", "").replace("−", "-")
    match = re.search(r"-?\d+(?:\.\d+)?", text)
    if not match:
        return None
    return float(match.group(0))


def clean_task_label(label: str) -> str:
    label = normalize_text(label)
    label = re.sub(r"^\((\d+)\)\s*", r"\1. ", label)
    label = re.sub(r"^(\d+)\)\s*", r"\1. ", label)
    return label


def workload_label(item: WorkItem) -> str:
    if not item.sub_items:
        return item.label
    labels = [item.label]
    labels.extend(child.label for child in item.sub_items if child.label and child.label not in labels)
    return "\n".join(labels)


def parse_hierarchy(label: str) -> tuple[str | None, int]:
    match = re.match(r"^\s*\(?(\d+(?:\.\d+)*)\)?\s*[.)]?\s*", normalize_text(label))
    if not match:
        return None, 0
    parts = match.group(1).split(".")
    return parts[0], len(parts)


def title_without_leading_number(title: str) -> str:
    text = normalize_text(title)
    stripped = re.sub(r"^\s*(?:\(?\d+\)?\s*(?:번)?\s*[._)\-\s]*)+", "", text).strip()
    return stripped or text


def coerce_cell_text(cell: object) -> str:
    return "" if cell is None else str(cell)


def table_has_expected_shape(table: list[list[object]]) -> bool:
    if len(table) < 3:
        return False
    max_cols = max((len(row) for row in table), default=0)
    if max_cols < 7:
        return False
    joined = " ".join(normalize_text(cell) for row in table[:3] for cell in row)
    return "기본업무" in joined or "기준인원수" in joined or "기술자" in joined


def split_pdf_context(text: str) -> tuple[list[str], list[str]]:
    lines = [normalize_text(line) for line in text.splitlines()]
    lines = [line for line in lines if line]

    table_start = None
    for index, line in enumerate(lines):
        if "기본업무" in line or "기준인원수" in line:
            table_start = index
            break
    header_lines = lines[:table_start] if table_start is not None else []

    note_start = None
    for index, line in enumerate(lines):
        if re.match(r"^주\s*\d+\)", line) or line.startswith("주 "):
            note_start = index
            break
    note_lines: list[str] = []
    if note_start is not None:
        for line in lines[note_start:]:
            if re.fullmatch(r"-\s*\d+\s*-", line):
                continue
            note_lines.append(line)

    return header_lines, note_lines


def parse_work_items(table: list[list[object]]) -> list[WorkItem]:
    entries: list[dict[str, object]] = []
    parent_labels: dict[str, str] = {}
    parent_order: list[str] = []
    child_tops: set[str] = set()

    for row in table:
        padded = list(row) + [""] * max(0, 8 - len(row))
        raw_label = normalize_text(padded[0])
        label = clean_task_label(raw_label)
        top_id, level = parse_hierarchy(raw_label)
        if top_id and level == 1 and label:
            parent_labels[top_id] = label
            if top_id not in parent_order:
                parent_order.append(top_id)

        numbers = [parse_number(padded[index]) for index in range(2, 7)]
        has_values = sum(number is not None for number in numbers) >= 3
        unit = normalize_text(padded[1])
        should_keep_display_row = bool(label and top_id and not has_values and (unit or level >= 1))
        if not label or (not has_values and not should_keep_display_row):
            continue
        output_label = label
        values = [0.0 if number is None else number for number in numbers]
        if top_id and top_id not in parent_order:
            parent_order.append(top_id)
        if top_id and level > 1:
            child_tops.add(top_id)
        entries.append(
            {
                "label": output_label,
                "raw_label": raw_label,
                "unit": unit,
                "values": values,
                "factor_symbol": normalize_text(padded[7]),
                "top_id": top_id,
                "level": level,
                "has_values": has_values,
            }
        )

    items: list[WorkItem] = []
    used_top_ids: set[str] = set()
    for top_id in parent_order:
        group_entries = [entry for entry in entries if entry["top_id"] == top_id]
        if not group_entries:
            continue
        if top_id not in child_tops:
            for entry in group_entries:
                items.append(
                    WorkItem(
                        label=str(entry["label"]),
                        unit=str(entry["unit"]),
                        values=[float(value) for value in entry["values"]],
                        factor_symbol=str(entry["factor_symbol"]),
                        display_only=not bool(entry["has_values"]),
                    )
                )
            used_top_ids.add(top_id)
            continue

        first = next((entry for entry in group_entries if entry["has_values"]), group_entries[0])
        sub_items = [
            WorkSubItem(
                label=str(entry["raw_label"]),
                unit=str(entry["unit"]),
                values=[float(value) for value in entry["values"]],
                factor_symbol=str(entry["factor_symbol"]),
                display_only=not bool(entry["has_values"]),
            )
            for entry in group_entries
            if int(entry["level"]) > 1 and normalize_text(entry["raw_label"])
        ]
        items.append(
            WorkItem(
                label=parent_labels.get(top_id, str(first["label"])),
                unit=str(first["unit"]),
                values=[0.0] * 5,
                factor_symbol=str(first["factor_symbol"]),
                sub_items=sub_items,
                display_only=True,
            )
        )
        used_top_ids.add(top_id)

    for entry in entries:
        top_id = entry["top_id"]
        if top_id in used_top_ids:
            continue
        items.append(
            WorkItem(
                label=str(entry["label"]),
                unit=str(entry["unit"]),
                values=[float(value) for value in entry["values"]],
                factor_symbol=str(entry["factor_symbol"]),
                display_only=not bool(entry["has_values"]),
            )
        )
    return items


def extract_pdf(pdf_path: Path, pages: list[int] | None = None) -> ExtractResult:
    import pdfplumber

    raw_tables: list[list[list[str]]] = []
    header_lines: list[str] = []
    note_lines: list[str] = []
    items: list[WorkItem] = []
    warnings: list[str] = []

    with pdfplumber.open(pdf_path, pages=pages) as pdf:
        for page in pdf.pages:
            page_index = page.page_number
            page_header_lines, page_note_lines = split_pdf_context(page.extract_text() or "")
            header_lines.extend(line for line in page_header_lines if line not in header_lines)
            note_lines.extend(line for line in page_note_lines if line not in note_lines)
            tables = page.extract_tables()
            if not tables:
                warnings.append(f"{page_index}쪽에서 표를 찾지 못했습니다.")
                continue
            matched_on_page = 0
            for table in tables:
                text_table = [[coerce_cell_text(cell) for cell in row] for row in table]
                raw_tables.append(text_table)
                if not table_has_expected_shape(table):
                    continue
                parsed = parse_work_items(table)
                if parsed:
                    matched_on_page += 1
                    items.extend(parsed)
            if matched_on_page == 0:
                warnings.append(f"{page_index}쪽 표는 예상 양식과 달라 수식 표로 반영하지 못했습니다.")

        page_count = len(pdf.pages)

    if not items:
        raise ValueError(
            f"{pdf_path.name}에서 '기본업무/기준인원수' 형태의 표를 찾지 못했습니다. "
            "스캔 이미지 PDF라면 OCR 단계가 추가로 필요합니다."
        )

    return ExtractResult(
        pdf_path=pdf_path,
        page_count=page_count,
        raw_tables=raw_tables,
        header_lines=header_lines,
        note_lines=note_lines,
        items=items,
        warnings=warnings,
    )


def sanitize_sheet_base(name: str) -> str:
    name = INVALID_SHEET_CHARS.sub("_", name)
    name = re.sub(r"\s+", " ", name).strip()
    return name or "PDF"


def strip_leading_pdf_number(name: str) -> str:
    stripped = re.sub(r"^\s*(?:\(?\d+\)?\s*(?:번)?\s*[._)\-\s]*)+", "", name).strip()
    return stripped or name


def unique_sheet_name(workbook: openpyxl.Workbook, desired: str) -> str:
    desired = desired[:31]
    if desired not in workbook.sheetnames:
        return desired
    for index in range(2, 1000):
        suffix = f"_{index}"
        candidate = f"{desired[:31 - len(suffix)]}{suffix}"
        if candidate not in workbook.sheetnames:
            return candidate
    raise ValueError("사용 가능한 엑셀 시트 이름을 만들지 못했습니다.")


def make_sheet_name(workbook: openpyxl.Workbook, base: str, suffix: str) -> str:
    base_limit = 31 - len(suffix)
    return unique_sheet_name(workbook, f"{base[:base_limit]}{suffix}")


def make_numbered_sheet_name(workbook: openpyxl.Workbook, index: int, base: str, suffix: str = "") -> str:
    prefix = f"{index:02d}. "
    base_limit = 31 - len(prefix) - len(suffix)
    return unique_sheet_name(workbook, f"{prefix}{base[:base_limit]}{suffix}")


def amount_display_title(amount_sheet_name: str) -> str:
    return amount_sheet_name.removesuffix("_금액")


def make_optional_sheet_name(workbook: openpyxl.Workbook, index: int, base: str, sub_index: int | None = None) -> str:
    prefix = f"{index:02d}. " if sub_index is None else f"{index:02d}-{sub_index}. "
    base_limit = 31 - len(prefix)
    return unique_sheet_name(workbook, f"{prefix}{base[:base_limit]}")


def pdf_filename_sort_key(path: Path) -> tuple[int, tuple[int, ...], str]:
    stem = path.stem
    numbers = tuple(int(match) for match in re.findall(r"\d+", stem))
    if numbers:
        return (0, numbers, stem.casefold())
    return (1, (), stem.casefold())


def quote_sheet_ref(sheet_name: str) -> str:
    return f"'{sheet_name.replace(chr(39), chr(39) * 2)}'!"


def find_workload_block(sheet) -> tuple[int, int, int]:
    summary_row = None
    for row in range(1, sheet.max_row + 1):
        label = normalize_text(sheet.cell(row=row, column=2).value).replace(" ", "")
        if label == "소계":
            summary_row = row
            break
    if summary_row is None:
        return 7, 11, 12

    data_start = None
    header_row = 0
    for row in range(1, summary_row):
        if normalize_text(sheet.cell(row=row, column=1).value) == "구분":
            header_row = row
            break
        if normalize_text(sheet.cell(row=row, column=2).value) == "구분":
            header_row = row
            break

    for row in range(header_row + 1, summary_row):
        label = normalize_text(sheet.cell(row=row, column=2).value)
        if not label or not re.search(r"[가-힣A-Za-z]", label):
            continue
        values = [parse_number(sheet.cell(row=row, column=column).value) for column in range(3, 8)]
        if sum(value is not None for value in values) >= 3:
            data_start = row
            break
    if data_start is None:
        data_start = max(1, summary_row - 5)
    return data_start, summary_row - 1, summary_row


def prepare_workload_template_sheet(sheet) -> None:
    data_start, _, _ = find_workload_block(sheet)
    sample_row = data_start - 1
    if sample_row <= 1:
        return

    sample_label = normalize_text(sheet.cell(row=sample_row, column=1).value)
    sample_detail = normalize_text(sheet.cell(row=sample_row, column=2).value)
    sample_numbers = [parse_number(sheet.cell(row=sample_row, column=column).value) for column in range(3, 8)]
    if sample_label and not sample_detail and not any(number is not None for number in sample_numbers):
        sheet.delete_rows(sample_row)


def copy_row_style(sheet, source_row: int, target_row: int) -> None:
    for column in range(1, sheet.max_column + 1):
        source = sheet.cell(row=source_row, column=column)
        target = sheet.cell(row=target_row, column=column)
        if source.has_style:
            target._style = copy.copy(source._style)
        if source.number_format:
            target.number_format = source.number_format
        if source.alignment:
            target.alignment = copy.copy(source.alignment)
        if source.font:
            target.font = copy.copy(source.font)
        if source.fill:
            target.fill = copy.copy(source.fill)
        if source.border:
            target.border = copy.copy(source.border)
    if source_row in sheet.row_dimensions:
        sheet.row_dimensions[target_row].height = sheet.row_dimensions[source_row].height


SOLID_SIDE = Side(style="thin", color="000000")
WORKLOAD_CONTEXT_FILL = PatternFill.from_tree(fromstring(COMPANY_FORMAT["workload"]["totalFill"]))
WORKLOAD_A_WIDTH = 26.0
WORKLOAD_NOTE_HEIGHT = 17.1
WORKLOAD_COLUMN_WIDTHS = {
    "A": 33.0,
    **{column: COMPANY_FORMAT["workload"]["numericColumnWidth"] for column in "BCDEFGHIJKLMN"},
    "O": 13.0,
    "P": 13.0,
}
AMOUNT_COLUMN_WIDTHS = {
    "A": 13.0,
    "B": COMPANY_FORMAT["amount"]["classificationWidth"],
    "C": 7.0,
    "D": 5.625,
    "E": 9.125,
    "F": 15.0,
    "G": 9.125,
    "H": 13.875,
    "I": 8.0,
    "J": 13.0,
    "K": 8.0,
    "L": 13.0,
    "M": 7.125,
    "N": 13.0,
    "O": 23.25,
    "P": 11.375,
    "Q": 12.75,
    "R": 13.0,
}
AMOUNT_FIRST_PAGE_TOTAL_ROW = 24
AMOUNT_FIRST_PAGE_APPLY_ROW = 25
AMOUNT_DYNAMIC_START_ROW = AMOUNT_FIRST_PAGE_APPLY_ROW + 1
AMOUNT_MIN_DETAIL_START_ROW = 41
AMOUNT_LABOR_ROWS = [
    ("기  술  사", "H", "$P$5"),
    ("특급기술자", "I", "$P$6"),
    ("고급기술자", "J", "$P$7"),
    ("중급기술자", "K", "$P$8"),
    ("초급기술자", "L", "$P$9"),
]
AMOUNT_RATE_LABELS = [
    "기술사",
    "특급기술자",
    "고급기술자",
    "중급기술자",
    "초급기술자",
    "고급숙련기술자",
    "중급숙련기술자",
    "초급숙련기술자",
]
AMOUNT_TOP_MERGES = [
    "A2:A3",
    "B2:B3",
    "C2:C3",
    "D2:D3",
    "E2:F2",
    "G2:H2",
    "I2:J2",
    "K2:L2",
    "M2:M3",
    "A4:B4",
    "A5:B5",
    "A6:B6",
    "A7:B7",
    "A10:B10",
    "A11:B11",
    "A12:B12",
    "A13:B13",
]


def set_border_side(cell, left=None, right=None, top=None, bottom=None) -> None:
    border = cell.border
    cell.border = Border(
        left=left if left is not None else border.left,
        right=right if right is not None else border.right,
        top=top if top is not None else border.top,
        bottom=bottom if bottom is not None else border.bottom,
        diagonal=border.diagonal,
        diagonal_direction=border.diagonal_direction,
        diagonalUp=border.diagonalUp,
        diagonalDown=border.diagonalDown,
        outline=border.outline,
        vertical=border.vertical,
        horizontal=border.horizontal,
    )


def set_font_style(cell, *, bold: bool | None = None, color: str | None = None, size: float | None = None) -> None:
    font = copy.copy(cell.font)
    if bold is not None:
        font.bold = bold
    if color is not None:
        font.color = color
    if size is not None:
        font.sz = size
    cell.font = font


def apply_solid_bottom(sheet, row: int, start_column: int = 1, end_column: int = 15) -> None:
    for column in range(start_column, min(end_column, sheet.max_column) + 1):
        set_border_side(sheet.cell(row=row, column=column), bottom=SOLID_SIDE)


def apply_solid_top(sheet, row: int, start_column: int = 1, end_column: int = 15) -> None:
    for column in range(start_column, min(end_column, sheet.max_column) + 1):
        set_border_side(sheet.cell(row=row, column=column), top=SOLID_SIDE)

def apply_amount_print_borders(sheet, last_row: int) -> None:
    apply_solid_top(sheet, 1, 1, 13)
    apply_solid_bottom(sheet, last_row, 1, 13)
    for row in range(1, last_row + 1):
        set_border_side(sheet.cell(row=row, column=1), left=SOLID_SIDE)
        set_border_side(sheet.cell(row=row, column=13), right=SOLID_SIDE)
    for page_break in getattr(sheet.row_breaks, "brk", []):
        break_row = getattr(page_break, "id", None)
        if isinstance(break_row, int) and break_row >= AMOUNT_FIRST_PAGE_APPLY_ROW:
            apply_solid_bottom(sheet, break_row, 1, 13)

def apply_workload_print_borders(sheet, first_row: int, last_row: int, first_column: int, last_column: int) -> None:
    apply_solid_top(sheet, first_row, first_column, last_column)
    apply_solid_bottom(sheet, last_row, first_column, last_column)
    for row in range(first_row, last_row + 1):
        set_border_side(sheet.cell(row=row, column=first_column), left=SOLID_SIDE)
        set_border_side(sheet.cell(row=row, column=last_column), right=SOLID_SIDE)


def apply_solid_vertical(sheet, start_row: int, end_row: int, left_column: int, right_column: int) -> None:
    for row in range(start_row, end_row + 1):
        set_border_side(sheet.cell(row=row, column=left_column), right=SOLID_SIDE)
        set_border_side(sheet.cell(row=row, column=right_column), left=SOLID_SIDE)


CELL_REF_PATTERN = re.compile(r"(?<!!)(\$?)([A-Z]{1,3})(\$?)(\d+)")


def shift_formula_refs_left(formula: str) -> str:
    def replace_ref(match: re.Match[str]) -> str:
        column_index = column_index_from_string(match.group(2))
        if column_index <= 1:
            return match.group(0)
        column = get_column_letter(column_index - 1)
        return f"{match.group(1)}{column}{match.group(3)}{match.group(4)}"

    return CELL_REF_PATTERN.sub(replace_ref, formula)


def shift_formula_refs_for_insertions(formula: str, insertions: list[tuple[int, int]]) -> str:
    def replace_ref(match: re.Match[str]) -> str:
        row_number = int(match.group(4))
        shifted_row = row_number
        for insert_at, amount in insertions:
            if row_number >= insert_at:
                shifted_row += amount
        return f"{match.group(1)}{match.group(2)}{match.group(3)}{shifted_row}"

    return CELL_REF_PATTERN.sub(replace_ref, formula)


def copy_cell_style(source, target) -> None:
    if source.has_style:
        target._style = copy.copy(source._style)
    if source.number_format:
        target.number_format = source.number_format
    if source.alignment:
        target.alignment = copy.copy(source.alignment)
    if source.font:
        target.font = copy.copy(source.font)
    if source.fill:
        target.fill = copy.copy(source.fill)
    if source.border:
        target.border = copy.copy(source.border)


def snapshot_row_style(sheet, row: int, max_column: int = 18) -> dict[str, object]:
    cells = []
    for column in range(1, max_column + 1):
        cell = sheet.cell(row=row, column=column)
        cells.append(
            {
                "style": copy.copy(cell._style) if cell.has_style else None,
                "number_format": cell.number_format,
                "alignment": copy.copy(cell.alignment),
                "font": copy.copy(cell.font),
                "fill": copy.copy(cell.fill),
                "border": copy.copy(cell.border),
            }
        )
    return {"height": sheet.row_dimensions[row].height, "cells": cells}


def apply_row_style_snapshot(sheet, target_row: int, snapshot: dict[str, object]) -> None:
    height = snapshot.get("height")
    if height is not None:
        sheet.row_dimensions[target_row].height = height
    cells = snapshot.get("cells", [])
    if not isinstance(cells, list):
        return
    for column, style in enumerate(cells, start=1):
        if not isinstance(style, dict):
            continue
        cell = sheet.cell(row=target_row, column=column)
        if style.get("style") is not None:
            cell._style = copy.copy(style["style"])
        cell.number_format = style.get("number_format", cell.number_format)
        cell.alignment = copy.copy(style.get("alignment", cell.alignment))
        cell.font = copy.copy(style.get("font", cell.font))
        cell.fill = copy.copy(style.get("fill", cell.fill))
        cell.border = copy.copy(style.get("border", cell.border))


def find_workload_header_row(sheet) -> int:
    for row in range(1, sheet.max_row + 1):
        if normalize_text(sheet.cell(row=row, column=1).value) == "구분":
            return row
        if normalize_text(sheet.cell(row=row, column=2).value) == "구분":
            return row
    return 4


def is_major_work_item(label: object) -> bool:
    text = normalize_text(label)
    return bool(re.match(r"^\s*\d+\)", text)) or bool(re.match(r"^\s*\d+\.(?!\d)", text))


def style_workload_sheet(sheet, data_start: int, summary_row: int, header_row_count: int = 0) -> None:
    header_row = find_workload_header_row(sheet)
    label_column = 1 if normalize_text(sheet.cell(row=header_row, column=1).value) == "구분" else 2
    table_end_column = 14 if label_column == 1 else 15
    factor_column = table_end_column
    pre_boundary = (7, 8) if label_column == 1 else (8, 9)
    remark_boundary = (13, 14) if label_column == 1 else (14, 15)
    for row in range(data_start, summary_row):
        sheet.row_dimensions[row].height = COMPANY_FORMAT["workload"]["detailRowHeight"]
    sheet.row_dimensions[summary_row].height = 24
    apply_solid_bottom(sheet, header_row, 1, table_end_column)
    apply_solid_vertical(sheet, header_row, summary_row, pre_boundary[0], pre_boundary[1])
    apply_solid_vertical(sheet, header_row, summary_row, remark_boundary[0], remark_boundary[1])

    if label_column == 1:
        for column, width in WORKLOAD_COLUMN_WIDTHS.items():
            sheet.column_dimensions[column].width = width
        set_border_side(sheet.cell(row=header_row, column=1), right=SOLID_SIDE, bottom=SOLID_SIDE)
        set_border_side(sheet.cell(row=header_row + 1, column=1), right=SOLID_SIDE, bottom=SOLID_SIDE)
        set_border_side(sheet.cell(row=header_row, column=2), right=SOLID_SIDE)
        set_border_side(sheet.cell(row=header_row, column=8), left=SOLID_SIDE, right=SOLID_SIDE)
        set_border_side(sheet.cell(row=header_row, column=14), left=SOLID_SIDE)
    else:
        set_border_side(sheet.cell(row=header_row, column=3), right=SOLID_SIDE)
        set_border_side(sheet.cell(row=header_row, column=9), left=SOLID_SIDE, right=SOLID_SIDE)
        set_border_side(sheet.cell(row=header_row, column=15), left=SOLID_SIDE)

    empty_fill = PatternFill(fill_type=None)
    header_fill_start = max(1, data_start - header_row_count)
    for row in range(header_fill_start, summary_row):
        for column in range(1, table_end_column + 1):
            sheet.cell(row=row, column=column).fill = copy.copy(empty_fill)

    for column in range(1, table_end_column + 1):
        sheet.cell(row=summary_row, column=column).fill = copy.copy(WORKLOAD_CONTEXT_FILL)

    for row in range(data_start, summary_row):
        label_cell = sheet.cell(row=row, column=label_column)
        label = label_cell.value
        if is_major_work_item(label):
            apply_solid_top(sheet, row, 1, table_end_column)
            set_font_style(label_cell, bold=True)

        factor_cell = sheet.cell(row=row, column=factor_column)
        if factor_cell.value not in (None, ""):
            set_font_style(factor_cell, bold=True, color="FF0000")

    for row in range(summary_row + 1, sheet.max_row + 1):
        sheet.row_dimensions[row].height = WORKLOAD_NOTE_HEIGHT
        for column in range(1, table_end_column + 1):
            cell = sheet.cell(row=row, column=column)
            cell.border = Border()
            set_font_style(cell, bold=False)

    sheet.print_area = f"A1:{get_column_letter(table_end_column)}{sheet.max_row}"
    apply_workload_print_borders(sheet, 1, sheet.max_row, 1, table_end_column)
    sheet.sheet_view.view = "pageBreakPreview"
    sheet.sheet_view.zoomScale = 100
    sheet.sheet_view.zoomScaleNormal = 100
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.paperSize = 9


def delete_workload_first_column(sheet) -> None:
    header_row = find_workload_header_row(sheet)
    title = sheet.cell(row=1, column=1).value
    division_label = sheet.cell(row=header_row, column=1).value or "구분"

    for merged_range in list(sheet.merged_cells.ranges):
        sheet.unmerge_cells(str(merged_range))

    for cell_row in (header_row, header_row + 1):
        copy_cell_style(sheet.cell(row=cell_row, column=1), sheet.cell(row=cell_row, column=2))
    sheet.cell(row=header_row, column=2).value = division_label
    sheet.cell(row=header_row + 1, column=2).value = None

    sheet.delete_cols(1)

    if title:
        sheet.cell(row=1, column=1).value = title
    sheet.cell(row=header_row, column=1).value = division_label

    for row in sheet.iter_rows():
        for cell in row:
            if isinstance(cell.value, str) and cell.value.startswith("="):
                cell.value = shift_formula_refs_left(cell.value)

    if sheet.max_column >= 14:
        sheet.merge_cells(start_row=1, start_column=1, end_row=1, end_column=14)
    sheet.merge_cells(start_row=header_row, start_column=1, end_row=header_row + 1, end_column=1)
    sheet.merge_cells(start_row=header_row, start_column=2, end_row=header_row, end_column=7)
    sheet.merge_cells(start_row=header_row, start_column=8, end_row=header_row, end_column=13)


def factor_formula(symbol: str) -> str | int | float:
    compact = normalize_text(symbol)
    if "①" in compact or compact == "1":
        return "=$H$3"
    if "②" in compact or compact == "2":
        return 1
    number = parse_number(compact)
    return 1 if number is None else number


def excel_number(value: float) -> str:
    return format(float(value), ".12g")


def excel_rounddown(value: float, digits: int = 0) -> float:
    factor = 10 ** int(digits)
    if digits >= 0:
        return math.floor(float(value) * factor) / factor
    factor = 10 ** abs(int(digits))
    return math.floor(float(value) / factor) * factor


def evaluate_safe_expression(expression: str, names: dict[str, object]) -> float:
    """Evaluate the small arithmetic subset accepted by correction formulas."""

    binary_operators = {
        ast.Add: lambda left, right: left + right,
        ast.Sub: lambda left, right: left - right,
        ast.Mult: lambda left, right: left * right,
        ast.Div: lambda left, right: left / right,
        ast.Pow: lambda left, right: left**right,
        ast.Mod: lambda left, right: left % right,
    }
    unary_operators = {
        ast.UAdd: lambda value: value,
        ast.USub: lambda value: -value,
    }
    compare_operators = {
        ast.Eq: lambda left, right: left == right,
        ast.NotEq: lambda left, right: left != right,
        ast.Lt: lambda left, right: left < right,
        ast.LtE: lambda left, right: left <= right,
        ast.Gt: lambda left, right: left > right,
        ast.GtE: lambda left, right: left >= right,
    }

    try:
        tree = ast.parse(expression, mode="eval")
    except SyntaxError as exc:
        raise ValueError("허용된 숫자와 연산자로 구성된 산식이 아닙니다.") from exc
    if sum(1 for _ in ast.walk(tree)) > 100:
        raise ValueError("산식이 너무 복잡합니다.")

    def visit(node: ast.AST) -> object:
        if isinstance(node, ast.Expression):
            return visit(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float, bool)):
            return node.value
        if isinstance(node, ast.Name):
            if node.id not in names:
                raise ValueError(f"허용되지 않은 이름입니다: {node.id}")
            value = names[node.id]
            if callable(value):
                raise ValueError(f"함수는 괄호와 함께 사용해야 합니다: {node.id}")
            return value
        if isinstance(node, ast.BinOp) and type(node.op) in binary_operators:
            left = visit(node.left)
            right = visit(node.right)
            if isinstance(node.op, ast.Pow) and abs(float(right)) > 100:
                raise ValueError("승수의 절대값은 100 이하여야 합니다.")
            return binary_operators[type(node.op)](left, right)
        if isinstance(node, ast.UnaryOp) and type(node.op) in unary_operators:
            return unary_operators[type(node.op)](visit(node.operand))
        if isinstance(node, ast.Compare):
            left = visit(node.left)
            for operator, comparator in zip(node.ops, node.comparators):
                if type(operator) not in compare_operators:
                    raise ValueError("허용되지 않은 비교 연산자입니다.")
                right = visit(comparator)
                if not compare_operators[type(operator)](left, right):
                    return False
                left = right
            return True
        if isinstance(node, ast.BoolOp) and isinstance(node.op, (ast.And, ast.Or)):
            values = [bool(visit(value)) for value in node.values]
            return all(values) if isinstance(node.op, ast.And) else any(values)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            function = names.get(node.func.id)
            if not callable(function) or node.keywords:
                raise ValueError(f"허용되지 않은 함수입니다: {node.func.id}")
            return function(*(visit(argument) for argument in node.args))
        raise ValueError("산식에 허용되지 않은 표현이 포함되어 있습니다.")

    result = float(visit(tree))
    if not math.isfinite(result):
        raise ValueError("산식 결과가 유효한 숫자가 아닙니다.")
    return result


def evaluate_factor_formula(formula: str, area: float) -> float:
    text = normalize_text(formula)
    if text.startswith("="):
        text = text[1:].strip()
    if not text:
        raise ValueError("직접 보정계수 산식이 비어 있습니다.")
    number = parse_number(text)
    if number is not None and re.fullmatch(r"-?\d+(?:\.\d+)?", text.replace(",", "")):
        return number

    unit_area = 0.1 if area < 1000 else round(area / 10000, 2)
    expression = text.replace("$", "").replace("^", "**").replace("<>", "!=")
    names = {
        "B2": float(area),
        "D2": float(unit_area),
        "H3": 1.0,
        "ROUND": round,
        "round": round,
        "INT": lambda value: math.floor(float(value)),
        "int": lambda value: math.floor(float(value)),
        "IF": lambda condition, true_value, false_value: true_value if condition else false_value,
        "if": lambda condition, true_value, false_value: true_value if condition else false_value,
        "ROUNDDOWN": excel_rounddown,
        "rounddown": excel_rounddown,
        "ABS": abs,
        "abs": abs,
    }
    try:
        return evaluate_safe_expression(expression, names)
    except Exception as exc:
        raise ValueError(f"직접 보정계수 산식을 계산하지 못했습니다: {formula}") from exc


def factor_formula_for_excel(formula: str | None, numeric_value: float | None) -> str | None:
    if formula:
        expression = formula.strip()
        if expression.startswith("="):
            expression = expression[1:].strip()
        if expression:
            return f"=ROUND(({expression})*H3,3)"
    if numeric_value is not None:
        return f"=ROUND({excel_number(numeric_value)}*H3,3)"
    return None


def clean_display_text(value: str | None, fallback: object = "") -> str:
    text = "" if value is None else str(value).strip()
    if text:
        return text
    return "" if fallback is None else str(fallback)


def set_workload_input_cell(cell, numeric_value: float | None, display_text: str | None = None) -> None:
    text = clean_display_text(display_text, numeric_value)
    if numeric_value is None:
        cell.value = text
        return

    cell.value = numeric_value
    suffix = ""
    match = re.match(r"^\s*[+-]?\d[\d,]*(?:\.\d+)?\s*(.*)$", text)
    if match:
        suffix = match.group(1).strip()

    if text and re.fullmatch(r"0+", text):
        cell.number_format = "0" * len(text)
    elif suffix:
        escaped_suffix = suffix.replace('"', '""')
        cell.number_format = f'#,##0.###"{escaped_suffix}"'
    else:
        cell.number_format = "#,##0.###"


def write_workload_factor_inputs(
    sheet,
    area: float | None,
    area_text: str | None,
    base_area: float | None,
    base_area_text: str | None,
    exponent: float,
    conversion_factor1: float,
    conversion_factor2: float,
    ratio: float,
) -> None:
    final_factor_formula = '=ROUND(B3*H2*J2*L2,2)'

    for row in (2, 3):
        for column in range(1, 17):
            cell = sheet.cell(row=row, column=column)
            cell.value = None

    values = {
        "A2": "대상면적",
        "C2": "기준면적",
        "E2": "승수",
        "G2": "환산계수1",
        "I2": "환산계수2",
        "K2": "적용비율",
        "A3": "산식 : a=(대상면적/기준면적)^(승수)",
        "B3": '=IF(D2=0,0,ROUND((B2/D2)^F2,2))',
        "G3": final_factor_formula,
        "H3": "(적용보정계수)",
    }
    for address, value in values.items():
        sheet[address] = value

    set_workload_input_cell(sheet["B2"], area, area_text)
    set_workload_input_cell(sheet["D2"], base_area, base_area_text)
    sheet["F2"] = exponent
    sheet["H2"] = conversion_factor1
    sheet["J2"] = conversion_factor2
    sheet["L2"] = ratio
    sheet["L2"].number_format = "0%"

    for cell in sheet[2] + sheet[3]:
        alignment = copy.copy(cell.alignment)
        alignment.wrap_text = False
        alignment.vertical = "center"
        cell.alignment = alignment

    for address in ("B2", "D2"):
        alignment = copy.copy(sheet[address].alignment)
        alignment.shrink_to_fit = True
        alignment.wrap_text = False
        alignment.vertical = "center"
        sheet[address].alignment = alignment


def multiline_link_formula(refs: list[str]) -> str | None:
    if not refs:
        return None
    return "=" + "&CHAR(10)&".join(refs)


def apply_pdf_context_links(sheet, result: ExtractResult, data_start: int, summary_row: int) -> None:
    note_refs = result.raw_sheet_refs.get("notes", [])
    note_values = [f"={ref}" for ref in note_refs] if note_refs else list(result.note_lines)

    if note_values:
        note_start = summary_row + 1
        for offset, value in enumerate(note_values):
            row = note_start + offset
            if row > sheet.max_row:
                copy_row_style(sheet, summary_row, row)
            note_cell = sheet.cell(row=row, column=2)
            note_cell.value = value
            if not note_refs:
                note_cell.data_type = 's'
            note_cell.alignment = Alignment(wrap_text=False, vertical="center")
            sheet.row_dimensions[row].height = WORKLOAD_NOTE_HEIGHT
            for column in range(1, sheet.max_column + 1):
                cell = sheet.cell(row=row, column=column)
                cell.border = Border()
                set_font_style(cell, bold=False)
            for column in list(range(3, 8)) + list(range(9, 14)) + [15]:
                sheet.cell(row=row, column=column).value = None


def write_header_rows(sheet, result: ExtractResult, data_start: int) -> int:
    header_refs = result.raw_sheet_refs.get("headers", [])
    if not header_refs:
        return 0

    sheet.insert_rows(data_start, amount=len(header_refs))
    for offset, ref in enumerate(header_refs):
        row = data_start + offset
        copy_row_style(sheet, data_start + len(header_refs), row)
        for column in list(range(2, 8)) + list(range(9, 14)) + [15]:
            sheet.cell(row=row, column=column).value = None
        header_cell = sheet.cell(row=row, column=2)
        header_cell.value = f"={ref}"
        header_cell.alignment = copy.copy(header_cell.alignment)
        header_cell.alignment = Alignment(wrap_text=False, vertical="center")
    return len(header_refs)


def fill_workload_sheet(
    sheet,
    result: ExtractResult,
    area: float | None,
    sheet_title: str | None = None,
    area_text: str | None = None,
    base_area: float | None = 100000,
    base_area_text: str | None = None,
    exponent: float = 0.6,
    conversion_factor1: float = 1.0,
    conversion_factor2: float = 1.0,
    factor_override: float | None = None,
    factor_formula_override: str | None = None,
    ratio: float = 1.0,
) -> int:
    prepare_workload_template_sheet(sheet)
    data_start, data_end, summary_row = find_workload_block(sheet)
    inserted_header_rows = 0
    data_start += inserted_header_rows
    data_end += inserted_header_rows
    summary_row += inserted_header_rows
    original_capacity = data_end - data_start + 1
    display_row_count = len(result.items) + sum(len(item.sub_items) for item in result.items)

    if display_row_count > original_capacity:
        extra = display_row_count - original_capacity
        sheet.insert_rows(summary_row, amount=extra)
        for row in range(summary_row, summary_row + extra):
            copy_row_style(sheet, data_end, row)
        summary_row += extra
        data_end += extra

    workload_title = sheet_title or strip_leading_pdf_number(result.pdf_path.stem)
    sheet["A1"] = f"<{workload_title} 직접인력 소요작업량 산정>"
    sheet["G2"] = None
    sheet["Q2"] = None

    adjusted_columns = ["I", "J", "K", "L", "M"]
    raw_columns = ["C", "D", "E", "F", "G"]

    result.amount_entries = []
    coefficient_rows = []
    inline_coefficients = bool(result.coefficients)
    workload_digits = result.workload_digits
    row = data_start
    for item in result.items:
        item_entry: dict[str, object] = {
            "label": item.label,
            "row": row,
            "has_values": bool(not item.sub_items and not item.display_only),
            "children": [],
        }
        result.amount_entries.append(item_entry)
        label_cell = sheet.cell(row=row, column=2)
        label_cell.value = item.label
        label_cell.alignment = copy.copy(label_cell.alignment)
        label_cell.alignment = Alignment(wrap_text=True, vertical="center")
        if item.sub_items or item.display_only:
            for column in list(range(3, 8)) + list(range(9, 14)) + [15]:
                sheet.cell(row=row, column=column).value = None
        else:
            for column_offset, value in enumerate(item.values, start=3):
                sheet.cell(row=row, column=column_offset).value = value
            for target_column, source_column, value in zip(adjusted_columns, raw_columns, item.values, strict=True):
                sheet[f"{target_column}{row}"] = None if value is None else f"=ROUND({source_column}{row}*O{row},{workload_digits})"
            if not inline_coefficients:
                sheet[f"O{row}"] = factor_formula(item.factor_symbol)
            else:
                coefficient_rows.append((row, item))
        row += 1

        for child in item.sub_items:
            child_entry: dict[str, object] = {
                "label": child.label,
                "row": row,
                "has_values": bool(not child.display_only),
                "children": [],
            }
            children = item_entry["children"]
            if isinstance(children, list):
                children.append(child_entry)
            detail_cell = sheet.cell(row=row, column=2)
            detail_cell.value = child.label
            detail_cell.alignment = copy.copy(detail_cell.alignment)
            detail_cell.alignment = Alignment(wrap_text=True, vertical="center")
            if child.display_only:
                for column in list(range(3, 8)) + list(range(9, 14)) + [15]:
                    sheet.cell(row=row, column=column).value = None
            else:
                for column_offset, value in enumerate(child.values, start=3):
                    sheet.cell(row=row, column=column_offset).value = value
                for target_column, source_column, value in zip(adjusted_columns, raw_columns, child.values, strict=True):
                    sheet[f"{target_column}{row}"] = None if value is None else f"=ROUND({source_column}{row}*O{row},{workload_digits})"
                if not inline_coefficients:
                    sheet[f"O{row}"] = factor_formula(child.factor_symbol)
                else:
                    coefficient_rows.append((row, child))
            row += 1

    for row in range(data_start + display_row_count, data_end + 1):
        for column in list(range(2, 8)) + list(range(9, 14)) + [15]:
            sheet.cell(row=row, column=column).value = None

    last_data_row = data_start + display_row_count - 1
    for column in ["C", "D", "E", "F", "G", "I", "J", "K", "L", "M"]:
        sheet[f"{column}{summary_row}"] = f"=SUM({column}{data_start}:{column}{last_data_row})"

    if inline_coefficients:
        for row in range(summary_row + 1, sheet.max_row + 1):
            sheet.cell(row, column=2).value = None
    apply_pdf_context_links(sheet, result, data_start, summary_row)
    delete_workload_first_column(sheet)
    if not inline_coefficients:
        write_workload_factor_inputs(
            sheet,
            area=area,
            area_text=area_text,
            base_area=base_area,
            base_area_text=base_area_text,
            exponent=exponent,
            conversion_factor1=conversion_factor1,
            conversion_factor2=conversion_factor2,
            ratio=ratio,
        )
    else:
        inputs = write_inline_workload_coefficients(sheet, result, coefficient_rows, data_start - 1)
    style_workload_sheet(sheet, data_start, summary_row, inserted_header_rows)
    if inline_coefficients:
        write_workload_coefficient_sources(sheet, result, inputs)
    return summary_row


def amount_entry_has_values(entry: dict[str, object]) -> bool:
    return bool(entry.get("has_values"))


def amount_entry_children(entry: dict[str, object]) -> list[dict[str, object]]:
    children = entry.get("children", [])
    return children if isinstance(children, list) else []


def amount_entry_row(entry: dict[str, object]) -> int:
    return int(entry.get("row", 0))


def amount_ref(workload_sheet_name: str, column: str, row: int) -> str:
    return f"={quote_sheet_ref(workload_sheet_name)}{column}{row}"


def amount_add_formula(rows: list[int]) -> str | int:
    if not rows:
        return 0
    return "=" + "+".join(f"H{row}" for row in rows)


def amount_sum_formula(rows: list[int]) -> str | int:
    if not rows:
        return 0
    if len(rows) > 1 and rows == list(range(rows[0], rows[-1] + 1)):
        return f"=SUM(H{rows[0]}:H{rows[-1]})"
    return amount_add_formula(rows)


def find_amount_blank_style_row(sheet) -> int:
    for row in range(16, sheet.max_row + 1):
        if all(sheet.cell(row=row, column=column).value is None for column in range(1, 14)):
            return row
    return 24


def clear_amount_row(sheet, row: int, max_column: int = 18) -> None:
    for column in range(1, max_column + 1):
        cell = sheet.cell(row=row, column=column)
        if isinstance(cell, MergedCell):
            continue
        cell.value = None


def prepare_amount_row(sheet, row: int, style_snapshot: dict[str, object], height: float = 18.0) -> None:
    apply_row_style_snapshot(sheet, row, style_snapshot)
    clear_amount_row(sheet, row)
    sheet.row_dimensions[row].height = height


def configure_amount_static_area(
    sheet,
    title: str,
    row_styles: dict[str, dict[str, object]],
    labor_rates: list[float | None] | None = None,
    labor_rate_year: int | None = None,
    labor_sector: str = "건설",
) -> None:
    for column, width in AMOUNT_COLUMN_WIDTHS.items():
        sheet.column_dimensions[column].width = width

    rate_values = [sheet.cell(row=row, column=16).value for row in range(5, 13)]
    if not any(value is not None for value in rate_values):
        rate_values = [sheet.cell(row=row, column=16).value for row in range(15, 23)]
    while len(rate_values) < len(AMOUNT_RATE_LABELS):
        rate_values.append(None)
    if labor_rates:
        for index, value in enumerate(labor_rates[: len(AMOUNT_RATE_LABELS)]):
            if value is not None:
                rate_values[index] = value
    for merged_range in list(sheet.merged_cells.ranges):
        if merged_range.min_row <= AMOUNT_FIRST_PAGE_APPLY_ROW + 1:
            sheet.unmerge_cells(str(merged_range))

    for row_index in range(1, AMOUNT_FIRST_PAGE_APPLY_ROW + 2):
        for column in range(1, 19):
            sheet.cell(row=row_index, column=column).value = None

    for merged_range in AMOUNT_TOP_MERGES:
        sheet.merge_cells(merged_range)
    for row_index in range(10, AMOUNT_FIRST_PAGE_APPLY_ROW + 1):
        merged_range = f"A{row_index}:B{row_index}"
        if merged_range not in [str(item) for item in sheet.merged_cells.ranges]:
            sheet.merge_cells(merged_range)

    for row_index in range(4, AMOUNT_FIRST_PAGE_APPLY_ROW + 1):
        sheet.row_dimensions[row_index].height = 24
    for row_index in range(11, AMOUNT_FIRST_PAGE_TOTAL_ROW):
        apply_row_style_snapshot(sheet, row_index, row_styles["static_blank"])
        clear_amount_row(sheet, row_index)
    apply_row_style_snapshot(sheet, AMOUNT_FIRST_PAGE_TOTAL_ROW, row_styles["static_total"])
    clear_amount_row(sheet, AMOUNT_FIRST_PAGE_TOTAL_ROW)
    apply_row_style_snapshot(sheet, AMOUNT_FIRST_PAGE_APPLY_ROW, row_styles["static_apply"])
    clear_amount_row(sheet, AMOUNT_FIRST_PAGE_APPLY_ROW)

    sheet["A1"] = title
    sheet["A5"] = f"  1. {title_without_leading_number(title)}"
    sheet["A2"] = "종   별"
    sheet["B2"] = "규 격"
    sheet["C2"] = "수  량"
    sheet["D2"] = "단위"
    sheet["E2"] = "총      계"
    sheet["G2"] = "노     무     비"
    sheet["I2"] = "재     료     비"
    sheet["K2"] = "경          비"
    sheet["M2"] = "비 고"
    for column in ["E", "G", "I", "K"]:
        sheet[f"{column}3"] = "단 가"
        sheet[f"{get_column_letter(column_index_from_string(column) + 1)}3"] = "금 액"

    sheet["A4"] = " 가. 직접인건비"
    sheet["A5"] = f"  1. {title_without_leading_number(title)}"
    sheet["C5"] = 1
    sheet["D5"] = "식"
    sheet["F5"] = "=H5"
    sheet["H5"] = f"=H{AMOUNT_DYNAMIC_START_ROW}"
    sheet["A6"] = "소   계"
    sheet["F6"] = "=H6"
    sheet["H6"] = "=SUM(H5:H5)"
    sheet["A8"] = " 나. 제경비"
    sheet["B8"] = "(직접인건비)x "
    sheet["D8"] = FEE_RULES["labor"]["overhead"]
    sheet["F8"] = "=ROUNDDOWN(F6*D8,0)"
    sheet["A9"] = " 다. 기술료"
    sheet["B9"] = "(직접인건비+제경비)x"
    sheet["D9"] = FEE_RULES["labor"]["technical"]
    sheet["F9"] = "=INT((F6+F8)*D9)"
    sheet["A10"] = "소   계"
    sheet["F10"] = "=F8+F9"
    total_row = AMOUNT_FIRST_PAGE_TOTAL_ROW
    apply_row = AMOUNT_FIRST_PAGE_APPLY_ROW
    sheet.cell(row=total_row, column=1).value = "합   계"
    sheet.cell(row=total_row, column=6).value = "=ROUNDDOWN(F6+F10,0)"
    sheet.cell(row=apply_row, column=1).value = "적   용"
    sheet.cell(row=apply_row, column=6).value = f'=ROUNDDOWN(F{total_row},{-FEE_RULES["labor"]["cutDigits"]})'
    apply_note_cell = sheet.cell(row=apply_row, column=13)
    apply_note_cell.value = "만단위절사"
    apply_note_cell.alignment = copy.copy(apply_note_cell.alignment)
    apply_note_cell.alignment = Alignment(
        horizontal=apply_note_cell.alignment.horizontal,
        vertical=apply_note_cell.alignment.vertical,
        text_rotation=apply_note_cell.alignment.text_rotation,
        wrap_text=apply_note_cell.alignment.wrap_text,
        shrink_to_fit=True,
        indent=apply_note_cell.alignment.indent,
    )

    rate_year = labor_rate_year if labor_rate_year is not None else 2026
    sheet["O3"] = f"■ 엔지니어링 노임단가({rate_year}년_{labor_sector})"
    sheet["O4"] = "구   분"
    sheet["P4"] = "노  무  비"
    sheet["Q4"] = "비   고"
    for offset, label in enumerate(AMOUNT_RATE_LABELS):
        row = 5 + offset
        sheet.cell(row=row, column=15).value = label
        sheet.cell(row=row, column=16).value = rate_values[offset] if offset < len(rate_values) else None
        sheet.cell(row=row, column=17).value = None

    for row in range(13, AMOUNT_FIRST_PAGE_APPLY_ROW + 1):
        for column in range(15, 18):
            sheet.cell(row=row, column=column).value = None




def amount_groups(entries: list[dict[str, object]]) -> list[dict[str, object]]:
    groups: list[dict[str, object]] = []
    for entry in entries:
        children = [child for child in amount_entry_children(entry) if amount_entry_has_values(child)]
        if children:
            groups.append({"parent": entry, "tasks": children})
        elif amount_entry_has_values(entry):
            groups.append({"parent": None, "tasks": [entry]})
    return groups


def write_amount_task_block(
    sheet,
    start_row: int,
    task: dict[str, object],
    workload_sheet_name: str,
    row_styles: dict[str, dict[str, object]],
) -> int:
    prepare_amount_row(sheet, start_row, row_styles["detail_task"], 18.0)
    workload_row = amount_entry_row(task)
    sheet.cell(row=start_row, column=1).value = amount_ref(workload_sheet_name, "A", workload_row)
    labor_rows = task.get("labor_rows", AMOUNT_LABOR_ROWS)
    labor_start = start_row + 1
    labor_end = start_row + len(labor_rows)
    sheet.cell(row=start_row, column=8).value = f"=SUM(H{labor_start}:H{labor_end})"

    for offset, (label, workload_column, rate_ref) in enumerate(labor_rows):
        row = labor_start + offset
        style_key = f"labor{min(offset, len(AMOUNT_LABOR_ROWS) - 1)}"
        prepare_amount_row(sheet, row, row_styles[style_key], 18.0)
        sheet.cell(row=row, column=1).value = label
        sheet.cell(row=row, column=3).value = amount_ref(workload_sheet_name, workload_column, workload_row)
        sheet.cell(row=row, column=4).value = task.get("unit", "인")
        sheet.cell(row=row, column=7).value = f"={rate_ref}"
        rounding = "ROUND" if "labor_rows" in task else "ROUNDDOWN"
        sheet.cell(row=row, column=8).value = f"={rounding}(G{row}*C{row},0)"
    return start_row


def amount_summary_row_count(groups: list[dict[str, object]]) -> int:
    count = 1
    for group in groups:
        parent = group.get("parent")
        tasks = group.get("tasks", [])
        if not isinstance(tasks, list):
            tasks = []
        count += len(tasks)
        if isinstance(parent, dict):
            count += 1
    return count


def rebuild_amount_dynamic_area(sheet, workload_sheet_name: str, entries: list[dict[str, object]], row_styles: dict[str, dict[str, object]]) -> int:
    groups = amount_groups(entries)
    summary_start = AMOUNT_DYNAMIC_START_ROW
    summary_count = amount_summary_row_count(groups)
    detail_start = max(AMOUNT_MIN_DETAIL_START_ROW, summary_start + summary_count)

    current_row = detail_start
    detail_top_rows: list[int] = []
    detail_rows: dict[int, int] = {}

    for group_index, group in enumerate(groups):
        if group_index > 0:
            prepare_amount_row(sheet, current_row, row_styles["blank"], 18.0)
            current_row += 1

        parent = group.get("parent")
        tasks = group.get("tasks", [])
        if not isinstance(tasks, list):
            tasks = []

        if isinstance(parent, dict):
            parent_row = current_row
            prepare_amount_row(sheet, parent_row, row_styles["detail_parent"], 18.0)
            detail_rows[amount_entry_row(parent)] = parent_row
            sheet.cell(row=parent_row, column=1).value = amount_ref(workload_sheet_name, "A", amount_entry_row(parent))
            current_row += 1
            child_total_rows: list[int] = []
            for task in tasks:
                if isinstance(task, dict):
                    task_row = write_amount_task_block(sheet, current_row, task, workload_sheet_name, row_styles)
                    detail_rows[amount_entry_row(task)] = task_row
                    child_total_rows.append(task_row)
                    current_row += 1 + len(task.get("labor_rows", AMOUNT_LABOR_ROWS))
            sheet.cell(row=parent_row, column=8).value = amount_add_formula(child_total_rows)
            detail_top_rows.append(parent_row)
        else:
            for task in tasks:
                if isinstance(task, dict):
                    task_row = write_amount_task_block(sheet, current_row, task, workload_sheet_name, row_styles)
                    detail_rows[amount_entry_row(task)] = task_row
                    detail_top_rows.append(task_row)
                    current_row += 1 + len(task.get("labor_rows", AMOUNT_LABOR_ROWS))

    prepare_amount_row(sheet, summary_start, row_styles["summary_overall"], 24.0)
    overall = sheet.cell(row=summary_start, column=1)
    overall.value = "=A5"
    alignment = copy.copy(overall.alignment)
    alignment.indent = COMPANY_FORMAT["amount"]["overallIndent"]
    overall.alignment = alignment
    summary_row = summary_start + 1
    summary_top_rows: list[int] = []

    for group in groups:
        parent = group.get("parent")
        tasks = group.get("tasks", [])
        if not isinstance(tasks, list):
            tasks = []

        if isinstance(parent, dict):
            parent_summary_row = summary_row
            prepare_amount_row(sheet, parent_summary_row, row_styles["summary_parent"], 18.0)
            detail_parent_row = detail_rows.get(amount_entry_row(parent))
            label = sheet.cell(row=parent_summary_row, column=1)
            label.value = f"=A{detail_parent_row}" if detail_parent_row else amount_ref(workload_sheet_name, "A", amount_entry_row(parent))
            alignment = copy.copy(label.alignment)
            alignment.indent = COMPANY_FORMAT["amount"]["groupIndent"]
            label.alignment = alignment
            summary_row += 1
            child_summary_rows: list[int] = []
            for task in tasks:
                if not isinstance(task, dict):
                    continue
                child_summary_row = summary_row
                prepare_amount_row(sheet, child_summary_row, row_styles["summary_child"], 18.0)
                detail_task_row = detail_rows.get(amount_entry_row(task))
                sheet.cell(row=child_summary_row, column=1).value = f"=A{detail_task_row}" if detail_task_row else amount_ref(workload_sheet_name, "A", amount_entry_row(task))
                sheet.cell(row=child_summary_row, column=6).value = f"=H{child_summary_row}"
                sheet.cell(row=child_summary_row, column=8).value = f"=H{detail_task_row}" if detail_task_row else 0
                child_summary_rows.append(child_summary_row)
                summary_row += 1
            sheet.cell(row=parent_summary_row, column=8).value = amount_sum_formula(child_summary_rows)
            summary_top_rows.append(parent_summary_row)
        else:
            for task in tasks:
                if not isinstance(task, dict):
                    continue
                task_summary_row = summary_row
                prepare_amount_row(sheet, task_summary_row, row_styles["summary_child"], 18.0)
                detail_task_row = detail_rows.get(amount_entry_row(task))
                sheet.cell(row=task_summary_row, column=1).value = f"=A{detail_task_row}" if detail_task_row else amount_ref(workload_sheet_name, "A", amount_entry_row(task))
                sheet.cell(row=task_summary_row, column=6).value = f"=H{task_summary_row}"
                sheet.cell(row=task_summary_row, column=8).value = f"=H{detail_task_row}" if detail_task_row else 0
                summary_top_rows.append(task_summary_row)
                summary_row += 1

    sheet.cell(row=summary_start, column=8).value = amount_add_formula(summary_top_rows)

    if summary_row == detail_start and groups:
        apply_solid_bottom(sheet, detail_start - 1, 1, 13)
        apply_solid_top(sheet, detail_start, 1, 13)
    for row in range(summary_row, detail_start):
        prepare_amount_row(sheet, row, row_styles["blank"], 18.0)

    for _ in range(1):
        prepare_amount_row(sheet, current_row, row_styles["blank"], 18.0)
        current_row += 1

    last_row = current_row - 1
    if sheet.max_row > last_row:
        sheet.delete_rows(last_row + 1, sheet.max_row - last_row)
    return last_row


def update_amount_sheet(
    sheet,
    old_workload_name: str,
    new_workload_name: str,
    summary_row: int,
    template_summary_row: int,
    title: str,
    result: ExtractResult,
    labor_rates: list[float | None] | None = None,
    labor_rate_year: int | None = None,
) -> None:
    _ = (old_workload_name, summary_row, template_summary_row)
    row_styles = {
                "static_blank": snapshot_row_style(sheet, 15 if sheet.max_row >= 15 else find_amount_blank_style_row(sheet)),
        "static_total": snapshot_row_style(sheet, 12 if sheet.max_row >= 12 else 15 if sheet.max_row >= 15 else find_amount_blank_style_row(sheet)),
        "static_apply": snapshot_row_style(sheet, 13 if sheet.max_row >= 13 else 15 if sheet.max_row >= 15 else find_amount_blank_style_row(sheet)),
        "summary_overall": snapshot_row_style(sheet, AMOUNT_DYNAMIC_START_ROW if sheet.max_row >= AMOUNT_DYNAMIC_START_ROW else 14 if sheet.max_row >= 14 else 4),
        "summary_parent": snapshot_row_style(sheet, AMOUNT_DYNAMIC_START_ROW + 1 if sheet.max_row >= AMOUNT_DYNAMIC_START_ROW + 1 else 15 if sheet.max_row >= 15 else 4),
        "summary_child": snapshot_row_style(sheet, AMOUNT_DYNAMIC_START_ROW + 2 if sheet.max_row >= AMOUNT_DYNAMIC_START_ROW + 2 else 16 if sheet.max_row >= 16 else 4),
        "detail_overall": snapshot_row_style(sheet, 44 if sheet.max_row >= 44 else 29 if sheet.max_row >= 29 else 15),
        "detail_parent": snapshot_row_style(sheet, 45 if sheet.max_row >= 45 else 30 if sheet.max_row >= 30 else 16),
        "detail_task": snapshot_row_style(sheet, 46 if sheet.max_row >= 46 else 31 if sheet.max_row >= 31 else 17),
        "labor0": snapshot_row_style(sheet, 47 if sheet.max_row >= 47 else 32 if sheet.max_row >= 32 else 18),
        "labor1": snapshot_row_style(sheet, 48 if sheet.max_row >= 48 else 33 if sheet.max_row >= 33 else 19),
        "labor2": snapshot_row_style(sheet, 49 if sheet.max_row >= 49 else 34 if sheet.max_row >= 34 else 20),
        "labor3": snapshot_row_style(sheet, 50 if sheet.max_row >= 50 else 35 if sheet.max_row >= 35 else 21),
        "labor4": snapshot_row_style(sheet, 51 if sheet.max_row >= 51 else 36 if sheet.max_row >= 36 else 22),
        "blank": snapshot_row_style(sheet, 43 if sheet.max_row >= 43 else 28 if sheet.max_row >= 28 else find_amount_blank_style_row(sheet)),
    }
    configure_amount_static_area(sheet, title, row_styles, labor_rates=labor_rates, labor_rate_year=labor_rate_year,
                                 labor_sector=result.labor_sector)
    last_row = rebuild_amount_dynamic_area(sheet, new_workload_name, result.amount_entries, row_styles)

    sheet.print_area = f"A1:M{last_row}"
    sheet.print_title_rows = "$2:$3"
    sheet.sheet_view.view = "pageBreakPreview"
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.paperSize = 9
    sheet.page_setup.scale = 90
    sheet.page_setup.fitToWidth = None
    sheet.page_setup.fitToHeight = None

    # Keep the estimate summary through the "적용" row on page 1;
    # all generated summary/detail rows begin on page 2.
    sheet.row_breaks = RowBreak()
    sheet.row_breaks.append(Break(id=AMOUNT_FIRST_PAGE_APPLY_ROW, man=True))
    apply_amount_print_borders(sheet, last_row)


def apply_company_format(workbook, optional_sources, final_sources):
    cover = workbook[COVER_SHEET]
    for first, last in (("A", "B"), ("C", "P")):
        cover.column_dimensions.group(first, last, outline_level=0)
        cover.column_dimensions[first].width = COMPANY_FORMAT["coverWidths"][first]

    classes = {"border": Border, "fill": PatternFill, "alignment": Alignment}
    for key, sources in (("roadEstimate", optional_sources), ("indemnity", final_sources)):
        for source in sources:
            sheet = workbook[source["sheet"]]
            for address, styles in COMPANY_FORMAT[key].items():
                for attribute, markup in styles.items():
                    setattr(sheet[address], attribute, classes[attribute].from_tree(fromstring(markup)))

    fonts = {}
    borders = {}
    for sheet in workbook:
        for cell in sheet._cells.values():
            if cell.value is None and not cell.has_style:
                continue
            font_id = cell._style.fontId if cell._style else 0
            if font_id not in fonts:
                font = copy.copy(cell.font)
                font.name = COMPANY_FORMAT["font"]
                font.scheme = None
                fonts[font_id] = font
            cell.font = fonts[font_id]
            if not sheet.title.endswith(("_금액", "_작업량")):
                continue
            border_id = cell._style.borderId
            if border_id not in borders:
                border = copy.copy(cell.border)
                for side in ("left", "right", "top", "bottom"):
                    edge = getattr(border, side)
                    if edge and edge.style == "thin" and edge.color and edge.color.type == "rgb" and edge.color.rgb == "00000000":
                        setattr(border, side, Side(style="thin", color="FF000000"))
                borders[border_id] = border
            cell.border = borders[border_id]


def configure_recalculation(workbook: openpyxl.Workbook) -> None:
    calculation = workbook.calculation
    calculation.calcMode = "auto"
    calculation.fullCalcOnLoad = True
    calculation.forceFullCalc = True


def copy_external_sheet(source, workbook: openpyxl.Workbook, title: str, index: int):
    if title in workbook.sheetnames:
        workbook.remove(workbook[title])

    target = workbook.create_sheet(title=title, index=index)
    for row in source.iter_rows():
        for source_cell in row:
            target_cell = target.cell(row=source_cell.row, column=source_cell.column)
            if not isinstance(source_cell, MergedCell):
                target_cell.value = source_cell.value
            copy_cell_style(source_cell, target_cell)

    for merged_range in source.merged_cells.ranges:
        target.merge_cells(str(merged_range))

    for key, dimension in source.column_dimensions.items():
        target_dimension = target.column_dimensions[key]
        target_dimension.width = dimension.width
        target_dimension.hidden = dimension.hidden
        target_dimension.outlineLevel = dimension.outlineLevel

    for row, dimension in source.row_dimensions.items():
        target_dimension = target.row_dimensions[row]
        target_dimension.height = dimension.height
        target_dimension.hidden = dimension.hidden
        target_dimension.outlineLevel = dimension.outlineLevel

    target.sheet_view.view = source.sheet_view.view
    target.page_setup.orientation = source.page_setup.orientation
    target.page_setup.paperSize = source.page_setup.paperSize
    target.page_setup.scale = source.page_setup.scale
    target.page_setup.fitToWidth = source.page_setup.fitToWidth
    target.page_setup.fitToHeight = source.page_setup.fitToHeight
    target.page_margins = copy.copy(source.page_margins)
    target.print_options = copy.copy(source.print_options)
    target.print_area = source.print_area
    target.freeze_panes = source.freeze_panes
    return target


def set_copied_print_area(source, target) -> None:
    if not source.print_area:
        return
    print_area = str(source.print_area)
    print_area = re.sub(r"^'([^']|'')+'!", "", print_area)
    target.print_area = print_area


def replace_sheet_references(sheet, sheet_name_map: dict[str, str]) -> None:
    for row in sheet.iter_rows():
        for cell in row:
            if not isinstance(cell.value, str) or not cell.value.startswith("="):
                continue
            formula = cell.value
            for old_name, new_name in sheet_name_map.items():
                formula = formula.replace(quote_sheet_ref(old_name), quote_sheet_ref(new_name))
                formula = formula.replace(f"{old_name}!", f"{new_name}!")
            cell.value = formula


def replace_external_summary_references(sheet) -> None:
    for row in sheet.iter_rows():
        for cell in row:
            if not isinstance(cell.value, str) or not cell.value.startswith("="):
                continue
            formula = cell.value
            formula = re.sub(r"'?\[[^\]]+\]0\.총괄'?!", quote_sheet_ref(SUMMARY_SHEET), formula)
            formula = formula.replace("'0.총괄'!", quote_sheet_ref(SUMMARY_SHEET))
            formula = formula.replace("0.총괄!", f"{SUMMARY_SHEET}!")
            cell.value = formula


def configure_road_interpolation(sheet, label: str, basic: bool, multiplier: float) -> None:
    road = FEE_RULES["road"]
    rule = road["basic" if basic else "detailed"]
    scale, exponent = rule["scale"], rule["exponent"]
    for row, (threshold, rate) in enumerate(zip(road["bounds"], rule["rates"], strict=True), 27):
        sheet[f"H{row}"] = f"{threshold // 100_000_000:,}억원 이하"
        sheet[f"L{row}"] = rate
        sheet[f"S{row}"] = threshold
    sheet.column_dimensions["S"].hidden = True
    sheet["H39"] = "5,000억원 초과"
    sheet["L39"] = f"{scale} × 공사비^{exponent}"

    thresholds = "$S$27:$S$38"
    bracket = f"MATCH(MAX(C4,$S$27),{thresholds},1)"
    sheet["C4"] = f'=ROUND(F4/{road["vatMultiplier"]},0)'
    sheet["C5"] = f"=IF(C4<=$S$27,$S$27,INDEX({thresholds},MIN(ROWS({thresholds}),{bracket}+1)))"
    sheet["C6"] = f"=INDEX({thresholds},{bracket})"
    sheet["C9"] = f"=INDEX($L$27:$L$38,MATCH(C6,{thresholds},0))"
    sheet["C10"] = f"=INDEX($L$27:$L$38,MATCH(C5,{thresholds},0))"
    sheet["J10"] = "=IF(C5=C6,0,J9/M9)"
    sheet["C8"] = f"=IF(C4>$S$38,ROUND({scale}*C4^{exponent},2),ROUNDDOWN(H10-J10,2))"
    sheet["B13"] = "설계 단계 적용배수"
    sheet["D13"] = None
    sheet["E13"] = multiplier
    sheet["H13"] = "=C8" if multiplier == 1 else "=ROUNDDOWN(C8*E13,2)"
    sheet["J13"] = f"(동시 발주: 실시설계 요율의 {multiplier}배)" if multiplier != 1 else f"({label} 도로 요율 적용)"
    sheet["E2"] = f"{label} (도로 분야 요율 적용)"
    sheet["H24"] = "가. 기본설계" if basic else "나. 실시설계"
    sheet["B22"] = "출처  산업통상부 고시 제2026-124호 · 제13조, 제19조, 별표 1"
    sheet["B22"].hyperlink = ROAD_DESIGN_STANDARD


def add_optional_template_sheets(
    workbook: openpyxl.Workbook,
    selected_template: str | None,
    next_index: int,
    construction_cost: str | None = None,
) -> list[dict[str, str]]:
    selected = normalize_text(selected_template)
    if not selected:
        return []
    if selected not in ROAD_DESIGN_OPTIONS:
        raise ValueError(f"지원하지 않는 추가 시트 양식입니다: {selected_template}")
    label, basic, multiplier = ROAD_DESIGN_OPTIONS[selected]
    if not OPTIONAL_SHEET_TEMPLATE.exists():
        raise FileNotFoundError(f"추가 시트 템플릿 파일이 없습니다: {OPTIONAL_SHEET_TEMPLATE}")

    template_workbook = openpyxl.load_workbook(OPTIONAL_SHEET_TEMPLATE, data_only=False)
    if len(template_workbook.sheetnames) < 2:
        raise ValueError("추가 시트 템플릿에는 최소 2개 시트가 필요합니다.")

    source_main = template_workbook[template_workbook.sheetnames[0]]
    source_interpolation = template_workbook[template_workbook.sheetnames[1]]
    main_title = make_optional_sheet_name(workbook, next_index, f"{label}(도로요율)")
    interpolation_title = make_optional_sheet_name(workbook, next_index, f"보간({label})", sub_index=1)

    main_sheet = copy_external_sheet(source_main, workbook, main_title, len(workbook.sheetnames))
    interpolation_sheet = copy_external_sheet(source_interpolation, workbook, interpolation_title, len(workbook.sheetnames))
    set_copied_print_area(source_main, main_sheet)
    set_copied_print_area(source_interpolation, interpolation_sheet)

    sheet_name_map = {
        source_main.title: main_title,
        source_interpolation.title: interpolation_title,
    }
    replace_sheet_references(main_sheet, sheet_name_map)
    replace_sheet_references(interpolation_sheet, sheet_name_map)
    main_sheet["A3"] = main_title
    road = FEE_RULES["road"]
    main_sheet["E7"] = f'=E5*(E6/100)+{road["feeAddition"]}'
    main_sheet["E16"] = f'=ROUNDDOWN(E7,{-road["cutDigits"]})'
    main_sheet["G16"] = "(10만 원 미만 절사)"
    configure_road_interpolation(interpolation_sheet, label, basic, multiplier)
    if construction_cost and construction_cost.strip():
        cost_text = construction_cost.strip()
        normalized_cost = cost_text.replace(",", "")
        try:
            interpolation_sheet["C16"] = (
                float(normalized_cost) if "." in normalized_cost else int(normalized_cost)
            )
        except ValueError:
            interpolation_sheet["C16"] = cost_text
    return [{"sheet": main_title, "title_cell": "A3", "amount_cell": "E16"}]


def add_final_template_sheets(workbook: openpyxl.Workbook, final_index: int) -> list[dict[str, str]]:
    if not FINAL_SHEET_TEMPLATE.exists():
        raise FileNotFoundError(f"마지막 시트 템플릿 파일이 없습니다: {FINAL_SHEET_TEMPLATE}")

    template_workbook = openpyxl.load_workbook(FINAL_SHEET_TEMPLATE, data_only=False)
    final_sources: list[dict[str, str]] = []
    for source_name in template_workbook.sheetnames:
        source_sheet = template_workbook[source_name]
        target_title = make_optional_sheet_name(workbook, final_index, strip_leading_pdf_number(source_sheet.title))
        target_sheet = copy_external_sheet(source_sheet, workbook, target_title, len(workbook.sheetnames))
        set_copied_print_area(source_sheet, target_sheet)
        replace_external_summary_references(target_sheet)
        if normalize_text(target_sheet["A3"].value):
            target_sheet["A3"] = f"{final_index:02d}.{strip_leading_pdf_number(str(target_sheet['A3'].value))}"
        final_sources.append({"sheet": target_title, "title_cell": "A3", "amount_cell": "E24"})
    return final_sources


INDEMNITY_BANDS = FEE_RULES["indemnityBands"]
INDEMNITY_TYPES = {
    "analysis": ("분석", 6, 30, 32, 49,
                 "https://www.g2b.go.kr/pn/pnp/pnpe/UntyAtchFile/downloadFile.do?bidPbancNo=R26BK01834354&bidPbancOrd=000&fileSeq=4&fileType=&prcmBsneSeCd=05#page=39"),
    "design": ("실시설계", 12, 40, 42, 57,
               "https://www.g2b.go.kr/pn/pnp/pnpe/UntyAtchFile/downloadFile.do?bidPbancNo=R26BK01882750&bidPbancOrd=000&fileSeq=4&fileType=&prcmBsneSeCd=05#page=8"),
}


def indemnity_number(value, lower, upper):
    return type(value) in (int, float) and lower <= value <= upper


def configure_indemnity_sheet(sheet, indemnity, source_count):
    groups = indemnity.get("groups", [])
    if len(groups) != source_count or any(group not in ("analysis", "design", "exclude") for group in groups):
        raise ValueError("손해배상공제 산정 구분을 확인해 주세요.")
    for key, (title, base, table, settings_row, detail, source_url) in INDEMNITY_TYPES.items():
        profile = indemnity["profile"][key]
        rates = profile["rates"]
        years, stage2 = profile["years"], profile["stage2"]
        if (len(rates) != len(INDEMNITY_BANDS) or any(
                len(pair) != 2 or any(not indemnity_number(rate, 0, 100) for rate in pair) for pair in rates)
                or not indemnity_number(years, 0.01, 100) or not indemnity_number(stage2, 0, 100)):
            raise ValueError(f"{title} 공제요율을 확인해 주세요.")
        settings = indemnity.get("settings", {}).get(key, {})
        days, quote = settings.get("days"), settings.get("quote")
        if ((days is not None and not indemnity_number(days, 0, 36500))
                or (quote is not None and not indemnity_number(quote, 0, 9_007_199_254_740_991))):
            raise ValueError(f"{title} 공제 담보기간 또는 공제조합 견적을 확인해 주세요.")

        summary = quote_sheet_ref(SUMMARY_SHEET)
        refs = [f"{summary}$G${index}" for index, group in enumerate(groups, 4) if group == key]
        sheet[f"E{base}"] = f'=SUM({",".join(refs)})' if refs else 0
        sheet[f"B{table}"] = "관람집회시설공사"
        sheet[f"N{table}"] = "사용자 수정" if indemnity.get("edited") else None
        sheet[f"M{table}"] = years
        sheet[f"B{table + 1}"] = f"2026년 나라장터 공개자료 · 관람집회시설공사 {title} 기준"
        sheet[f"B{table + 1}"].hyperlink = source_url
        sheet[f"B{settings_row}"] = "1단계 담보기간(일)"
        sheet[f"C{settings_row}"] = days
        sheet[f"D{settings_row}"] = "초과일수"
        sheet[f"E{settings_row}"] = f"=MAX(IF(ISNUMBER(C{settings_row}),C{settings_row},M{table}*365)-M{table}*365,0)"
        sheet[f"G{settings_row}"] = "2단계 요율(%)"
        sheet[f"H{settings_row}"] = stage2
        sheet[f"I{settings_row}"] = "50억원 초과 견적(원)"
        sheet[f"K{settings_row}"] = quote
        sheet[f"K{settings_row}"].number_format = "#,##0"
        sheet[f"B{table + 3}"] = "순용역금액은 부가세와 공제료를 제외한 금액입니다."
        sheet[f"B{table + 4}"] = "1단계는 금액 구간별로 계산하며 표준기간 초과일수에만 가산요율을 적용합니다."
        sheet[f"B{table + 5}"] = "2단계는 1단계 종료 후 1년의 담보이며 순용역금액 전체에 적용합니다."
        sheet[f"A{detail - 1}"] = f"{title} 1단계 공제료 구간별 산정"
        for column, heading in enumerate(("구간 상한(원)", "해당 구간 금액(원)", "기본요율(%)", "가산요율(%)", "1단계 공제료(원)"), 2):
            sheet.cell(detail, column, heading)
        lower = "0"
        for index, (upper, pair) in enumerate(zip(INDEMNITY_BANDS, rates, strict=True)):
            rate_column = 3 + index * 2
            row = detail + index + 1
            text = "5억원 이하" if index == 0 else f"{INDEMNITY_BANDS[index - 1] // 100_000_000}억 초과~{upper // 100_000_000}억원 이하"
            sheet.cell(table - 2, rate_column, text)
            for column, value in enumerate(pair, rate_column):
                sheet.cell(table, column, value).number_format = "0.000"
            sheet[f"B{row}"] = upper
            sheet[f"C{row}"] = f"=MAX(MIN($E${base},B{row})-{lower},0)"
            sheet[f"D{row}"] = f"={get_column_letter(rate_column)}{table}"
            sheet[f"E{row}"] = f"={get_column_letter(rate_column + 1)}{table}"
            sheet[f"F{row}"] = f"=C{row}*(D{row}+E{row}*$E${settings_row}/365)/100"
            for column in ("B", "C", "F"):
                sheet[f"{column}{row}"].number_format = "#,##0"
            lower = f"B{row}"
        sheet[f"H{base + 1}"] = "1단계 공제료"
        sheet[f"I{base + 1}"] = f"=IF(E{base}>{INDEMNITY_BANDS[-1]},\"\",SUM(F{detail + 1}:F{detail + len(rates)}))"
        sheet[f"H{base + 2}"] = "2단계 공제료"
        sheet[f"I{base + 2}"] = f"=IF(E{base}>{INDEMNITY_BANDS[-1]},\"\",E{base}*H{settings_row}/100)"
        for row in (base + 1, base + 2):
            sheet[f"I{row}"].number_format = "#,##0"
        sheet[f"H{base + 3}"] = f'=IF(E{base}>{INDEMNITY_BANDS[-1]},IF(ISNUMBER(K{settings_row}),"견적 반영","공제조합 견적 필요"),"")'
        sheet[f"E{base + 1}"] = f"=IF(E{base}=0,0,E{base + 2}/E{base}*100)"
        sheet[f"E{base + 1}"].number_format = "0.000"
        sheet[f"E{base + 2}"] = f"=IF(E{base}>{INDEMNITY_BANDS[-1]},IF(ISNUMBER(K{settings_row}),K{settings_row},NA()),SUM(I{base + 1}:I{base + 2}))"
    sheet["E24"] = "=SUM(E9,E15)"
    sheet["F24"] = "(원 단위)"
    sheet["B46"] = "순용역금액이 50억원을 넘으면 공제조합 견적을 입력합니다."
    sheet["B47"] = "공제 산출방법 및 견적 · 엔지니어링공제조합"
    sheet["B47"].hyperlink = "https://www.egic.co.kr/web/wgd/WGDMT10M01.html"
    analysis_detail = INDEMNITY_TYPES["analysis"][4]
    for row in range(analysis_detail - 1, analysis_detail + len(INDEMNITY_BANDS) + 1):
        sheet.row_dimensions[row].hidden = True
    sheet.print_area = f"A1:N{INDEMNITY_TYPES['design'][4] + len(INDEMNITY_BANDS)}"
    sheet.row_breaks.append(Break(id=25, man=True))


def configure_final_sheet_summary_formulas(
    workbook: openpyxl.Workbook,
    final_sources: list[dict[str, str]],
    summary_source_count: int,
    indemnity=None,
) -> None:
    detail_end = 4 + max(15, summary_source_count) - 1
    summary_ref = quote_sheet_ref(SUMMARY_SHEET)
    amount_range = f"{summary_ref}$G$4:$G${detail_end}"
    title_range = f"{summary_ref}$A$4:$A${detail_end}"

    non_design_formula = (
        f'=SUMIFS({amount_range},{title_range},"<>*설계*",'
        f'{title_range},"<>*손배*",{title_range},"<>*손해배상*")'
    )
    design_formula = (
        f'=SUMIFS({amount_range},{title_range},"*설계*",'
        f'{title_range},"<>*손배*",{title_range},"<>*손해배상*")'
    )
    for source in final_sources:
        sheet = workbook[source["sheet"]]
        if indemnity is not None:
            configure_indemnity_sheet(sheet, indemnity, summary_source_count - len(final_sources))
        else:
            sheet["E6"] = non_design_formula
            sheet["E12"] = design_formula


def clear_row_values(sheet, row: int, start_column: int, end_column: int) -> None:
    for column in range(start_column, end_column + 1):
        cell = sheet.cell(row=row, column=column)
        if not isinstance(cell, MergedCell):
            cell.value = None


def fill_missing_border_side(current_side, fallback_side):
    if current_side is not None and current_side.style is not None:
        return current_side
    return fallback_side


def apply_cover_blank_grid(sheet) -> None:
    sheet.print_area = "A2:P53"
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.paperSize = 9
    sheet.page_setup.scale = 74
    sheet.page_setup.fitToWidth = None
    sheet.page_setup.fitToHeight = None


def configure_summary_sheet(sheet, summary_sources: list[dict[str, str]]) -> int:
    detail_start = 4
    detail_capacity = max(15, len(summary_sources))
    extra_rows = detail_capacity - 15
    if extra_rows > 0:
        sheet.insert_rows(20, amount=extra_rows)
        for row in range(20, 20 + extra_rows):
            copy_row_style(sheet, 18, row)

    detail_end = detail_start + detail_capacity - 1
    subtotal_row = detail_end + 2
    vat_row = subtotal_row + 1
    total_row = subtotal_row + 3
    rounded_row = subtotal_row + 4

    for row in range(detail_start, detail_end + 1):
        clear_row_values(sheet, row, 1, 12)

    for offset, source in enumerate(summary_sources):
        row = detail_start + offset
        source_sheet = source["sheet"]
        title_cell = source.get("title_cell", "A1")
        amount_cell = source.get("amount_cell", f"F{AMOUNT_FIRST_PAGE_APPLY_ROW}")
        sheet.cell(row=row, column=1).value = f"={quote_sheet_ref(source_sheet)}{title_cell}"
        sheet.cell(row=row, column=3).value = 1
        sheet.cell(row=row, column=4).value = "식"
        sheet.cell(row=row, column=5).value = f"=G{row}+I{row}"
        sheet.cell(row=row, column=7).value = f"={quote_sheet_ref(source_sheet)}{amount_cell}"
        sheet.cell(row=row, column=8).value = f"=G{row}/E{subtotal_row}"
        sheet.cell(row=row, column=9).value = f"=G{row}*0.1"

    sheet.cell(row=subtotal_row, column=1).value = "소  계"
    sheet.cell(row=subtotal_row, column=5).value = f"=SUM(G{detail_start}:G{detail_end})"
    sheet.cell(row=vat_row, column=1).value = "부가가치세"
    sheet.cell(row=vat_row, column=5).value = f"=SUM(I{detail_start}:I{detail_end})"
    sheet.cell(row=total_row, column=1).value = "합  계"
    sheet.cell(row=total_row, column=5).value = f"=E{subtotal_row}+E{vat_row}"
    sheet.cell(row=rounded_row, column=4).value = "≒"
    sheet.cell(row=rounded_row, column=5).value = f"=ROUNDDOWN(E{total_row},-5)"
    sheet.cell(row=rounded_row, column=6).value = "(만단위이하 절사)"
    sheet.print_area = f"A1:L{rounded_row}"
    return rounded_row


def configure_cover_sheet(
    sheet,
    summary_sources: list[dict[str, str]],
    output_path: Path,
    area: float | None,
    rounded_row: int,
    service_name: str | None = None,
    project_location: str | None = None,
    project_area: str | None = None,
    base_year: str | None = None,
    client_name: str | None = None,
    project_period: str | None = None,
) -> None:
    sheet["K52"] = f"={quote_sheet_ref(SUMMARY_SHEET)}E{rounded_row}"
    sheet["B4"] = '=Q4&"년도"'
    sheet["Q9"] = service_name.strip() if service_name and service_name.strip() else output_path.stem
    if base_year and base_year.strip():
        sheet["Q4"] = base_year.strip()
    if client_name and client_name.strip():
        sheet["Q22"] = client_name.strip()
    if project_period and project_period.strip():
        sheet["Q50"] = project_period.strip()
    if project_location and project_location.strip():
        sheet["Q32"] = project_location.strip()
        if normalize_text(sheet["B33"].value) == '=" - 위 치 : "&Q33&" 일원"':
            sheet["B33"] = '="  - 위    치 : "&Q32&" 일원"'
    if project_area and project_area.strip():
        sheet["Q33"] = project_area.strip()
        sheet["B34"] = '="  - 면    적 : "&Q33&"㎡"'
    if area is not None:
        sheet["Q34"] = area
        sheet["B34"] = '=IF(ISNUMBER(Q34),"  - 면    적 : "&TEXT(Q34,IF(MOD(Q34,1)=0,"#,##0","#,##0.###"))&"㎡","")'

    for row in range(37, 49):
        sheet[f"Q{row}"] = None
    for offset, source in enumerate(summary_sources[:12]):
        row = 37 + offset
        title_formula = f"={quote_sheet_ref(source['sheet'])}{source.get('title_cell', 'A1')}"
        sheet[f"Q{row}"] = title_formula
    apply_cover_blank_grid(sheet)


def add_cover_summary_sheets(
    workbook: openpyxl.Workbook,
    summary_sources: list[dict[str, str]],
    output_path: Path,
    area: float | None,
    service_name: str | None = None,
    project_location: str | None = None,
    project_area: str | None = None,
    base_year: str | None = None,
    client_name: str | None = None,
    project_period: str | None = None,
) -> None:
    if not COVER_SUMMARY_TEMPLATE.exists():
        raise FileNotFoundError(f"갑지/총괄 템플릿 파일이 없습니다: {COVER_SUMMARY_TEMPLATE}")

    sample_workbook = openpyxl.load_workbook(COVER_SUMMARY_TEMPLATE, data_only=False)
    if COVER_TEMPLATE_SHEET not in sample_workbook.sheetnames or SUMMARY_TEMPLATE_SHEET not in sample_workbook.sheetnames:
        raise ValueError(f"갑지/총괄 템플릿에는 '{COVER_TEMPLATE_SHEET}', '{SUMMARY_TEMPLATE_SHEET}' 시트가 필요합니다.")

    cover_sheet = copy_external_sheet(sample_workbook[COVER_TEMPLATE_SHEET], workbook, COVER_SHEET, 0)
    summary_sheet = copy_external_sheet(sample_workbook[SUMMARY_TEMPLATE_SHEET], workbook, SUMMARY_SHEET, 1)
    rounded_row = configure_summary_sheet(summary_sheet, summary_sources)
    configure_cover_sheet(
        cover_sheet,
        summary_sources,
        output_path,
        area,
        rounded_row,
        service_name=service_name,
        project_location=project_location,
        project_area=project_area,
        base_year=base_year,
        client_name=client_name,
        project_period=project_period,
    )


def write_inline_workload_coefficients(sheet, result, coefficient_rows, heading_row):
    whole_section = result.coefficient_standard != "landscape"
    for row in (2, 3):
        for cell in sheet[row][:16]:
            cell.value = None
            cell.fill = PatternFill()
    sheet["A2"] = "환산·보정계수"
    sheet["A3"] = "적용값"
    sheet.cell(heading_row, 15, "개별 적용값")
    refs = {}
    inputs = []
    formulas = {}
    cover_area = f"={quote_sheet_ref(COVER_SHEET)}$Q$34"

    if result.coefficient_rule == "area":
        inputs = [
            ("사업대상지 면적 (㎡)", cover_area),
            ("기준면적 (㎡)", 5000),
            ("5,000㎡ 이하 승수", 0.7),
            ("5,000㎡ 초과 승수", 0.4),
        ]
        formulas["①"] = "=ROUND(($Q$2/$Q$3)^IF($Q$2<=$Q$3,$Q$4,$Q$5),1)"
    elif result.coefficient_rule == "bf":
        inputs = [("공원시설 면적 (㎡)", result.facility_area)]
        formulas["㉯"] = "=IF($Q$2<=900,0.8,IF($Q$2<=4000,1,IF($Q$2<=10000,1.2,IF($Q$2<=20000,1.4,IF($Q$2<=40000,1.6,1.8)))))"
    else:
        inputs = [
            (data["label"], cover_area if data["projectArea"] else data["value"])
            for data in result.coefficient_inputs
        ]
        formulas = {
            symbol: expression.replace("$L$", "$Q$")
            for symbol, data in result.coefficient_formulas.items()
            if (expression := data.get("expression"))
        }

    coefficient_columns = (*range(2, 14), *range(21, 29))
    for column, (symbol, value) in zip(coefficient_columns, result.coefficients.items()):
        group = "환산" if symbol[0] in "①②③④⑤⑥⑦⑧" else "보정"
        sheet.cell(2, column, "조사 ①" if symbol == "①(조사)" else f"{group} {symbol}")
        sheet.cell(3, column, formulas.get(symbol, value)).number_format = "0.0"
        refs[symbol] = f"${get_column_letter(column)}$3"
    sheet["N2"] = "적용비율"
    sheet["N3"] = result.application_ratio
    sheet["N3"].number_format = "0.0%"
    for row in (2, 3):
        for column in (1,14,*coefficient_columns[:len(refs)]):
            cell = sheet.cell(row, column)
            cell.alignment = Alignment(horizontal="center", vertical="center", shrink_to_fit=True)
    for row, item in coefficient_rows:
        symbols = item.factor_symbol.split()
        factors = [refs[key] for key in symbols]
        if whole_section or "①" in symbols:
            factors.append("$N$3")
        override = f"O{row}"
        product = "*".join(factors)
        sheet[f"N{row}"] = f'=IF({override}="",IF(COUNT({",".join(factors)})={len(factors)},{product},NA()),{override})'
        sheet[override].number_format = "0.####"
    return inputs


def write_workload_coefficient_sources(sheet, result, inputs):
    if inputs:
        sheet["P1"] = "산식 입력 기준"
        sheet["Q1"] = "적용값"
    for row, (label, value) in enumerate(inputs, 2):
        sheet.cell(row, 16, label).data_type = "s"
        sheet.cell(row, 17, value)
    for column, width in (("O", 14), ("P", 29), ("Q", 15), ("S", 19), ("T", 64)):
        sheet.column_dimensions[column].width = width
    landscape = result.coefficient_standard == "landscape"
    sources = [
        ("원본", result.pdf_path.stem),
        ("기준인원수", result.header_lines[0]),
    ]
    if result.coefficient_pages:
        sources.append(("계수 기준", "PDF " + ", ".join(map(str, result.coefficient_pages)) + "쪽"))
    sources.extend((symbol + " 산식", data["description"]) for symbol, data in result.coefficient_formulas.items())
    sources.extend(("원본 주석", note) for note in result.note_lines)
    for row, (label, text) in enumerate(sources, 2):
        sheet.cell(row, 19, label)
        sheet.cell(row, 20, text).data_type = "s"


def quantity_formula(expression, refs):
    if type(expression) in (float, int):
        if not math.isfinite(expression):
            raise ValueError("산식의 상수를 확인해 주세요.")
        return str(expression)
    if isinstance(expression, str):
        return refs[expression]
    operator, *args = expression
    args = [quantity_formula(arg,refs) for arg in args]
    if operator in ("+","-","*","/","^","<","<=","=") and len(args) == 2:
        return f"({args[0]}{operator}{args[1]})"
    if operator in ("min","max","if","log"):
        return f"{operator.upper()}({','.join(args)})"
    raise ValueError("지원하는 작업량 산식을 확인해 주세요.")


def quantity_field_value(field, refs):
    if field.get("area"):
        value = f"={quote_sheet_ref(COVER_SHEET)}$Q$34"
    elif field.get("expression") is not None:
        expression = quantity_formula(field["expression"],refs)
        if field.get("decimals") is not None:
            decimals = int(field["decimals"])
            expression = f"ROUND({expression},{decimals})"
        value = "=" + expression
    elif field.get("derived") == "survey-area":
        value = f'=ROUND(MAX(0.9,0.8+20000/{refs["area"]}),2)'
    elif field.get("derived") == "traffic-area":
        value = f'=ROUND((MAX({refs["area"]},30000)/100000)^0.6,{field["decimals"]})'
    elif field.get("derived") == "traffic-population":
        minimum, base, decimals = field["minimum"], field["base"], field["decimals"]
        value = f'=ROUND((MAX({refs["population"]},{minimum})/{base})^0.4,{decimals})'
    elif field.get("derived") == "evaluation-scope":
        value = f'=({refs["scope"]}/{refs["basis-scope"]})^0.4'
    elif field.get("derived") == "evaluation-project":
        value = f'=IF({refs["project-kind"]}=0,{refs["road-weight"]},{refs["project-kind"]})'
    elif field.get("derived") == "evaluation-mode":
        value = f'=IF({refs["assessment-mode"]}=2,1,{refs["assessment-mode"]})'
    else:
        value = field["value"]
    return value


def fill_quantity_sheet(sheet, result):
    plan = result.quantity_plan
    sheet["A1"] = result.pdf_path.stem
    sheet["A1"].data_type = "s"
    sheet.merge_cells("A1:G1")
    sheet["A2"] = "산출 합계"
    sheet["A3"] = f"원본 기준 {result.header_lines[0]}"
    sheet["I1"] = "산정 입력"
    sheet["J1"] = "적용값"
    refs, conditional_factors = {}, {}
    for row, field in enumerate(plan["fields"], 2):
        sheet.cell(row, 9, field["label"]).data_type = "s"
        value = quantity_field_value(field, refs)
        sheet.cell(row, 10, value).number_format = "#,##0.######"
        refs[field["key"]] = f"$J${row}"
        if field.get("when") == {"key": "assessment-mode", "value": 2}:
            conditional_factors[field["key"]] = f'IF({refs["assessment-mode"]}=2,$J${row},1)'
    for column, heading in enumerate(("업무", "노무·재료·장비", "단위", "기준량", "적용량", "단가 (원)", "금액 (원)"), 1):
        cell = sheet.cell(5, column, heading)
        cell.fill = copy.copy(WORKLOAD_CONTEXT_FILL)
        cell.alignment = Alignment(horizontal="center", vertical="center")
        set_font_style(cell,bold=True)
    for row, item in enumerate(plan["rows"], 6):
        unit = f'{item["unit"]}/{item["basisUnit"]}' if item.get("basisUnit") else item["unit"]
        for column, value in enumerate((item["label"],item["rateLabel"],unit),1):
            sheet.cell(row, column, value).data_type = "s"
        sheet[f"C{row}"].alignment = Alignment(wrap_text=True,vertical="center")
        sheet[f"D{row}"] = item["basis"]
        factors = [f"D{row}"]
        if item.get("quantity"):
            factors.append(refs[item["quantity"]])
        factors.extend(conditional_factors.get(key,refs[key]) for key in item.get("corrections", []))
        term = f'{"*".join(factors)}/{item.get("divisor", 1)}'
        for key in item.get("additions", []):
            term += "+" + refs[key]
        sheet[f"E{row}"] = f'=ROUND(({term})*{refs["ratio"]}/100,{plan.get("rounding", 6)})'
        sheet[f"F{row}"] = "=" + refs["rate-" + item["rateKey"]]
        sheet[f"G{row}"] = f"=ROUND(E{row}*F{row},0)"
        for column in "DE":
            sheet[f"{column}{row}"].number_format = "#,##0.######"
        for column in "FG":
            sheet[f"{column}{row}"].number_format = "#,##0"
        sheet[f"A{row}"].alignment = Alignment(wrap_text=True, vertical="center")
    end = 5 + len(plan["rows"])
    subtotal = end + 1
    sheet.cell(subtotal,1,"품셈 항목 합계")
    sheet[f"G{subtotal}"] = f"=SUM(G6:G{end})"
    last = subtotal
    if "overhead" in refs and "technical" in refs:
        sheet.cell(last+1,1,"제경비")
        sheet.cell(last+2,1,"기술료")
        sheet[f"G{last+1}"] = f'=ROUNDDOWN(G{subtotal}*{refs["overhead"]}/100,0)'
        sheet[f"G{last+2}"] = f'=ROUNDDOWN((G{subtotal}+G{last+1})*{refs["technical"]}/100,0)'
        last += 2
    if "direct-expenses" in refs:
        last += 1
        sheet.cell(last,1,"별도 직접경비")
        sheet[f"G{last}"] = f'=ROUND({refs["direct-expenses"]},0)'
    sheet["G2"] = f"=SUM(G{subtotal}:G{last})"
    for row in range(subtotal,last+1):
        sheet[f"G{row}"].number_format = "#,##0"
    sheet["G2"].number_format = "#,##0"
    for row, note in enumerate(result.note_lines, last + 1):
        sheet.cell(row,1,note).data_type = "s"
        sheet.merge_cells(start_row=row,start_column=1,end_row=row,end_column=7)
        sheet.cell(row,1).alignment = Alignment(wrap_text=True, vertical="center")
        sheet.row_dimensions[row].height = 32
    for column, width in zip("ABCDEFGHIJ",(43,21,10,13,13,15,16,3,38,15),strict=True):
        sheet.column_dimensions[column].width = width
    sheet.freeze_panes = "D6"
    sheet.print_title_rows = "5:5"
    sheet.print_area = f"A1:G{last + len(result.note_lines)}"
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.paperSize = sheet.PAPERSIZE_A4
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0


def quantity_company_input(ref, field):
    limits = [f"ISNUMBER({ref})", f'{ref}>={field.get("min", 0)}']
    if field.get("max") is not None:
        limits.append(f'{ref}<={field["max"]}')
    if field.get("integer"):
        limits.append(f"MOD({ref},1)=0")
    if field.get("choices"):
        choices = ",".join(f"{ref}={float(value)}" for value, _ in field["choices"])
        limits.append(f"OR({choices})")
    value = ref
    if field.get("decimals") is not None:
        value = f'ROUND({ref},{int(field["decimals"])})'
    return f'IF(AND({",".join(limits)}),{value},NA())'


def write_quantity_company_controls(sheet, result, start, ratio_ref, header_columns):
    refs = {"ratio": ratio_ref}
    for offset, (heading, width) in enumerate((
        ("산식 입력 기준", 39), ("입력값 / 산식값", 17), ("직접 입력 (선택)", 19),
        ("계산 기준값", 17), ("선택값 기준", 52),
    )):
        column = start + offset
        cell = sheet.cell(1, column, heading)
        cell.font = Font(name=COMPANY_FORMAT["font"], size=10, bold=True)
        cell.fill = copy.copy(WORKLOAD_CONTEXT_FILL)
        sheet.column_dimensions[get_column_letter(column)].width = width

    fields = [field for field in result.quantity_plan["fields"] if field["key"] != "ratio"]
    source_column, override_column, active_column = map(get_column_letter, range(start + 1, start + 4))
    for row, field in enumerate(fields, 2):
        key = field["key"]
        source = f"${source_column}${row}"
        override = f"${override_column}${row}"
        label = sheet.cell(row, start, field["label"])
        label.data_type = "s"
        calculated = field.get("expression") is not None or field.get("derived") is not None or field.get("area")
        value = quantity_field_value(field, refs)
        if field.get("hidden") and not calculated and not field.get("area"):
            value = None
        sheet.cell(row,start + 1).value = value

        if field.get("area"):
            cover_area = f"{quote_sheet_ref(COVER_SHEET)}$Q$34"
            linked = f"IF(AND(ISNUMBER({cover_area}),{cover_area}>0),{source},NA())"
            active = f'IF({override}="",{linked},{quantity_company_input(override,{"min":.000001})})'
            sheet.cell(row,start + 4,"갑지 Q34 사업면적 사용. 직접 입력값은 이 항목에 적용")
        elif calculated:
            typed = quantity_company_input(override,{"min":0})
            active = f'IF({override}="",{source},{typed})'
            sheet.cell(row,start + 4,"직접 입력 칸이 비어 있으면 산식값 적용")
        else:
            active = quantity_company_input(source,field)
            if choices := field.get("choices"):
                sheet.cell(row,start + 4,", ".join(f"{code}  {name}" for code,name in choices)).data_type = "s"

        if when := field.get("when"):
            controller = refs[when["key"]]
            alternatives = when.get("values", [when.get("value")])
            tests = ",".join(f"{controller}={float(choice)}" for choice in alternatives)
            fallback = field.get("otherwise", field.get("initial",0))
            active = f"IF(OR({tests}),{active},{float(fallback)})"
        sheet.cell(row,start + 3,"=" + active)
        current = f"${active_column}${row}"
        if key in header_columns:
            header_cell = sheet.cell(3, header_columns[key], "=" + current)
            refs[key] = f"${header_cell.column_letter}$3"
        else:
            refs[key] = current
        for column in range(start,start + 5):
            cell = sheet.cell(row,column)
            if column in (start + 1,start + 2,start + 3):
                cell.number_format = "#,##0.0#####"
            set_font_style(cell, size=10, color="295784" if (
                column == start + 2 and calculated or column == start + 1 and not calculated and not field.get("area")
            ) else None)

    source_pages = ", ".join(map(str,result.coefficient_pages))
    source_lines = [f"기준인원수 PDF {result.header_lines[0]}"]
    if source_pages:
        source_lines.append(f"환산·보정계수 PDF {source_pages}쪽")
    for row, line in enumerate(source_lines, len(fields) + 3):
        sheet.cell(row,start,line).data_type = "s"
    ratio_row = len(fields) + len(source_lines) + 3
    sheet.cell(ratio_row,start,"적용비율 (상단)")
    sheet.cell(ratio_row,start + 3,"=" + quantity_company_input(ratio_ref,{})).number_format = "0.0%"
    refs["ratio"] = f"${active_column}${ratio_row}"
    return refs


def quantity_task_key(row):
    return (
        row["label"], row.get("basisUnit"), row.get("quantity"), row.get("divisor",1),
        tuple(row.get("corrections", ())), tuple(row.get("additions", ())),
    )


def quantity_company_tasks(rows):
    for key, group in groupby(rows, key=quantity_task_key):
        grades = {}
        for row in group:
            if row["rateKey"] in grades:
                yield key, grades
                grades = {}
            grades[row["rateKey"]] = row["basis"]
        yield key, grades


def fill_quantity_company_workload(sheet, result):
    plan = result.quantity_plan
    grades = {row["rateKey"]:row for row in plan["rows"]}
    grades = sorted(grades.values(),key=lambda item:(item.get("rateIndex",99),item["rateLabel"]))
    grade_width = max(6,len(grades))
    raw_start, adjusted_start, remark = 2, 2 + grade_width, 2 + grade_width * 2
    remark_letter = get_column_letter(remark)
    ratio_ref = f"${remark_letter}$3"

    prepare_workload_template_sheet(sheet)
    data_start, _, original_total = find_workload_block(sheet)
    header_row = find_workload_header_row(sheet)
    delete_workload_first_column(sheet)
    division_style = sheet.cell(header_row,1)._style
    for merged in list(sheet.merged_cells.ranges):
        sheet.unmerge_cells(str(merged))
    # Keep the company's first and last grade borders when a seventh grade is present.
    before = [2,3,4,5,6,7] if grade_width == 6 else [2,*([3] * (grade_width - 2)),7]
    after = [column + 6 for column in before]
    template_columns = [1,*before,*after,14]
    def line_style(row):
        style = snapshot_row_style(sheet,row,max_column=14)
        style["cells"] = [style["cells"][column - 1] for column in template_columns]
        return style
    top_styles = [line_style(row) for row in range(1, data_start)]
    data_style, total_style = line_style(data_start), line_style(original_total)
    sheet.delete_rows(1,sheet.max_row)
    for row, style in enumerate(top_styles,1):
        apply_row_style_snapshot(sheet,row,style)

    sheet["A1"] = f"<{result.pdf_path.stem} 직접인력 소요작업량 산정>"
    sheet["A2"] = "환산·보정계수"
    sheet["A3"] = "적용값"
    for row in (2,3):
        for column in range(1,remark+1):
            sheet.cell(row,column).fill = PatternFill()
    sheet.cell(2,remark,"적용비율")
    sheet.cell(3,remark,next(field["value"] for field in plan["fields"] if field["key"] == "ratio") / 100)
    sheet.cell(3,remark).number_format = "0.0%"
    sheet.cell(header_row,1,"구분")._style = division_style
    sheet.cell(header_row,raw_start,"보 정 전")
    sheet.cell(header_row,adjusted_start,"보 정 후")
    sheet.cell(header_row,remark,"비   고")
    sheet.cell(header_row+1,remark,"보정계수")
    sheet.cell(header_row+1,remark+1,"개별 적용값")
    grade_columns = {}
    amount_rates = []
    for offset, grade in enumerate(grades):
        label = grade["rateLabel"]
        short_label = label.removesuffix("기술자")
        for column in (raw_start+offset,adjusted_start+offset):
            cell = sheet.cell(header_row+1,column,short_label)
            cell.alignment = Alignment(horizontal="center",vertical="center",shrink_to_fit=True)
        grade_columns[grade["rateKey"]] = (raw_start+offset,adjusted_start+offset)
        amount_rates.append((label,grade["rateKey"]))
    sheet.merge_cells(start_row=1,start_column=1,end_row=1,end_column=remark)
    sheet["A1"].alignment = Alignment(vertical="center",shrink_to_fit=True)
    sheet.merge_cells(start_row=header_row,start_column=1,end_row=header_row+1,end_column=1)
    for start in (raw_start,adjusted_start):
        sheet.merge_cells(start_row=header_row,start_column=start,end_row=header_row,end_column=start+grade_width-1)

    tasks = list(quantity_company_tasks(plan["rows"]))
    groups = []
    next_row = data_start
    for parent, group in groupby(tasks, key=lambda task:task[0][0].rpartition(" · ")[0]):
        if parent:
            groups.append((next_row,parent,[]))
            next_row += 1
        children = groups[-1][2] if parent else None
        for task in group:
            name = task[0][0].rpartition(" · ")[2]
            item = (next_row,name,task)
            if children is not None:
                children.append(item)
            else:
                groups.append(item)
            next_row += 1
    total_row = next_row
    last_note_row = total_row + len(result.note_lines)
    for row in range(data_start,total_row):
        apply_row_style_snapshot(sheet,row,data_style)
        sheet.row_dimensions[row].height = COMPANY_FORMAT["workload"]["detailRowHeight"]
    apply_row_style_snapshot(sheet,total_row,total_style)
    sheet.cell(total_row,1,"소 계")
    sheet.row_dimensions[total_row].height = 24

    applied_keys = {key for (_, _, quantity, _, corrections, additions), _ in tasks
                    for key in (quantity, *corrections, *additions)}
    controls_for_header = [
        field for field in plan["fields"] if (field.get("expression") is not None or field.get("derived")
        or field["key"].startswith(("alpha-","qty-")) or field["key"][:1] in "①②③④⑤⑥⑦⑧⑨⑩㉮㉯㉰㉱㉲")
        and field["key"] in applied_keys and not field.get("hidden")
    ]
    headers = dict(zip(range(2,remark),controls_for_header))
    refs = write_quantity_company_controls(sheet,result,remark+3,ratio_ref,
        {field["key"]:column for column,field in headers.items()})
    ratio_ref = refs["ratio"]
    amount_choices = {key:(label,f"$P${5+index}") for index,(label,key) in enumerate(amount_rates)}
    for column, field in headers.items():
        key = field["key"]
        alpha = re.fullmatch(r"alpha-(\d+(?:-\d+)?)",key)
        label = f"보정 α{alpha[1]}" if alpha else field["label"].removesuffix(" 보정계수").removesuffix(" 환산계수")
        text = sheet.cell(2,column,label)
        text.alignment = Alignment(horizontal="center",vertical="center",wrap_text=True)
        set_font_style(text,color="000000")
        value = sheet.cell(3,column)
        value.alignment = Alignment(horizontal="center",vertical="center",shrink_to_fit=True)
        value.number_format = "0.0#####"
    sheet.row_dimensions[2].height = max(sheet.row_dimensions[2].height or 0, 52)

    def write_task(row, name, data):
        (_, basis_unit, quantity, divisor, corrections, additions), grade_amounts = data
        if basis_unit:
            name += f" ({basis_unit})"
        label = sheet.cell(row,1,name)
        label.data_type = "s"
        label.alignment = Alignment(wrap_text=True,vertical="center")
        if len(name) > 26:
            sheet.row_dimensions[row].height = max(sheet.row_dimensions[row].height or 0, 15 * math.ceil(len(name) / 24))
        multipliers = [refs[key] for key in ((quantity,) if quantity else ()) + corrections]
        term = "*".join(multipliers) or "1"
        if divisor != 1:
            term = f"({term})/{divisor}"
        override = sheet.cell(row,remark+1)
        override.number_format = "0.0#####"
        set_font_style(override,color="295784")
        factor = sheet.cell(row,remark,f'=IF({override.coordinate}="",({term})*{ratio_ref},{quantity_company_input(override.coordinate,{})})')
        factor.number_format = "0.0#####"
        factor.alignment = Alignment(horizontal="right",vertical="center",shrink_to_fit=True)
        set_font_style(factor,bold=True,color="FF0000")
        additional = "+(" + "+".join(refs[key] for key in additions) + f")*{ratio_ref}" if additions else ""
        labor_rows = []
        for grade_key, (raw,adjusted) in grade_columns.items():
            if grade_key not in grade_amounts:
                continue
            raw_cell = sheet.cell(row,raw,grade_amounts[grade_key])
            out_cell = sheet.cell(row,adjusted,f'=ROUND({raw_cell.coordinate}*{factor.coordinate}{additional},{plan["rounding"]})')
            for cell in (raw_cell,out_cell):
                cell.alignment = Alignment(horizontal="right",vertical="center",shrink_to_fit=True)
                cell.number_format = "0.0#####"
            rate_label,rate_address = amount_choices[grade_key]
            labor_rows.append((rate_label,out_cell.column_letter,rate_address))
        return {"label":name, "row":row, "has_values":True, "children":[], "labor_rows":labor_rows,"unit":"인·일"}

    result.amount_entries = []
    for row,name,data in groups:
        if isinstance(data,list):
            cell = sheet.cell(row,1,name)
            cell.data_type = "s"
            cell.alignment = Alignment(wrap_text=True,vertical="center")
            set_font_style(cell,bold=True)
            apply_solid_top(sheet,row,1,remark)
            if len(name) > 26:
                sheet.row_dimensions[row].height = max(sheet.row_dimensions[row].height or 0, 15 * math.ceil(len(name) / 24))
            result.amount_entries.append({"label":name,"row":row,"has_values":False,
                "children":[write_task(*item) for item in data]})
        else:
            result.amount_entries.append(write_task(row,name,data))

    for column in range(2,remark):
        letter = get_column_letter(column)
        cell = sheet.cell(total_row,column,f"=SUM({letter}{data_start}:{letter}{total_row - 1})")
        cell.number_format = "0.0#####"
        cell.alignment = Alignment(horizontal="right",vertical="center",shrink_to_fit=True)
    for row,note in enumerate(result.note_lines,total_row+1):
        sheet.merge_cells(start_row=row,start_column=1,end_row=row,end_column=remark)
        cell = sheet.cell(row,1,note)
        cell.data_type = "s"
        cell.alignment = Alignment(wrap_text=True,vertical="center")
        sheet.row_dimensions[row].height = max(WORKLOAD_NOTE_HEIGHT, 14 * math.ceil(len(note) / 89))

    apply_solid_bottom(sheet,header_row+1,1,remark)
    apply_solid_vertical(sheet,header_row, total_row, adjusted_start-1, adjusted_start)
    apply_solid_vertical(sheet,header_row, total_row, remark-1, remark)
    apply_workload_print_borders(sheet,1,last_note_row,1,remark)
    sheet.column_dimensions["A"].width = WORKLOAD_COLUMN_WIDTHS["A"]
    for column in range(2,remark):
        sheet.column_dimensions[get_column_letter(column)].width = WORKLOAD_COLUMN_WIDTHS["B"] + 0.75
    sheet.column_dimensions[remark_letter].width = 12
    sheet.column_dimensions[get_column_letter(remark+1)].width = 13
    sheet.column_dimensions[get_column_letter(remark+2)].width = 3
    sheet.print_area = f"A1:{remark_letter}{last_note_row}"
    sheet.print_title_rows = f"{header_row}:{header_row+1}"
    sheet.freeze_panes = f"B{data_start}"
    sheet.sheet_view.view = "pageBreakPreview"
    sheet.sheet_view.zoomScale = 100
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.paperSize = sheet.PAPERSIZE_A4
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    return total_row, refs, amount_rates


def configure_quantity_company_amount(sheet, workload_name, refs, amount_rates):
    work = quote_sheet_ref(workload_name)
    sheet["A5"].alignment = Alignment(wrap_text=True,vertical="center")
    sheet.row_dimensions[5].height = 34
    for offset in range(len(AMOUNT_RATE_LABELS)):
        row = offset + 5
        if offset < len(amount_rates):
            label,key = amount_rates[offset]
            sheet[f"O{row}"] = label
            sheet[f"P{row}"] = "=" + work + refs["rate-" + key]
        else:
            sheet[f"O{row}"] = sheet[f"P{row}"] = None
    for target,key in (("D8","overhead"),("D9","technical")):
        sheet[target] = f"={work}{refs[key]}/100" if key in refs else 0
    sheet["A11"] = " 라. 별도 직접경비"
    sheet["C11"] = 1
    sheet["D11"] = "식"
    sheet["L11"] = f'=ROUND({work}{refs["direct-expenses"]},0)' if "direct-expenses" in refs else 0
    sheet["F11"] = "=L11"
    for address in ("F11","L11"):
        sheet[address].number_format = "#,##0"
    sheet[f"F{AMOUNT_FIRST_PAGE_TOTAL_ROW}"] = "=SUM(F6,F10,F11)"
    sheet[f"F{AMOUNT_FIRST_PAGE_APPLY_ROW}"] = f"=F{AMOUNT_FIRST_PAGE_TOTAL_ROW}"
    sheet[f"M{AMOUNT_FIRST_PAGE_APPLY_ROW}"] = "원 단위"


def build_workbook(
    template_path: Path,
    pdf_paths: Iterable[Path],
    output_path: Path,
    area: float | None = None,
    area_text: str | None = None,
    base_area: float | None = 100000,
    base_area_text: str | None = None,
    exponent: float = 0.6,
    conversion_factor1: float = 1.0,
    conversion_factor2: float = 1.0,
    factor_override: float | None = None,
    factor_formula_override: str | None = None,
    ratio: float = 1.0,
    labor_rates: list[float | None] | None = None,
    labor_rate_year: int | None = None,
    keep_templates: bool = False,
    service_name: str | None = None,
    project_location: str | None = None,
    project_area: str | None = None,
    base_year: str | None = None,
    client_name: str | None = None,
    project_period: str | None = None,
    optional_sheet_template: str | None = None,
    indemnity: dict | None = None,
    construction_cost: str | None = None,
    progress_file: Path | None = None,
    progress=None,
    source_pages: dict[Path | str, list[int]] | None = None,
    source_results: dict[Path | str, ExtractResult] | None = None,
) -> list[ExtractResult]:
    def report(percent, message):
        if progress is not None:
            progress(percent, message)
        else:
            write_progress(progress_file, percent, message)

    pdf_paths = [Path(path) for path in pdf_paths]
    source_pages = source_pages or {}
    source_results = source_results or {}
    report(2, "변환 준비 중")
    if not pdf_paths:
        raise ValueError("변환할 PDF 파일을 선택해야 합니다.")
    if not template_path.exists():
        raise FileNotFoundError(f"템플릿 엑셀 파일이 없습니다: {template_path}")
    for pdf_path in pdf_paths:
        if not pdf_path.exists() and pdf_path not in source_results and pdf_path.name not in source_results:
            raise FileNotFoundError(f"PDF 파일이 없습니다: {pdf_path}")

    workbook = openpyxl.load_workbook(template_path)
    clear_personal_workbook_properties(workbook)
    if AMOUNT_TEMPLATE_SHEET not in workbook.sheetnames or WORKLOAD_TEMPLATE_SHEET not in workbook.sheetnames:
        raise ValueError(
            f"템플릿에는 '{AMOUNT_TEMPLATE_SHEET}', '{WORKLOAD_TEMPLATE_SHEET}' 시트가 필요합니다."
        )

    amount_template = workbook[AMOUNT_TEMPLATE_SHEET]
    workload_template = workbook[WORKLOAD_TEMPLATE_SHEET]
    _, _, template_summary_row = find_workload_block(workload_template)

    results: list[ExtractResult] = []
    amount_sheet_names: list[str] = []
    summary_sources: list[dict[str, str]] = []
    pdf_count = len(pdf_paths)
    for pdf_index, pdf_path in enumerate(pdf_paths):
        result = source_results.get(pdf_path, source_results.get(pdf_path.name))
        report(
            8 + round((pdf_index / pdf_count) * 62),
            f"{'기준인원수 반영 중' if result else 'PDF 분석 중'} ({pdf_index + 1}/{pdf_count}): {pdf_path.name}",
        )
        if result is None:
            pages = source_pages.get(pdf_path, source_pages.get(pdf_path.name))
            result = extract_pdf(pdf_path, pages) if pages is not None else extract_pdf(pdf_path)
        results.append(result)
        display_title = pdf_path.stem if result.quantity_plan else strip_leading_pdf_number(pdf_path.stem)
        base = sanitize_sheet_base(display_title)
        sheet_index = 1 + pdf_index

        amount_name = make_numbered_sheet_name(workbook, sheet_index, base, "_금액")
        workload_name = make_numbered_sheet_name(workbook, sheet_index, base, "_작업량")

        if result.quantity_plan and not result.quantity_company_format:
            fill_quantity_sheet(workbook.create_sheet(amount_name), result)
            summary_sources.append({"sheet": amount_name, "title_cell": "A1", "amount_cell": "G2"})
            continue

        amount_sheet = workbook.copy_worksheet(amount_template)
        amount_sheet.title = amount_name
        amount_sheet_names.append(amount_name)
        summary_sources.append(
            {
                "sheet": amount_name,
                "title_cell": "A1",
                "amount_cell": f"F{AMOUNT_FIRST_PAGE_APPLY_ROW}",
            }
        )
        workload_sheet = workbook.copy_worksheet(workload_template)
        workload_sheet.title = workload_name

        if result.quantity_company_format:
            summary_row, quantity_refs, quantity_rates = fill_quantity_company_workload(workload_sheet, result)
        else:
            summary_row = fill_workload_sheet(
                workload_sheet,
                result,
                area,
                sheet_title=workload_name,
                area_text=area_text,
                base_area=base_area,
                base_area_text=base_area_text,
                exponent=exponent,
                conversion_factor1=conversion_factor1,
                conversion_factor2=conversion_factor2,
                factor_override=factor_override,
                factor_formula_override=factor_formula_override,
                ratio=ratio,
            )
        update_amount_sheet(
            amount_sheet,
            old_workload_name=WORKLOAD_TEMPLATE_SHEET,
            new_workload_name=workload_name,
            summary_row=summary_row,
            template_summary_row=template_summary_row,
            title=amount_display_title(amount_name),
            result=result,
            labor_rates=result.labor_rates if result.labor_rates is not None else labor_rates,
            labor_rate_year=result.labor_rate_year or labor_rate_year,
        )
        if result.quantity_company_format:
            configure_quantity_company_amount(amount_sheet, workload_name, quantity_refs, quantity_rates)
        report(
            8 + round(((pdf_index + 1) / pdf_count) * 62),
            f"엑셀 시트 작성 중 ({pdf_index + 1}/{pdf_count}): {pdf_path.name}",
        )

    if not keep_templates:
        workbook.remove(amount_template)
        workbook.remove(workload_template)

    optional_sheet_index = len(pdf_paths) + 1
    report(74, "선택 양식 반영 중")
    optional_sources = add_optional_template_sheets(
        workbook,
        optional_sheet_template,
        optional_sheet_index,
        construction_cost=construction_cost,
    )
    summary_sources.extend(optional_sources)
    final_sheet_index = optional_sheet_index + (1 if optional_sources else 0)
    report(82, "마지막 시트 양식 반영 중")
    final_sources = add_final_template_sheets(workbook, final_sheet_index)
    summary_sources.extend(final_sources)
    configure_final_sheet_summary_formulas(workbook, final_sources, len(summary_sources), indemnity)
    report(88, "갑지와 총괄 시트 작성 중")
    add_cover_summary_sheets(
        workbook,
        summary_sources,
        output_path,
        area,
        service_name=service_name,
        project_location=project_location,
        project_area=project_area,
        base_year=base_year,
        client_name=client_name,
        project_period=project_period,
    )
    apply_company_format(workbook, optional_sources, final_sources)
    configure_recalculation(workbook)
    clear_personal_workbook_properties(workbook)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    report(96, "엑셀 파일 저장 중")
    workbook.save(output_path)
    report(100, "변환 완료")
    return results
