import re

from converter import normalize_text


NUMBER = re.compile(r"(?:\d[\d,]*(?:\.\d+)?)")
CONVERSION = "①②③④⑤⑥⑦⑧"
CORRECTION = "㉮㉯㉰㉱㉲㉳㉴㉵"
MARKS = {"●", "○", "◯"}
FACTOR_HEADING = re.compile(r"^[마바사]\s*\.\s*(?:환산계수|보정계수)")
FOOTER = re.compile(r"-\s*(\d+)\s*-")


def compact(text):
    return re.sub(r"\s+", "", text).casefold()


def page_lines(text):
    return [line.strip() for line in text.splitlines() if line.strip()]


def basis_tables(page):
    for table in page.extract_tables():
        if table and "기준인원수" in compact(" ".join(cell or "" for cell in table[0])) and len(table[0]) >= 8:
            yield table


def parse_rows(table, code):
    unit_column = next(i for i, value in enumerate(table[0]) if compact(value or "") == "단위")
    factor_column = unit_column + 6
    correction_columns = [
        next(symbol for row in table[1:3] if column < len(row) and (symbol := row[column] or "") and symbol in CORRECTION)
        for column in range(factor_column + 1, len(table[0]))
    ]
    # Some originals split the task heading and subtask across two columns.
    parent_label = ""
    for cells in table[1:]:
        unit = cells[unit_column] or ""
        factor = cells[factor_column] or ""
        label = normalize_text(cells[0])
        detail = normalize_text(cells[1]) if unit_column == 2 else ""
        if label:
            parent_label = label
        if detail:
            label = detail if re.match(r"^\d+\.\d+", detail) else f"{parent_label} {detail}"
        if not label:
            continue
        values = cells[unit_column + 1:factor_column]
        if not any(re.search(r"\d", value or "") for value in values):
            yield {"label": label, "unit": "", "values": []}
            continue
        if not unit and not factor and all(not value or value == "0.0" for value in values):
            yield {"label": label, "unit": "", "values": [],
                   "referenceValues": [float(value) if value else None for value in values]}
            continue
        if not unit or not factor or not all(char in CONVERSION for char in re.sub(r"[\s,]", "", factor)):
            raise ValueError(f"{code} {label}: 기준 단위 또는 환산계수 셀 확인 필요")
        adjustments = []
        for symbol, mark in zip(correction_columns, cells[factor_column + 1:], strict=True):
            if mark and mark.strip() not in MARKS:
                raise ValueError(f"{code} {label}: 보정계수 기호 {mark!r} 확인 필요")
            if mark:
                adjustments.append(symbol)

        # 12-3 prints separate population- and area-based values in the same cells.
        units = unit.splitlines()
        separate = len(units) > 1
        if separate and code != "12-3":
            raise ValueError(f"{code} {label}: 복수 단위 확인 필요")
        amounts = [value.splitlines() if separate and value else [value] * len(units) for value in values]
        factors = factor.splitlines() if separate else [factor]
        for index, (basis_unit, symbols) in enumerate(zip(units, factors, strict=True)):
            numbers = []
            alternative = None
            for column, variants in enumerate(amounts):
                raw = normalize_text(variants[index])
                if raw.startswith("(") and raw.endswith(")"):
                    alternative = (column, float(raw[1:-1]))
                    numbers.append(None)
                elif raw and NUMBER.fullmatch(raw):
                    numbers.append(float(raw.replace(",", "")))
                elif not raw or raw in {"-", "–"}:
                    numbers.append(None)
                else:
                    raise ValueError(f"{code} {label}: 기준인원수 값 {raw!r} 확인 필요")
            row = {"label": label, "unit": basis_unit, "values": numbers,
                   "factor": ", ".join(char for char in symbols if char in CONVERSION)}
            if adjustments:
                row["adjustments"] = adjustments
            if alternative:
                source_grade = 2 if code == "6-1" else 1
                grade, amount = alternative
                if code not in {"6-1", "12-4"} or grade != 0 or numbers[source_grade] != amount:
                    raise ValueError(f"{code} {label}: 대체 기술등급 확인 필요")
                row["alternative"] = source_grade
            yield row


def notes_from(lines):
    start = next((i for i, line in enumerate(lines) if re.match(r"^주\s*1\)", line)), len(lines))
    notes = []
    for line in lines[start:]:
        if FOOTER.fullmatch(line) or FACTOR_HEADING.match(line):
            break
        if notes and not re.match(r"^(?:주\s*)?\d+\)", line):
            notes[-1] += " " + line
        else:
            notes.append(line)
    return notes


def reference_lines(lines):
    start = next((i for i, line in enumerate(lines) if FACTOR_HEADING.match(line)), 1)
    result = []
    for line in lines[start:]:
        if FOOTER.fullmatch(line):
            break
        text = re.sub(r"[\ue000-\uf8ff]+", "", line).strip()
        if re.search(r"[가-힣0-9①-⑧㉮-㉱]", text):
            result.append(text)
    return result


def coefficient_fields(rows, lines):
    symbols = {symbol for row in rows if row["values"]
               for symbol in row["factor"] if symbol in CONVERSION}
    corrections = {symbol for row in rows for symbol in row.get("adjustments", [])}
    fields = []
    for symbol in sorted(symbols):
        field = {"symbol": symbol, "label": "환산계수"}
        matches = [line for line in lines if line.startswith(symbol)]
        # Only an explicit fixed factor with no competing definition can default to 1.
        if matches and all(re.fullmatch(rf"{symbol}\s*식\s*[∙•]\s*1\.0+(?:\s+반올림)?", line) for line in matches):
            if all(row["unit"] == "식" for row in rows if symbol in row.get("factor", "")):
                field["default"] = 1
        fields.append(field)
    fields.extend({"symbol": symbol, "label": "보정계수"} for symbol in sorted(corrections))
    return fields
