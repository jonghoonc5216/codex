import hashlib
import json
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

import converter
from catalog import build_catalog


TEMPLATE_HASHES = {
    "cover_summary_template.xlsx": "6b0a27caa6c8f04f2c420d38c76e5c6c6c49574e1ccf4a750e597f5e27cc860b",
    "final_sheet_template.xlsx": "87f1243b6562d53604782ad41d927814f663808a2de7979fd5c8ca93ea0439f6",
    "optional_sheet_templates.xlsx": "0963c00e82617f1f222d7a21012dc7a0e6f8a2ffed285b2d9b7e7dfeeb1426c6",
    "template.xlsx": "7b975d997feaf7c5e86c3b3c8f5faecc4f5ca813cd8005b30304e4a70e660af6",
}


def unpack_templates(source, folder):
    try:
        with ZipFile(source) as archive:
            entries = archive.infolist()
            if len(entries) != len(TEMPLATE_HASHES) or {f.filename for f in entries} != TEMPLATE_HASHES.keys():
                raise ValueError
            for entry in entries:
                if entry.file_size > 2_000_000:
                    raise ValueError
                data = archive.read(entry)
                if hashlib.sha256(data).hexdigest() != TEMPLATE_HASHES[entry.filename]:
                    raise ValueError
                (folder / entry.filename).write_bytes(data)
    except (ValueError, BadZipFile, OSError, RuntimeError) as exc:
        raise ValueError("공식 v1.3.0 웹용 양식 ZIP을 선택해 주세요. 압축을 풀거나 내용물을 수정하면 사용할 수 없습니다.") from exc


def inspect_catalog(progress):
    try:
        return json.dumps(build_catalog("/manual.pdf", progress), ensure_ascii=False)
    except Exception as exc:
        return json.dumps({"error": str(exc)[:500] or "품셈 원본을 분석하지 못했습니다."}, ensure_ascii=False)


def inspect_templates():
    try:
        with TemporaryDirectory() as directory:
            unpack_templates("/templates.zip", Path(directory))
    except ValueError as exc:
        return json.dumps({"error": str(exc)}, ensure_ascii=False)
    return "{}"


def convert(payload, progress):
    request = json.loads(payload)
    options = request["options"]
    filename = options.pop("output")
    names = request["names"]
    try:
        with TemporaryDirectory() as directory:
            folder = Path(directory)
            progress(4, "엑셀 양식 확인 중")
            unpack_templates("/templates.zip", folder)
            converter.COVER_SUMMARY_TEMPLATE = folder / "cover_summary_template.xlsx"
            converter.OPTIONAL_SHEET_TEMPLATE = folder / "optional_sheet_templates.xlsx"
            converter.FINAL_SHEET_TEMPLATE = folder / "final_sheet_template.xlsx"

            paths = []
            sections = request.get("sections", [])
            source_pages = {}
            for index, section in enumerate(sections):
                name = section["title"] + " (조경설계품셈).pdf"
                subfolder = folder / f"section-{index}"
                subfolder.mkdir()
                path = subfolder / name
                shutil.copyfile("/manual.pdf", path)
                paths.append(path)
                source_pages[name] = section["pages"]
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
            if options.pop("optional", False):
                options["optional_sheet_template"] = converter.OPTION_BASIC_INTERPOLATION
            results = converter.build_workbook(
                template_path=folder / "template.xlsx", pdf_paths=paths, output_path=output,
                progress=progress, source_pages=source_pages, **options,
            )
            shutil.move(output, "/result.xlsx")
        return json.dumps({
            "count": sum(len(result.items) for result in results),
            "warnings": [f"{result.pdf_path.name}: {warning}" for result in results for warning in result.warnings],
        }, ensure_ascii=False)
    except Exception as exc:
        return json.dumps({"error": str(exc)[:500] or "PDF 또는 엑셀 양식을 읽지 못했습니다."}, ensure_ascii=False)
