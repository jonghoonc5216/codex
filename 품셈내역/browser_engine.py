import hashlib
import json
import math
import re
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

TEMPLATE_HASHES = {
    "cover_summary_template.xlsx": "6b0a27caa6c8f04f2c420d38c76e5c6c6c49574e1ccf4a750e597f5e27cc860b",
    "final_sheet_template.xlsx": "87f1243b6562d53604782ad41d927814f663808a2de7979fd5c8ca93ea0439f6",
    "optional_sheet_templates.xlsx": "0963c00e82617f1f222d7a21012dc7a0e6f8a2ffed285b2d9b7e7dfeeb1426c6",
    "template.xlsx": "7b975d997feaf7c5e86c3b3c8f5faecc4f5ca813cd8005b30304e4a70e660af6",
}
BUILT_IN_TEMPLATE_HASH = "2db4f58bd589a1675ae8fb131e43d692d7ebcbc76549699b4984fd3e90b2256b"
STANDARD_TITLES = {
    "landscape": "조경설계", "national": "국토계획", "disaster": "재해", "traffic": "교통", "traffic-evaluation": "교통",
    "environment-small": "환경", "environment-impact": "환경", "environment-strategic": "환경",
    "survey": "측량", "geotechnical": "토질",
}


def unpack_templates(source, folder, *, built_in=False):
    try:
        if built_in and hashlib.sha256(Path(source).read_bytes()).hexdigest() != BUILT_IN_TEMPLATE_HASH:
            raise ValueError
        with ZipFile(source) as archive:
            entries = archive.infolist()
            if len(entries) != len(TEMPLATE_HASHES) or {f.filename for f in entries} != TEMPLATE_HASHES.keys():
                raise ValueError
            for entry in entries:
                if entry.file_size > 2_000_000:
                    raise ValueError
                data = archive.read(entry)
                if not built_in and hashlib.sha256(data).hexdigest() != TEMPLATE_HASHES[entry.filename]:
                    raise ValueError
                (folder / entry.filename).write_bytes(data)
    except (ValueError, BadZipFile, OSError, RuntimeError) as exc:
        if built_in:
            raise ValueError("내장 엑셀 양식을 확인하지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.") from exc
        raise ValueError("공식 v1.3.0 웹용 양식 ZIP을 선택해 주세요. 압축을 풀거나 내용물을 수정하면 사용할 수 없습니다.") from exc


def inspect_catalog(progress, standard="landscape", baseline_json="{}"):
    try:
        baseline = json.loads(baseline_json)
        if baseline.get("pdfHash") == hashlib.sha256(Path("/manual.pdf").read_bytes()).hexdigest():
            return baseline_json
        if standard == "national":
            from national_catalog import national_catalog as build
        elif standard.startswith("environment-") or standard in ("traffic", "traffic-evaluation"):
            if standard.startswith("environment-"):
                from field_catalog import pdf_catalog
                result = pdf_catalog("/manual.pdf", standard, progress)
            else:
                from traffic_catalog import evaluation_catalog, traffic_catalog
                build_traffic = traffic_catalog if standard == "traffic" else evaluation_catalog
                result = build_traffic("/manual.pdf", progress)
            expected = {row["code"] for row in baseline.get("entries",[]) if not row.get("reviewOnly")}
            actual = {row["code"] for row in result["entries"] if not row.get("reviewOnly")}
            if not expected <= actual:
                raise ValueError("기존 변환 항목의 기준표를 모두 대조할 수 없습니다.")
            return json.dumps(result, ensure_ascii=False)
        elif standard == "disaster":
            if Path("/manual.pdf").read_bytes()[:5] == b"%PDF-":
                raise ValueError("공용 검증본과 다른 방재 PDF입니다. 개정판을 적용하려면 공식 HWPX를 등록해 주세요.")
            from quantity_catalog import disaster_catalog as build
        elif standard in ("survey","geotechnical"):
            from quantity_catalog import quantity_pdf_revision
            return json.dumps(quantity_pdf_revision("/manual.pdf",baseline),ensure_ascii=False)
        else:
            from catalog import build_catalog as build
        return json.dumps(build("/manual.pdf", progress), ensure_ascii=False)
    except Exception as exc:
        return json.dumps({"error": str(exc)[:500] or "품셈 원본을 분석하지 못했습니다."}, ensure_ascii=False)


def inspect_templates():
    try:
        with TemporaryDirectory() as directory:
            unpack_templates("/templates.zip", Path(directory))
    except ValueError as exc:
        return json.dumps({"error": str(exc)}, ensure_ascii=False)
    return "{}"


def prepared_result(path, section):
    from converter import ExtractResult, WorkItem, WorkSubItem

    if plan := section.get("quantityPlan"):
        fields, rows = plan["fields"], plan["rows"]
        if len(fields) > 400 or not 1 <= len(rows) <= 3000 or plan.get("rounding", 6) not in (1, 2, 6):
            raise ValueError("수량 산정표에 필요한 항목을 확인해 주세요.")
        keys = {field["key"] for field in fields}
        if len(keys) != len(fields) or "ratio" not in keys or any(
            type(field["value"]) not in (float, int) or not math.isfinite(field["value"]) or field["value"] < 0
            for field in fields
        ):
            raise ValueError("수량 산정표의 적용값과 단가를 확인해 주세요.")
        for row in rows:
            if (not {"rate-" + row["rateKey"], *row.get("corrections", []), *row.get("additions", [])} <= keys
                or (row.get("quantity") and row["quantity"] not in keys)
                or type(row["basis"]) not in (int, float) or not math.isfinite(row["basis"]) or row["basis"] < 0
                or type(row.get("divisor", 1)) not in (int, float) or row.get("divisor", 1) <= 0):
                raise ValueError("수량 산정표의 원단위 또는 단가 연결을 확인해 주세요.")
        pages = section["pages"]
        return ExtractResult(path,len(pages),[],[", ".join(map(str,pages))+"쪽" if pages else section["title"]],
                             section.get("notes") or [],[],[],quantity_plan=plan,
                             coefficient_pages=section.get("factorPages", []),
                             quantity_company_format=section.get("kind") in {"disaster", "traffic", "traffic-evaluation"})

    if "coefficients" not in section:
        source = section["source"]
        items = []
        for data in source["items"]:
            data = dict(data, sub_items=[WorkSubItem(**item) for item in data["sub_items"]])
            items.append(WorkItem(**data))
        return ExtractResult(path, len(section["pages"]), [], source["headers"], source["notes"], items, source["warnings"])

    if section.get("reviewOnly"):
        raise ValueError(section["reviewOnly"])
    standard = section.get("kind", "landscape")
    allowed_symbols = set("①②③④⑤⑥⑦⑧㉮㉯㉰㉱㉲㉳㉴㉵")
    if standard == "national":
        allowed_symbols.add("①(조사)")
    coefficients = section["coefficients"]
    if not coefficients or any(
        symbol not in allowed_symbols or
        not math.isfinite(value) or value < 0 for symbol, value in coefficients.items()
    ):
        raise ValueError("환산·보정계수의 적용값을 확인해 주세요.")
    calculation = section.get("nationalCalculation")
    coefficient_inputs = calculation["inputs"] if calculation else []
    coefficient_formulas = calculation["formulas"] if calculation else {}
    for data in coefficient_formulas.values():
        formula = data.get("expression")
        if formula and not re.fullmatch(r"=(?:ROUND|MAX|MIN|IF|\$L\$[1-9]\d*|[0-9,. +*/^<>=()\-])+", formula):
            raise ValueError("적용계수의 산식을 확인해 주세요.")
    rule = section.get("rule") if standard == "landscape" else None
    facility_area = section.get("facilityArea")
    ratio = section.get("ratio", 1)
    labor_rates = section.get("laborRates")
    labor_year = section.get("laborYear")
    environmental = standard.startswith("environment-")
    if environmental and (not isinstance(labor_rates, list) or len(labor_rates) != 8 or any(
        type(value) not in (float, int) or not math.isfinite(value) or value <= 0 for value in labor_rates
    )):
        raise ValueError("환경부문 노임단가를 확인해 주세요.")
    if labor_year is not None and (type(labor_year) is not int or not 2000 <= labor_year <= 2099):
        raise ValueError("노임단가 적용연도를 확인해 주세요.")
    if rule == "bf" and (not isinstance(facility_area, (int, float)) or not math.isfinite(facility_area) or facility_area <= 0):
        raise ValueError("BF 예비인증의 공원시설 면적을 확인해 주세요.")
    if not isinstance(ratio, (int, float)) or not math.isfinite(ratio) or ratio < 0:
        raise ValueError("작업량 적용비율을 확인해 주세요.")
    items = []
    group = None
    for row in section["rows"]:
        label = row["label"]
        values = row["values"]
        if not values and re.match(r"^\d+(?:\.|\))\s", label):
            group = WorkItem(label, "", [], "", display_only=True)
            items.append(group)
            continue
        symbols = " ".join(s for s in row.get("factor", "") if s in "①②③④⑤⑥⑦⑧")
        if "①(조사)" in coefficients and re.match(r"^1[.)](?:\d|\s)", label):
            symbols = symbols.replace("①", "①(조사)")
        symbols = " ".join([symbols, *row.get("adjustments", [])]).strip()
        if values and (not symbols or any(symbol not in coefficients for symbol in symbols.split())):
            raise ValueError(f"{label}: 적용할 환산·보정계수를 확인해 주세요.")
        if values and (grade := row.get("alternative")) is not None and section.get("useAlternative"):
            values = values.copy()
            values[0], values[grade] = values[grade], None
        values = values or row.get("referenceValues", [])
        calculated = bool(symbols and values)
        if group is not None:
            group.sub_items.append(WorkSubItem(label, row["unit"], values, symbols, not calculated))
        else:
            items.append(WorkItem(label, row["unit"], values, symbols, display_only=not calculated))
    notes = list(section["notes"])
    if section.get("useAlternative"):
        notes.insert(0, "원본의 괄호 안 기술사 기준을 대체 적용했습니다.")
    return ExtractResult(
        path, len(section["pages"]), [], [", ".join(map(str, section["pages"])) + "쪽"],
        notes, items, [], coefficients=coefficients, coefficient_pages=section["factorPages"],
        coefficient_standard=standard, coefficient_rule=rule, facility_area=facility_area, application_ratio=ratio,
        coefficient_inputs=coefficient_inputs, coefficient_formulas=coefficient_formulas,
        workload_digits=1 if section.get("rounding") == 1 else 2,
        labor_rates=labor_rates if environmental else None, labor_sector="환경" if environmental else "건설",
        labor_rate_year=labor_year if environmental else None,
    )


def convert(payload, progress):
    import converter

    request = json.loads(payload)
    options = request["options"]
    filename = options.pop("output")
    names = request["names"]
    try:
        with TemporaryDirectory() as directory:
            folder = Path(directory)
            progress(4, "엑셀 양식 확인 중")
            unpack_templates("/templates.zip", folder, built_in=request.get("built_in_template", False))
            converter.COVER_SUMMARY_TEMPLATE = folder / "cover_summary_template.xlsx"
            converter.OPTIONAL_SHEET_TEMPLATE = folder / "optional_sheet_templates.xlsx"
            converter.FINAL_SHEET_TEMPLATE = folder / "final_sheet_template.xlsx"

            paths = []
            sections = request.get("sections", [])
            source_pages = {}
            source_results = {}
            for index, section in enumerate(sections):
                suffix = STANDARD_TITLES[section.get("kind", "landscape")] + "품셈"
                name = re.sub(r"[/\\]", " ", section["title"]) + f" ({suffix}).pdf"
                subfolder = folder / f"section-{index}"
                path = subfolder / name
                paths.append(path)
                if "coefficients" in section or section.get("source") or section.get("quantityPlan"):
                    source_results[path] = prepared_result(path, section)
                else:
                    subfolder.mkdir()
                    shutil.copyfile("/manual.pdf", path)
                    source_pages[path] = section["pages"]
            for index, name in enumerate(names):
                if name in ("", ".", "..") or "/" in name or "\\" in name or not name.lower().endswith(".pdf"):
                    raise ValueError("PDF 파일명을 확인해 주세요.")
                subfolder = folder / str(index)
                subfolder.mkdir()
                path = subfolder / name
                shutil.move(f"/input-{index}", path)
                paths.append(path)

            if Path(filename).name != filename or not filename.lower().endswith(".xlsx"):
                raise ValueError("저장명칭을 확인해 주세요.")
            output = folder / filename
            optional = options.pop("optional", None)
            if optional:
                options["optional_sheet_template"] = converter.OPTION_BASIC_INTERPOLATION if optional is True else optional
            results = converter.build_workbook(
                template_path=folder / "template.xlsx", pdf_paths=paths, output_path=output,
                progress=progress, source_pages=source_pages, source_results=source_results, **options,
            )
            shutil.move(output, "/result.xlsx")
        return json.dumps({
            "count": sum(len(result.items) for result in results),
            "warnings": [f"{result.pdf_path.name}: {warning}" for result in results for warning in result.warnings],
        }, ensure_ascii=False)
    except Exception as exc:
        return json.dumps({"error": str(exc)[:500] or "PDF 또는 엑셀 양식을 읽지 못했습니다."}, ensure_ascii=False)
