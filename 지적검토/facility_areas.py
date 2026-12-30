"""Allocate DXF facility hatch areas to parcel rows in an Excel template."""
from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation, ROUND_FLOOR
import math
import re
import unicodedata
from zipfile import BadZipFile, ZipFile

import ezdxf
from ezdxf.path import from_hatch, make_path
from openpyxl import load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.utils.exceptions import InvalidFileException
from shapely import STRtree, make_valid, union_all
from shapely.geometry import Point, Polygon

import cadastral_core as core


def normalized(value):
    value = unicodedata.normalize("NFKC", str(value or "")).casefold()
    return re.sub(r"[^\w]|_", "", value)


def polygonal(geometry):
    if geometry.geom_type in ("Polygon", "MultiPolygon"):
        return geometry
    return union_all([polygonal(part) for part in getattr(geometry, "geoms", ())])


def path_area(path, precision):
    points = [(vertex.x, vertex.y) for vertex in path.flattening(precision)]
    return polygonal(make_valid(Polygon(points))) if len(points) >= 3 else Polygon()


def hatch_area(entity, precision):
    # Rendering paths respect the hatch's normal/outer/ignore island style.
    loops = sorted((path_area(path, precision) for path in from_hatch(entity)), key=lambda part: -part.area)
    area = Polygon()
    for ring in loops:
        area = area.symmetric_difference(ring)
    return area


@dataclass(frozen=True)
class Column:
    index: int
    group: str
    name: str
    planned: float | None

    @property
    def letter(self):
        return get_column_letter(self.index)


@dataclass(frozen=True)
class TemplateLayout:
    title: str
    rows: dict
    columns: dict[int, Column]
    total_row: int | None
    start: int
    end: int
    included_column: int
    registered: dict[int, Decimal]


def registered_area(value):
    if isinstance(value, bool) or not isinstance(value, (float, int, str)):
        return None
    try:
        amount = Decimal(str(value).strip().replace(",", ""))
    except InvalidOperation:
        return None
    if amount.is_finite() and Decimal("1e-12") <= amount <= Decimal("1e12"):
        return amount.normalize()
    return None


def template_layout(workbook, values):
    for sheet in workbook.worksheets:
        if sheet.sheet_state != "visible":
            continue
        for row in range(1, min(sheet.max_row, 20) + 1):
            headers = {normalized(re.sub(r"\s*\([㎡m²2]+\)\s*$", "", str(cell.value))): cell.column
                       for cell in sheet[row] if cell.value is not None}
            if {"지번", "편입면적"} <= headers.keys():
                break
        else:
            continue
        parcel_col = headers["지번"]
        region_cols = [headers.get(name) for name in ("면", "리")]
        rows = defaultdict(list)
        for r in range(row + 1, sheet.max_row + 1):
            value = sheet.cell(r, parcel_col).value
            parcel = core.parcel_no_from_text(core.normalize_parcel_no(value)) if value is not None else None
            if parcel:
                region = [normalized(sheet.cell(r, col).value) if col else "" for col in region_cols]
                rows[(*region, parcel)].append(r)
        if not rows:
            continue
        start = min(min(indices) for indices in rows.values())
        end = max(max(indices) for indices in rows.values())
        # The review total follows the planned area row in the supplied layout.
        total_row = next((r for r in range(row + 1, start) if any(
            "검토용합계" in normalized(sheet.cell(r, col).value) for col in range(1, parcel_col + 1)
        )), None)
        header_end = total_row - 2 if total_row else start - 1
        planned_row = total_row - 1 if total_row else None
        groups = {index: str(sheet.cell(row - 1, merged.min_col).value).strip()
                  for merged in sheet.merged_cells.ranges if merged.min_row == merged.max_row == row - 1
                  and merged.min_col > headers["편입면적"]
                  and sheet.cell(row - 1, merged.min_col).value
                  for index in range(merged.min_col, merged.max_col + 1)}
        columns = {}
        for index in range(headers["편입면적"] + 1, sheet.max_column + 1):
            if groups and index not in groups:
                continue
            labels = [sheet.cell(r, index).value for r in range(row, header_end + 1)]
            name = next((str(label).strip() for label in reversed(labels) if isinstance(label, str) and label.strip()), "")
            if not name or normalized(name) in {"합계", "소계", "계", "차이", "검토", "비고"}:
                continue
            formula_count = sum(sheet.cell(r, index).data_type == "f" for indices in rows.values() for r in indices)
            if formula_count > len(rows) / 2:
                continue
            planned = values[sheet.title].cell(planned_row, index).value if planned_row else None
            if not isinstance(planned, (float, int)) or not math.isfinite(planned) or planned <= 0:
                planned = None
            columns[index] = Column(index, groups.get(index, "시설"), re.sub(r"\s+", " ", name), planned)
        if columns:
            ledger_names = core.HEADER_ALIASES["ledger_area"] - {"면적", "토지면적", "지적면적"}
            ledger_names |= {"공부상면적", "공부상면적(토지대장)"}
            measurement = {normalized(name) for name in ledger_names}
            ledger_col = next((index for name, index in headers.items() if name in measurement), None)
            registered = {}
            if ledger_col is not None:
                ledger_cells = values[sheet.title].iter_rows(
                    min_row=start, max_row=end, min_col=ledger_col, max_col=ledger_col, values_only=True,
                )
                for r, (value,) in enumerate(ledger_cells, start):
                    amount = registered_area(value)
                    if amount is not None:
                        registered[r] = amount
            return TemplateLayout(sheet.title, rows, columns, total_row, start, end, headers["편입면적"], registered)
    raise ValueError("엑셀의 보이는 시트에서 '지번', '편입면적', 시설명 열이 있는 토지조서 양식을 찾지 못했습니다.")


def read_template(path):
    try:
        with ZipFile(path) as archive:
            if sum(item.file_size for item in archive.infolist()) > 96 * 1024 * 1024:
                raise ValueError("엑셀 양식의 압축 해제 용량이 너무 큽니다.")
        workbook = load_workbook(path, keep_links=True)
        values = load_workbook(path, data_only=True, read_only=True)
        try:
            return template_layout(workbook, values)
        finally:
            values.close()
            workbook.close()
    except (BadZipFile, InvalidFileException, KeyError, OSError) as error:
        raise ValueError("엑셀 양식을 읽지 못했습니다. .xlsx 파일을 선택해주세요.") from error


def boundary_layer(model, chosen, aliases):
    if chosen:
        return chosen
    counts = defaultdict(int)
    for entity in model.query("LWPOLYLINE POLYLINE"):
        layer = entity.dxf.layer
        if "전체구역계" in normalized(layer):
            counts[layer] += 1
    if len(counts) == 1:
        return next(iter(counts))
    if counts:
        raise ValueError("전체 구역계 후보가 여러 개입니다. 레이어 목록에서 구역계를 선택해주세요.")
    layers = {e.dxf.layer for e in model.query("LWPOLYLINE POLYLINE")
              if core.is_site_boundary_layer(e.dxf.layer) or e.dxf.layer in aliases}
    if len(layers) == 1:
        return next(iter(layers))
    raise ValueError("레이어 목록에서 해치 계산에 쓸 구역계를 선택한 뒤 적용해주세요.")


def facility_texts(model, roles):
    excluded = {roles["labels"], roles["admin"], roles["parcels"]}
    candidates = [e for e in model.query("TEXT MTEXT") if e.dxf.layer not in excluded]
    names = [e for e in candidates if normalized(e.dxf.layer) in {"글씨", "시설명", "용도명"}]
    for entity in names or candidates:
        if entity.dxftype() == "TEXT":
            _, point, _ = entity.get_placement()
        else:
            point = entity.dxf.insert
        name = entity.plain_text().strip()
        if name and not core.parcel_no_from_text(name):
            yield name, Point(point.x, point.y), max(entity.dxf.get("height", 1) if entity.dxftype() == "TEXT"
                                                    else entity.dxf.char_height, 0.01)


def name_keys(value):
    without_suffix = re.sub(r"\([A-Z][0-9]+\)$", "", value.strip(), flags=re.I)
    simple = normalized(without_suffix)
    return {simple, re.sub(r"^(완충|경관)(?=녹지)", "", simple)} - {""}


def match_column(columns, names, area, layer):
    keys = set().union(*(name_keys(name) for name in names))
    labeled = [col for col in columns.values() if keys & name_keys(col.name)]
    tolerance = max(1.1, area * 0.00015)

    def area_error(col):
        return abs(col.planned - area) if col.planned else math.inf

    close = sorted((col for col in columns.values() if area_error(col) <= tolerance), key=area_error)
    corroborated = [col for col in close if col in labeled]
    if len(corroborated) == 1:
        return corroborated[0].index, "도면 글씨·계획면적 일치"
    if len(labeled) == 1 and not close and (labeled[0].planned is None or area_error(labeled[0]) <= area * 0.03):
        return labeled[0].index, "도면 글씨 일치"
    # A large difference between the totals is common when a label sits in the adjacent hatch.
    # Leave those cases open for review rather than overriding the drawing text.
    if not labeled and len(close) == 1:
        return close[0].index, "계획면적 일치 · 확인 권장"
    return None, "글씨·계획면적 대조 필요" if names or close else f"{layer} 시설 열 선택 필요"


@dataclass
class Hatch:
    handle: str
    layer: str
    geometry: object
    labels: list[str]
    column: int | None
    basis: str


@dataclass(frozen=True)
class ParcelArea:
    full: float
    included: object

    @property
    def fully_included(self):
        return self.full - self.included.area <= min(self.full * 0.0001, self.tolerance)

    tolerance: float = 0.01


@dataclass
class FacilityPlan:
    template: object
    layout: TemplateLayout
    boundary: str
    site: object
    hatches: list[Hatch]
    parcel_rows: dict[int, ParcelArea]
    rejected: list[str]
    factor: float

    def preview(self):
        full_count = sum(parcel.fully_included for parcel in self.parcel_rows.values())
        registered_count = sum(parcel.fully_included and row in self.layout.registered
                               for row, parcel in self.parcel_rows.items())
        return {
            "sheet": self.layout.title, "boundary": self.boundary, "siteArea": round(self.site.area * self.factor, 2),
            "columns": [{"id": c.index, "label": f"{c.group} · {c.name} ({c.letter})"} for c in self.layout.columns.values()],
            "hatches": [{"id": h.handle, "layer": h.layer, "labels": h.labels, "column": h.column,
                         "basis": h.basis, "area": round(h.geometry.area * self.factor, 2)} for h in self.hatches],
            "rejected": self.rejected, "registeredRows": registered_count, "missingRegisteredRows": full_count - registered_count,
        }


def locate_rows(review, boundary, site, rows, factor):
    roles = review.roles
    components = review.components
    if not components or roles["boundary"] != boundary:
        components = core.read_dxf_cadastral_components(
            review.path, boundary_layer=boundary, parcel_layer=roles["parcels"], label_layer=roles["labels"],
        )
    _, parcels, _ = components
    admin = core.read_admin_regions_from_dxf(review.path, roles["admin"])
    keyed_parts = defaultdict(list)
    by_parcel = defaultdict(list)
    for key in rows:
        by_parcel[key[-1]].append(key)
    excluded = []
    for index, parcel in enumerate(parcels):
        if not parcel.label:
            continue
        possible = by_parcel[core.normalize_parcel_no(parcel.label)]
        if not possible and index not in review.excluded:
            continue
        shape = polygonal(make_valid(Polygon(parcel.vertices)))
        if shape.is_empty or shape.area <= 0:
            continue
        if index in review.excluded:
            excluded.append(shape.intersection(site))
        point = parcel.label_point or tuple(shape.representative_point().coords[0])
        area_name = review.admin_overrides.get(index) or core.admin_region_name_for_point(point, admin)
        region = tuple(normalized(value) for value in core.split_legal_location(area_name))
        keys = [key for key in possible if all(not expected or expected == actual
                                                for expected, actual in zip(key[:2], region))]
        if len(keys) == 1 and len(rows[keys[0]]) == 1:
            keyed_parts[rows[keys[0]][0]].append(shape)
    excluded_area = union_all(excluded)
    ids = list(keyed_parts)
    shapes = [union_all(parts) for parts in keyed_parts.values()]
    tree = STRtree(shapes)
    parcels_by_row = {}
    for index, shape in enumerate(shapes):
        if not shape.intersects(site):
            continue
        # A cadastral polygon can surround differently numbered interior parcels.
        # CAD often stores its outer ring and the islands as independent closed polylines.
        islands = [shapes[i] for i in tree.query(shape, predicate="intersects")
                   if 0 < shapes[i].area < shape.area - 0.000001 and shapes[i].difference(shape).area < 0.000001]
        if islands:
            shape = shape.difference(union_all(islands))
        clipped = shape.intersection(site).difference(excluded_area)
        if clipped.area > 0:
            parcels_by_row[ids[index]] = ParcelArea(shape.area, clipped, 0.01 / factor)
    return parcels_by_row


def plan_facility_areas(review, template, metres_per_unit=1.0, split_layer=""):
    if not math.isfinite(metres_per_unit) or not 0.000001 <= metres_per_unit <= 1000:
        raise ValueError("도면 단위당 미터 수를 0.000001~1000 범위로 입력해주세요.")
    factor = metres_per_unit ** 2
    precision = 0.005 / metres_per_unit
    layout = read_template(template)
    rows, columns = layout.rows, layout.columns
    try:
        model = ezdxf.readfile(review.path).modelspace()
    except ezdxf.DXFError as error:
        raise ValueError("DXF에서 해치 도면을 읽지 못했습니다.") from error
    boundary = boundary_layer(model, review.roles["boundary"], review.boundary_aliases)
    def layer_area(name):
        return union_all([path_area(make_path(e), precision) for e in model.query("LWPOLYLINE POLYLINE")
                          if e.dxf.layer == name])

    site = layer_area(boundary)
    if site.is_empty or not site.area:
        raise ValueError("선택한 구역계에서 면적을 계산할 폴리라인을 찾지 못했습니다.")
    divide = layer_area(split_layer) if split_layer else Polygon()
    if split_layer and divide.is_empty:
        raise ValueError("해치를 나눌 지구 경계 레이어에서 폴리라인을 찾지 못했습니다.")
    labels = list(facility_texts(model, review.roles))
    hatches = []
    original_shapes = []
    rejected = []
    for entity in model.query("HATCH"):
        shape = hatch_area(entity, precision).intersection(site)
        if shape.area * factor < 0.01:
            continue
        shape = polygonal(shape)
        if any(abs(shape.area - prior.area) * factor < 0.02
               and shape.symmetric_difference(prior).area * factor < 0.02 for prior in original_shapes):
            rejected.append(f"{entity.dxf.handle} · 동일한 해치가 있어 면적을 한 번만 계산했습니다.")
            continue
        original_shapes.append(shape)
        pieces = [(entity.dxf.handle, shape)]
        if not divide.is_empty and shape.intersects(divide):
            inner = polygonal(shape.intersection(divide))
            outer = polygonal(shape.difference(divide))
            if min(inner.area, outer.area) * factor >= 0.05:
                pieces = [(f"{entity.dxf.handle}-1", inner), (f"{entity.dxf.handle}-2", outer)]
        for handle, piece in pieces:
            inside = [(name, point, height) for name, point, height in labels if piece.covers(point)]
            names = list(dict.fromkeys(name for name, _, _ in inside))
            # A facility label can be drawn as two TEXT entities on adjacent lines.
            joined = [f"{first} {second}" for first, p, size in inside for second, q, _ in inside
                      if 0 < p.y - q.y < size * 3 and abs(p.x - q.x) < size * 6]
            column, basis = match_column(columns, names + joined, piece.area * factor, entity.dxf.layer)
            hatches.append(Hatch(handle, entity.dxf.layer, piece, names, column, basis))
    if not hatches:
        raise ValueError("선택한 구역계 안에 면적을 계산할 HATCH 객체가 없습니다.")
    parcel_rows = locate_rows(review, boundary, site, rows, factor)
    if not parcel_rows:
        raise ValueError("도면의 행정구역·지번과 엑셀 양식의 행을 연결하지 못했습니다. 레이어와 양식의 지번을 확인해주세요.")
    return FacilityPlan(template, layout, boundary, site, hatches, parcel_rows, rejected, factor)


def prorate(area, weights):
    places = max(1, -area.as_tuple().exponent)
    unit = Decimal(1).scaleb(-places)
    weights = {key: Decimal(str(weight)) for key, weight in weights.items()}
    target_units = int(area / unit)
    total_weight = sum(weights.values())
    shares = {key: weight * target_units / total_weight for key, weight in weights.items()}
    units = {key: int(share.to_integral_value(rounding=ROUND_FLOOR)) for key, share in shares.items()}
    remainder = target_units - sum(units.values())
    priority = sorted(shares, key=lambda key: shares[key] - units[key], reverse=True)
    for key in priority[:remainder]:
        units[key] += 1
    return {key: float(amount * unit) for key, amount in units.items()}


@dataclass
class FacilityResult:
    values: dict
    areas: dict
    pending: dict
    corrections: dict
    totals: dict


def facility_values(plan, mapping):
    columns = plan.layout.columns
    if not isinstance(mapping, dict) or set(mapping) != {h.handle for h in plan.hatches} or any(
        value is not None and (type(value) is not int or value not in columns) for value in mapping.values()
    ):
        raise ValueError("시설 열 선택을 확인해주세요. 양식을 다시 분석할 수 있습니다.")
    by_column = defaultdict(list)
    for hatch in plan.hatches:
        col = mapping[hatch.handle]
        if col is not None:
            by_column[col].append(hatch.geometry)
    if not by_column:
        raise ValueError("엑셀에 반영할 해치의 시설 열을 한 개 이상 선택해주세요.")
    row_ids = list(plan.parcel_rows)
    parcels = [parcel.included for parcel in plan.parcel_rows.values()]
    tree = STRtree(parcels)
    values = {}
    areas = {}
    weights = defaultdict(dict)
    for col, geometries in by_column.items():
        facility = union_all(geometries)
        parts = {row_ids[i]: facility.intersection(parcels[i]) for i in tree.query(facility, predicate="intersects")}
        values[col] = {row: part.area * plan.factor for row, part in parts.items() if part.area * plan.factor >= 0.001}
        for row, area in values[col].items():
            weights[row][col] = area
        areas[col] = (facility.area * plan.factor, union_all(list(parts.values())).area * plan.factor)
    pending_cad = {}
    for hatch in plan.hatches:
        if mapping[hatch.handle] is not None:
            continue
        pending_cad[hatch.handle] = {}
        for index in tree.query(hatch.geometry, predicate="intersects"):
            area = hatch.geometry.intersection(parcels[index]).area * plan.factor
            if area >= 0.001:
                row = row_ids[index]
                pending_cad[hatch.handle][row] = area
                weights[row][hatch.handle] = area
    pending = {handle: entries.copy() for handle, entries in pending_cad.items()}
    matched = [h.geometry for h in plan.hatches if mapping[h.handle] is not None]
    hatch_union = union_all([h.geometry for h in plan.hatches])
    matched_area = union_all(matched).area * plan.factor
    cad_total = math.fsum(area for entries in values.values() for area in entries.values())
    corrections = {}
    missing_registered = 0
    for row, parcel in plan.parcel_rows.items():
        if not parcel.fully_included:
            continue
        registered = plan.layout.registered.get(row)
        full = parcel.full * plan.factor
        if registered is None:
            missing_registered += 1
            corrections[row] = (full, None, sum(amount for key, amount in weights[row].items() if isinstance(key, int)),
                                sum(amount for key, amount in weights[row].items() if isinstance(key, str)), None)
            continue
        uncovered = parcel.included.difference(hatch_union).area * plan.factor
        if not weights[row] or uncovered > min(0.01, full * 0.0001):
            weights[row][None] = uncovered or full
        apportioned = prorate(registered, weights[row])
        for key, amount in apportioned.items():
            if isinstance(key, int):
                values[key][row] = amount
            elif isinstance(key, str):
                pending[key][row] = amount
        corrections[row] = (full, registered, sum(amount for key, amount in apportioned.items() if isinstance(key, int)),
                            sum(amount for key, amount in apportioned.items() if isinstance(key, str)), apportioned.get(None, 0))
    totals = {
        "area": math.fsum(area for entries in values.values() for area in entries.values()), "cadArea": cad_total,
        "unassigned": sum(1 for h in plan.hatches if mapping[h.handle] is None),
        "matchedRows": len(plan.parcel_rows), "facilityCount": len(values),
        "siteArea": plan.site.area * plan.factor, "hatchCoverage": hatch_union.area * plan.factor, "mappedCoverage": matched_area,
        "overlap": max(0, sum(area for area, _ in areas.values()) - matched_area),
        "parcelOverlap": max(0, cad_total - sum(covered for _, covered in areas.values())),
        "unmatchedParcelArea": sum(max(0, area - covered) for area, covered in areas.values()),
        "registeredRows": len(corrections) - missing_registered, "missingRegisteredRows": missing_registered,
    }
    return FacilityResult(values, areas, {handle: (entries, pending[handle]) for handle, entries in pending_cad.items()},
                          corrections, totals)


def write_facility_workbook(plan, mapping, destination):
    result = facility_values(plan, mapping)
    values, totals = result.values, result.totals
    layout = plan.layout
    title, rows, columns, total_row, start, end = layout.title, layout.rows, layout.columns, layout.total_row, layout.start, layout.end
    workbook = load_workbook(plan.template, keep_links=True)
    sheet = workbook[title]
    for col, row_values in values.items():
        for row in plan.parcel_rows:
            sheet.cell(row, col).value = row_values.get(row)
    for row, (_, registered, *_) in result.corrections.items():
        if registered is None:
            continue
        sheet.cell(row, layout.included_column).value = float(registered)
        # Clear prior values from unused facility leaf columns on a recalculated row.
        for col in columns.keys() - values.keys():
            sheet.cell(row, col).value = None
        decimals = max(1, -registered.as_tuple().exponent)
        if decimals > 1:
            for col in [layout.included_column, *values]:
                cell = sheet.cell(row, col)
                if cell.value is not None:
                    cell.number_format = "#,##0." + "0" * decimals
    if total_row:
        # Some template subtotals cover only part of the facility detail range.
        group_start = min(columns)
        for merged in sheet.merged_cells.ranges:
            if merged.min_row == merged.max_row < total_row and merged.min_col < group_start <= merged.max_col:
                group_start = merged.min_col
        for col in range(group_start, max(columns) + 1):
            total = sheet.cell(total_row, col)
            if col in values or total.data_type == "f":
                letter = get_column_letter(col)
                total.value = f"=SUM({letter}{start}:{letter}{end})"
    audit = workbook.create_sheet("해치 면적 검토")
    audit.append(["해치 면적 검토", "출력 시트", title, "구역계", plan.boundary])
    audit.append(["구역계 면적(CAD)", "해치가 덮는 면적(CAD)", "시설 열 연결 면적(CAD)", "시설 열 간 겹침(CAD)", "필지 미배정 면적(CAD)", "시설별 입력 면적(적용)"])
    audit.append([totals[name] for name in ("siteArea", "hatchCoverage", "mappedCoverage", "overlap", "unmatchedParcelArea", "area")])
    audit.append(["엑셀에서 연결하지 못한 필지 행", sum(map(len, rows.values())) - totals["matchedRows"],
                  "시설 열 미지정 해치", totals["unassigned"], "필지 경계 겹침(㎡)", totals["parcelOverlap"]])
    audit.append(["공부면적 적용 필지", totals["registeredRows"], "공부면적 미확인 전체편입 필지", totals["missingRegisteredRows"],
                  "시설별 입력 전 면적(CAD)", totals["cadArea"]])
    audit.append([])
    audit.append(["해치 번호", "해치 레이어", "도면 글씨", "엑셀 시설 열", "구역계 내 해치 면적(㎡)", "대응 근거"])
    for hatch in plan.hatches:
        col = columns.get(mapping[hatch.handle])
        audit.append([hatch.handle, hatch.layer, ", ".join(hatch.labels),
                      f"{col.letter} {col.group} · {col.name}" if col else "미지정",
                      hatch.geometry.area * plan.factor,
                      hatch.basis if hatch.column == mapping[hatch.handle] else "직접 지정"])
    for note in plan.rejected:
        audit.append([note])
    audit.append([])
    audit.append(["열", "구역", "시설명", "해치 합집합 면적(CAD)", "필지 배정 면적(CAD)", "양식 계획면적(㎡)", "시설별 입력 면적(적용)"])
    for col, (area, covered) in sorted(result.areas.items()):
        item = columns[col]
        audit.append([item.letter, item.group, item.name, area, covered, item.planned, sum(values[col].values())])
    layouts = {row: key for key, indices in rows.items() for row in indices}
    audit.append([])
    audit.append(["공부면적 반영 내역", "면", "리", "지번", "전체 필지 CAD 면적(㎡)", "공부면적(㎡)", "시설 열 입력(㎡)",
                  "미지정 해치 몫(㎡)", "해치 없는 구간 몫(㎡)"])
    for row, (full, registered, assigned, pending, uncovered) in sorted(result.corrections.items()):
        audit.append([row, *layouts[row], full, float(registered) if registered is not None else None, assigned, pending, uncovered])
    unassigned = [h for h in plan.hatches if mapping[h.handle] is None]
    if unassigned:
        unassigned_sheet = workbook.create_sheet("미지정 해치별 필지면적")
        unassigned_sheet.append(["해치 번호", "레이어", "도면 글씨", "면", "리", "지번", "CAD 면적(㎡)", "적용 면적(㎡)", "양식 행"])
        for hatch in unassigned:
            cad, applied = result.pending[hatch.handle]
            for row, area in sorted(cad.items()):
                unassigned_sheet.append([hatch.handle, hatch.layer, ", ".join(hatch.labels), *layouts[row], area, applied[row], row])
        unassigned_sheet.freeze_panes = "D2"
        unassigned_sheet.auto_filter.ref = unassigned_sheet.dimensions
        for column, width in zip("ABCDEFGHI", (15, 24, 44, 14, 14, 15, 19, 19, 11)):
            unassigned_sheet.column_dimensions[column].width = width
    audit.freeze_panes = "D8"
    for column, width in zip("ABCDEFGHI", (27, 25, 44, 56, 26, 38, 23, 23, 23)):
        audit.column_dimensions[column].width = width
    for report in [audit] + ([unassigned_sheet] if unassigned else []):
        for row in report:
            heading = row[0].value in {"해치 면적 검토", "구역계 면적(CAD)", "해치 번호", "열", "공부면적 반영 내역"} or row[0].row == 1
            for cell in row:
                if cell.data_type == "f":  # Source text in the audit is always literal data.
                    cell.data_type = "s"
                if isinstance(cell.value, float):
                    cell.number_format = '#,##0.00'
                if heading:
                    cell.fill = PatternFill("solid", fgColor="204838")
                    cell.font = Font(color="FFFFFF", bold=True)
                    cell.alignment = Alignment(wrap_text=True, vertical="center")
            if heading:
                report.row_dimensions[row[0].row].height = 30
    workbook.calculation.fullCalcOnLoad = True
    workbook.save(destination)
    workbook.close()
    return totals
