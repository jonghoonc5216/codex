from __future__ import annotations

from copy import copy
import json
import math
import os
import re
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from ezdxf.lldxf.encoding import decode_dxf_unicode

try:
    from openpyxl import Workbook, load_workbook
    from openpyxl.formatting.rule import FormulaRule
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter, range_boundaries
except ImportError:  # pragma: no cover
    Workbook = None
    load_workbook = None


APP_NAME = "L-지적검토"
APP_VERSION = "0.1.0"
COVER_SHEET_NAME = "편입토지조서 갑지"
DETAIL_SHEET_NAME = "토지조서"
LEGACY_DETAIL_SHEET_NAME = "도비도"
REVIEW_SHEET_NAME = "도비도지적검토"
DEFAULT_OUTPUT_NAME = "편입토지조서.xlsx"
GEOM_EPS = 1e-8
MODES = ("신규작성",)
DEFAULT_MODE = "신규작성"
VWORLD_LADFRL_URL = "https://api.vworld.kr/ned/data/ladfrlList"
VWORLD_SEARCH_URL = "https://api.vworld.kr/req/search"
VWORLD_ADDRESS_URL = "https://api.vworld.kr/req/address"
VWORLD_TIMEOUT_SECONDS = 15
ADMIN_REGION_LAYER = "연속도_행정구역_리"
HATCH_MARK_LAYER = "L-지적검토_해치"
CIRCLE_MARK_LAYER = "L-지적확인_원"
MARK_ORANGE_ACI = 30
HATCH_MARK_ACI = 253
PARTIAL_HATCH_MARK_LAYER = "L-지적검토_부분해치"
PARTIAL_CIRCLE_MARK_LAYER = "L-지적확인_부분원"
PARTIAL_HATCH_MARK_ACI = 92
PARTIAL_CIRCLE_MARK_ACI = 3
CUT_BOUNDARY_LAYER = "L-편입절단경계"
CUT_BOUNDARY_ACI = 3
OWNER_STATUS_STYLES = {
    "개인": ("2. H 개인", 2),
    "법인": ("2. H 법인", 30),
    "종중": ("2. H 종중", 31),
    "사유지": ("2. H 사유지", 51),
    "국유지": ("2. H 국유지", 151),
    "도유지": ("2. H 도유지", 11),
    "시유지": ("2. H 시유지", 21),
    "군유지": ("2. H 군유지", 1),
    "구유지": ("2. H 구유지", 31),
    "공유지": ("2. H 공유지", 141),
    "기타": ("2. H 기타", 9),
}
LAND_CATEGORY_STATUS_STYLES = {
    "전": ("02 H 전", 93),
    "답": ("02 H 답", 51),
    "대": ("02 H 대", 41),
    "대지": ("02 H 대", 41),
    "도로": ("02 H 도", 253),
    "임야": ("02 H 임", 102),
    "하천": ("02 H 천", 131),
    "공원": ("02 H 원", 71),
    "잡종지": ("02 H 종", 7),
    "구거": ("02 H 구", 151),
    "제방": ("02 H 제", 153),
    "유지": ("02 H 유", 150),
    "수도용지": ("02 H 수", 161),
    "주차장": ("02 H 주", 43),
    "기타": ("02 H기타_가", 7),
}
OWNER_STATUS_ORDER = [
    "개인",
    "법인",
    "종중",
    "사유지",
    "국유지",
    "도유지",
    "시유지",
    "군유지",
    "구유지",
    "공유지",
    "기타",
]
LAND_CATEGORY_STATUS_ORDER = [
    "전",
    "답",
    "대",
    "대지",
    "도로",
    "임야",
    "하천",
    "공원",
    "잡종지",
    "구거",
    "제방",
    "유지",
    "수도용지",
    "주차장",
    "기타",
]
STATUS_LEGEND_LAYER = "L-현황도_범례"
STATUS_TABLE_LAYER = "L-현황도_면적표"
STATUS_SITE_BOUNDARY_LABEL = "구역계"
STATUS_SITE_BOUNDARY_ACI = 1
LAND_LEDGER_REVIEW_SUFFIX = "토지대장검토"
HEADER_ALIASES = {
    "parcel_no": {"지번", "본번부번", "토지지번"},
    "ledger_area": {
        "공부면적",
        "공부면적(㎡)(토지대장)",
        "공부면적(토지대장)",
        "토지대장면적",
        "토지면적",
        "지적면적",
        "면적",
        "대장면적",
    },
    "input_area": {
        "편입면적(㎡)",
        "편입면적(㎡)(CAD)",
        "편입면적(CAD)",
        "편입면적",
        "CAD면적",
        "캐드면적",
    },
    "applied_area": {"적용면적(㎡)", "적용면적"},
    "review_area": {"검토면적"},
    "myeon": {"면", "읍면", "읍면동"},
    "ri": {"리", "동리", "법정리"},
    "land_category": {"지목"},
    "owner_type": {"소유자", "소유구분", "소유자구분"},
    "owner_name": {"성명", "소유자명", "소유자성명", "이름"},
    "address": {"주소", "소유자주소", "소재지주소"},
}


Point = tuple[float, float]


@dataclass
class CadastralParcel:
    vertices: list[Point]
    area: float
    bbox: tuple[float, float, float, float]
    label: str | None = None
    raw_label: str | None = None
    label_point: Point | None = None


@dataclass
class CadastralText:
    text: str
    point: Point
    parcel_no: str | None


def desktop_path() -> Path:
    desktop = Path.home() / "Desktop"
    return desktop if desktop.exists() else Path.home()


def app_config_path() -> Path:
    base = Path(os.environ.get("APPDATA", str(Path.home()))) / "CodexCadJijeokChecker"
    base.mkdir(parents=True, exist_ok=True)
    return base / "config.json"


def read_text_lines_with_encoding(path: Path) -> tuple[list[str], str]:
    data = path.read_bytes()
    for encoding in ("utf-8-sig", "utf-8", "cp949", "euc-kr"):
        try:
            return data.decode(encoding).splitlines(), encoding
        except UnicodeDecodeError:
            continue
    return data.decode("latin1", errors="replace").splitlines(), "latin1"


def read_text_lines(path: Path) -> list[str]:
    lines, _ = read_text_lines_with_encoding(path)
    return lines


def iter_dxf_entities(lines: list[str]):
    i = 0
    n = len(lines)
    while i < n - 1:
        if lines[i].strip() == "0":
            start = i
            entity_type = lines[i + 1].strip()
            i += 2
            while i < n - 1 and lines[i].strip() != "0":
                i += 2
            yield start, i, entity_type, lines[start:i]
        else:
            i += 1


def entity_layer(entity_lines: list[str]) -> str:
    for i in range(2, len(entity_lines) - 1, 2):
        if entity_lines[i].strip() == "8":
            return decode_dxf_unicode(entity_lines[i + 1].strip())
    return ""


def dxf_pair_values(entity_lines: list[str], code: str) -> list[str]:
    return [
        entity_lines[i + 1].strip()
        for i in range(2, len(entity_lines) - 1, 2)
        if entity_lines[i].strip() == code
    ]


def clean_polygon(vertices: list[Point]) -> list[Point]:
    cleaned: list[Point] = []
    for vertex in vertices:
        if not cleaned or math.dist(cleaned[-1], vertex) > GEOM_EPS:
            cleaned.append(vertex)
    if len(cleaned) > 2 and math.dist(cleaned[0], cleaned[-1]) < GEOM_EPS:
        cleaned.pop()
    return cleaned


def arc_points(start: Point, end: Point, bulge: float) -> list[Point]:
    chord = math.dist(start, end)
    if chord < GEOM_EPS or abs(bulge) < GEOM_EPS:
        return []
    theta = 4.0 * math.atan(bulge)
    x1, y1 = start
    x2, y2 = end
    mid_x = (x1 + x2) / 2.0
    mid_y = (y1 + y2) / 2.0
    unit_x = (x2 - x1) / chord
    unit_y = (y2 - y1) / chord
    offset = chord * (1.0 - bulge * bulge) / (4.0 * bulge)
    center_x = mid_x - unit_y * offset
    center_y = mid_y + unit_x * offset
    radius = math.dist((center_x, center_y), start)
    start_angle = math.atan2(y1 - center_y, x1 - center_x)
    steps = max(2, int(math.ceil(abs(theta) / (math.pi / 36.0))))
    return [
        (
            center_x + radius * math.cos(start_angle + theta * step / steps),
            center_y + radius * math.sin(start_angle + theta * step / steps),
        )
        for step in range(1, steps)
    ]


def extract_lwpolyline_vertices_with_meta(entity_lines: list[str]) -> tuple[list[Point], bool]:
    raw_vertices: list[tuple[float, float, float]] = []
    flags = 0
    pending_x: float | None = None
    pending_y: float | None = None
    pending_bulge = 0.0

    def flush_vertex() -> None:
        nonlocal pending_x, pending_y, pending_bulge
        if pending_x is not None and pending_y is not None:
            raw_vertices.append((pending_x, pending_y, pending_bulge))
        pending_x = None
        pending_y = None
        pending_bulge = 0.0

    for i in range(2, len(entity_lines) - 1, 2):
        code = entity_lines[i].strip()
        value = entity_lines[i + 1].strip()
        if code == "70":
            try:
                flags = int(float(value))
            except ValueError:
                flags = 0
        elif code == "10":
            flush_vertex()
            try:
                pending_x = float(value)
            except ValueError:
                pending_x = None
        elif code == "20":
            try:
                pending_y = float(value)
            except ValueError:
                pending_y = None
        elif code == "42":
            try:
                pending_bulge = float(value)
            except ValueError:
                pending_bulge = 0.0
    flush_vertex()

    closed = bool(flags & 1)
    if len(raw_vertices) > 2 and math.dist(raw_vertices[0][:2], raw_vertices[-1][:2]) < GEOM_EPS:
        raw_vertices = raw_vertices[:-1]
        closed = True
    if len(raw_vertices) < 2:
        return [(x, y) for x, y, _ in raw_vertices], closed

    vertices: list[Point] = []
    segment_count = len(raw_vertices) if closed else len(raw_vertices) - 1
    for index in range(segment_count):
        x1, y1, bulge = raw_vertices[index]
        x2, y2, _ = raw_vertices[(index + 1) % len(raw_vertices)]
        if not vertices:
            vertices.append((x1, y1))
        if abs(bulge) > GEOM_EPS:
            vertices.extend(arc_points((x1, y1), (x2, y2), bulge))
        vertices.append((x2, y2))

    if closed and vertices and math.dist(vertices[0], vertices[-1]) < GEOM_EPS:
        vertices.pop()
    return clean_polygon(vertices), closed


def extract_lwpolyline_vertices(entity_lines: list[str]) -> list[tuple[float, float]]:
    vertices, _ = extract_lwpolyline_vertices_with_meta(entity_lines)
    return vertices


def extract_polyline_vertices_with_meta(
    polyline_entity: list[str],
    vertex_entities: list[list[str]],
) -> tuple[list[Point], bool]:
    flags = 0
    for i in range(2, len(polyline_entity) - 1, 2):
        if polyline_entity[i].strip() != "70":
            continue
        try:
            flags = int(float(polyline_entity[i + 1].strip()))
        except ValueError:
            flags = 0
        break

    raw_vertices: list[tuple[float, float, float]] = []
    for vertex in vertex_entities:
        x_values = dxf_pair_values(vertex, "10")
        y_values = dxf_pair_values(vertex, "20")
        if not x_values or not y_values:
            continue
        try:
            x = float(x_values[0])
            y = float(y_values[0])
        except ValueError:
            continue
        bulge_values = dxf_pair_values(vertex, "42")
        try:
            bulge = float(bulge_values[0]) if bulge_values else 0.0
        except ValueError:
            bulge = 0.0
        raw_vertices.append((x, y, bulge))

    closed = bool(flags & 1)
    if len(raw_vertices) > 2 and math.dist(raw_vertices[0][:2], raw_vertices[-1][:2]) < GEOM_EPS:
        raw_vertices = raw_vertices[:-1]
        closed = True
    if len(raw_vertices) < 2:
        return [(x, y) for x, y, _ in raw_vertices], closed

    vertices: list[Point] = []
    segment_count = len(raw_vertices) if closed else len(raw_vertices) - 1
    for index in range(segment_count):
        x1, y1, bulge = raw_vertices[index]
        x2, y2, _ = raw_vertices[(index + 1) % len(raw_vertices)]
        if not vertices:
            vertices.append((x1, y1))
        if abs(bulge) > GEOM_EPS:
            vertices.extend(arc_points((x1, y1), (x2, y2), bulge))
        vertices.append((x2, y2))

    if closed and vertices and math.dist(vertices[0], vertices[-1]) < GEOM_EPS:
        vertices.pop()
    return clean_polygon(vertices), closed


def extract_hatch_vertices(entity_lines: list[str]) -> list[tuple[float, float]]:
    vertices: list[tuple[float, float]] = []
    expected_vertices: int | None = None
    pending_x: float | None = None

    for i in range(2, len(entity_lines) - 1, 2):
        code = entity_lines[i].strip()
        value = entity_lines[i + 1].strip()
        if code == "93" and expected_vertices is None:
            try:
                expected_vertices = int(value)
            except ValueError:
                expected_vertices = None
        elif expected_vertices is not None and code == "10":
            try:
                pending_x = float(value)
            except ValueError:
                pending_x = None
        elif expected_vertices is not None and code == "20" and pending_x is not None:
            try:
                vertices.append((pending_x, float(value)))
            except ValueError:
                pass
            pending_x = None
            if expected_vertices is not None and len(vertices) >= expected_vertices:
                break

    if len(vertices) > 2 and math.dist(vertices[0], vertices[-1]) < 1e-7:
        vertices = vertices[:-1]
    return vertices


def polygon_area(vertices: list[tuple[float, float]]) -> float:
    if len(vertices) < 3:
        return 0.0
    total = 0.0
    for index, (x1, y1) in enumerate(vertices):
        x2, y2 = vertices[(index + 1) % len(vertices)]
        total += x1 * y2 - x2 * y1
    return abs(total) / 2.0


def polygon_centroid(vertices: list[Point]) -> Point:
    signed_area = polygon_signed_area(vertices)
    if abs(signed_area) < GEOM_EPS:
        xs = [point[0] for point in vertices]
        ys = [point[1] for point in vertices]
        return sum(xs) / len(xs), sum(ys) / len(ys)
    factor = 1.0 / (6.0 * signed_area)
    centroid_x = 0.0
    centroid_y = 0.0
    for index, (x1, y1) in enumerate(vertices):
        x2, y2 = vertices[(index + 1) % len(vertices)]
        cross = x1 * y2 - x2 * y1
        centroid_x += (x1 + x2) * cross
        centroid_y += (y1 + y2) * cross
    return centroid_x * factor, centroid_y * factor


def polygon_signed_area(vertices: list[Point]) -> float:
    if len(vertices) < 3:
        return 0.0
    total = 0.0
    for index, (x1, y1) in enumerate(vertices):
        x2, y2 = vertices[(index + 1) % len(vertices)]
        total += x1 * y2 - x2 * y1
    return total / 2.0


def polygon_bbox(vertices: list[Point]) -> tuple[float, float, float, float]:
    xs = [point[0] for point in vertices]
    ys = [point[1] for point in vertices]
    return min(xs), min(ys), max(xs), max(ys)


def bbox_overlap(
    first: tuple[float, float, float, float],
    second: tuple[float, float, float, float],
) -> bool:
    return (
        first[0] <= second[2] + GEOM_EPS
        and first[2] + GEOM_EPS >= second[0]
        and first[1] <= second[3] + GEOM_EPS
        and first[3] + GEOM_EPS >= second[1]
    )


def point_in_polygon(point: Point, vertices: list[Point]) -> bool:
    x, y = point
    inside = False
    for index, (x1, y1) in enumerate(vertices):
        x2, y2 = vertices[(index + 1) % len(vertices)]
        cross = (x - x1) * (y2 - y1) - (y - y1) * (x2 - x1)
        if (
            abs(cross) < 1e-7
            and min(x1, x2) - GEOM_EPS <= x <= max(x1, x2) + GEOM_EPS
            and min(y1, y2) - GEOM_EPS <= y <= max(y1, y2) + GEOM_EPS
        ):
            return True
        if (y1 > y) != (y2 > y):
            x_intersection = (x2 - x1) * (y - y1) / (y2 - y1) + x1
            if x <= x_intersection + GEOM_EPS:
                inside = not inside
    return inside


def point_in_triangle(point: Point, a: Point, b: Point, c: Point) -> bool:
    def cross(first: Point, second: Point, third: Point) -> float:
        return (second[0] - first[0]) * (third[1] - first[1]) - (
            second[1] - first[1]
        ) * (third[0] - first[0])

    return (
        cross(a, b, point) >= -GEOM_EPS
        and cross(b, c, point) >= -GEOM_EPS
        and cross(c, a, point) >= -GEOM_EPS
    )


def triangulate_polygon(vertices: list[Point]) -> list[list[Point]]:
    work = clean_polygon(vertices[:])
    if len(work) < 3:
        return []
    if polygon_signed_area(work) < 0:
        work.reverse()
    indices = list(range(len(work)))
    triangles: list[list[Point]] = []
    guard = 0
    while len(indices) > 3 and guard < len(work) * len(work):
        guard += 1
        ear_found = False
        for position, current_index in enumerate(indices):
            previous_index = indices[position - 1]
            next_index = indices[(position + 1) % len(indices)]
            a, b, c = work[previous_index], work[current_index], work[next_index]
            if polygon_signed_area([a, b, c]) <= GEOM_EPS:
                continue
            if any(
                point_in_triangle(work[other_index], a, b, c)
                for other_index in indices
                if other_index not in {previous_index, current_index, next_index}
            ):
                continue
            triangles.append([a, b, c])
            del indices[position]
            ear_found = True
            break
        if not ear_found:
            raise RuntimeError("SITE 경계 삼각분할에 실패했습니다.")
    if len(indices) == 3:
        triangles.append([work[indices[0]], work[indices[1]], work[indices[2]]])
    return triangles


def inside_clip_edge(point: Point, edge_start: Point, edge_end: Point) -> bool:
    return (
        (edge_end[0] - edge_start[0]) * (point[1] - edge_start[1])
        - (edge_end[1] - edge_start[1]) * (point[0] - edge_start[0])
    ) >= -GEOM_EPS


def line_intersection(p1: Point, p2: Point, p3: Point, p4: Point) -> Point:
    x1, y1 = p1
    x2, y2 = p2
    x3, y3 = p3
    x4, y4 = p4
    denominator = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
    if abs(denominator) < GEOM_EPS:
        return p2
    px = (
        (x1 * y2 - y1 * x2) * (x3 - x4)
        - (x1 - x2) * (x3 * y4 - y3 * x4)
    ) / denominator
    py = (
        (x1 * y2 - y1 * x2) * (y3 - y4)
        - (y1 - y2) * (x3 * y4 - y3 * x4)
    ) / denominator
    return px, py


def clip_polygon_by_convex(subject: list[Point], clipper: list[Point]) -> list[Point]:
    output = subject[:]
    if polygon_signed_area(clipper) < 0:
        clipper = list(reversed(clipper))
    for index, edge_start in enumerate(clipper):
        edge_end = clipper[(index + 1) % len(clipper)]
        input_polygon = output
        output = []
        if not input_polygon:
            break
        previous = input_polygon[-1]
        previous_inside = inside_clip_edge(previous, edge_start, edge_end)
        for current in input_polygon:
            current_inside = inside_clip_edge(current, edge_start, edge_end)
            if current_inside:
                if not previous_inside:
                    output.append(line_intersection(previous, current, edge_start, edge_end))
                output.append(current)
            elif previous_inside:
                output.append(line_intersection(previous, current, edge_start, edge_end))
            previous = current
            previous_inside = current_inside
        output = clean_polygon(output)
    return output


def polygon_intersection_area(
    subject: list[Point],
    triangles: list[list[Point]],
    triangle_bboxes: list[tuple[float, float, float, float]],
) -> float:
    subject_bbox = polygon_bbox(subject)
    total = 0.0
    for triangle, triangle_bbox in zip(triangles, triangle_bboxes):
        if not bbox_overlap(subject_bbox, triangle_bbox):
            continue
        clipped = clip_polygon_by_convex(subject, triangle)
        if len(clipped) >= 3:
            total += polygon_area(clipped)
    return total


def inspect_dxf(path: Path) -> dict:
    lines = read_text_lines(path)
    entity_counts: Counter[str] = Counter()
    layer_counts: Counter[str] = Counter()
    type_layer_counts: Counter[tuple[str, str]] = Counter()
    site_candidates: list[dict] = []
    hatch_candidates: list[dict] = []
    text_count = 0
    bounds = [float("inf"), float("inf"), float("-inf"), float("-inf")]

    for _, _, entity_type, entity in iter_dxf_entities(lines):
        layer = entity_layer(entity)
        entity_counts[entity_type] += 1
        if layer:
            layer_counts[layer] += 1
            type_layer_counts[(entity_type, layer)] += 1
        if entity_type in {"TEXT", "MTEXT"}:
            text_count += 1
        if entity_type == "LWPOLYLINE":
            vertices = extract_lwpolyline_vertices(entity)
            if vertices:
                for x, y in vertices:
                    bounds[0] = min(bounds[0], x)
                    bounds[1] = min(bounds[1], y)
                    bounds[2] = max(bounds[2], x)
                    bounds[3] = max(bounds[3], y)
                area = polygon_area(vertices)
                layer_upper = layer.upper()
                if "SITE" in layer_upper or "전체구역" in layer or "구역계" in layer:
                    site_candidates.append(
                        {
                            "layer": layer,
                            "vertices": len(vertices),
                            "area": area,
                        }
                    )
                if "해치" in layer or "HATCH" in layer_upper or "대상필지" in layer:
                    hatch_candidates.append(
                        {
                            "layer": layer,
                            "vertices": len(vertices),
                            "area": area,
                        }
                    )
        elif entity_type == "HATCH":
            vertices = extract_hatch_vertices(entity)
            if vertices:
                for x, y in vertices:
                    bounds[0] = min(bounds[0], x)
                    bounds[1] = min(bounds[1], y)
                    bounds[2] = max(bounds[2], x)
                    bounds[3] = max(bounds[3], y)
                area = polygon_area(vertices)
                layer_upper = layer.upper()
                if "해치" in layer or "HATCH" in layer_upper or "대상필지" in layer:
                    hatch_candidates.append(
                        {
                            "layer": layer,
                            "vertices": len(vertices),
                            "area": area,
                        }
                    )

    if not math.isfinite(bounds[0]):
        bounds = [None, None, None, None]

    return {
        "file": str(path),
        "line_count": len(lines),
        "entity_counts": entity_counts.most_common(30),
        "layer_counts": layer_counts.most_common(80),
        "type_layer_counts": [
            {"type": item[0][0], "layer": item[0][1], "count": item[1]}
            for item in type_layer_counts.most_common(120)
        ],
        "site_candidate_count": len(site_candidates),
        "hatch_candidate_count": len(hatch_candidates),
        "site_candidates": site_candidates[:200],
        "hatch_candidates": hatch_candidates[:500],
        "text_count": text_count,
        "bounds": bounds,
    }


def normalize_parcel_no(value) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    text = str(value).strip().replace(" ", "")
    text = text.replace("－", "-").replace("–", "-").replace("—", "-")
    if text.endswith(".0"):
        text = text[:-2]
    return text


def parcel_no_to_pnu(parcel_no: str, legal_dong_code: str) -> str | None:
    code = re.sub(r"\D", "", legal_dong_code or "")
    if len(code) != 10:
        return None
    text = normalize_parcel_no(parcel_no)
    if not text:
        return None
    is_mountain = text.startswith("산")
    body = text[1:] if is_mountain else text
    if "-" in body:
        main_text, sub_text = body.split("-", 1)
    else:
        main_text, sub_text = body, "0"
    if not main_text.isdigit() or not sub_text.isdigit():
        return None
    return f"{code}{'2' if is_mountain else '1'}{int(main_text):04d}{int(sub_text):04d}"


def split_legal_location(ld_code_name: str | None) -> tuple[str, str]:
    tokens = str(ld_code_name or "").split()
    myeon = ""
    ri = ""
    for token in tokens:
        if token.endswith(("읍", "면", "동")):
            myeon = token
    for token in reversed(tokens):
        if token.endswith("리"):
            ri = token
            break
    return myeon, ri


def first_xml_text(node: ET.Element, *names: str) -> str:
    for name in names:
        child = node.find(name)
        if child is not None and child.text is not None:
            return child.text.strip()
    return ""


def parse_vworld_ladfrl_xml(xml_text: str) -> dict | None:
    root = ET.fromstring(xml_text)
    error = root.find(".//error")
    if error is not None:
        message = first_xml_text(error, "message", "msg", "errorMessage")
        code = first_xml_text(error, "code", "errorCode")
        raise RuntimeError(f"V-World 응답 오류 {code or ''} {message or ''}".strip())
    items = root.findall(".//ladfrlVOList")
    if not items:
        return None
    item = items[0]
    pnu = first_xml_text(item, "pnu")
    ld_code_name = first_xml_text(item, "ldCodeNm")
    myeon, ri = split_legal_location(ld_code_name)
    return {
        "pnu": pnu,
        "myeon": myeon,
        "ri": ri,
        "land_category": first_xml_text(item, "lndcgrCodeNm", "lndcgrCode"),
        "ledger_area": first_xml_text(item, "lndpclAr"),
        "owner_type": first_xml_text(item, "posesnSeCodeNm", "posesnSeCode"),
        "register_type": first_xml_text(item, "regstrSeCodeNm", "regstrSeCode"),
        "last_update": first_xml_text(item, "lastUpdtDt"),
        "legal_location": ld_code_name,
    }


def fetch_vworld_ladfrl_record(
    pnu: str,
    api_key: str,
    domain: str = "",
) -> dict | None:
    params = {
        "format": "xml",
        "pnu": pnu,
        "key": api_key.strip(),
    }
    if domain.strip():
        params["domain"] = domain.strip()
    url = f"{VWORLD_LADFRL_URL}?{urllib.parse.urlencode(params)}"
    request = urllib.request.Request(url, headers={"User-Agent": "L-JijeokChecker/0.1"})
    with urllib.request.urlopen(request, timeout=VWORLD_TIMEOUT_SECONDS) as response:
        xml_text = response.read().decode("utf-8", errors="replace")
    record = parse_vworld_ladfrl_xml(xml_text)
    if record:
        record["pnu"] = record.get("pnu") or pnu
    return record


def strip_markup(text: str) -> str:
    text = re.sub(r"<[^>]+>", "", str(text or ""))
    return (
        text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .strip()
    )


def legal_code_candidates_from_json(value) -> list[str]:
    candidates: list[str] = []
    if isinstance(value, dict):
        for key, item in value.items():
            key_text = str(key).lower()
            if isinstance(item, str):
                digits = re.sub(r"\D", "", item)
                if len(digits) == 10 and (
                    "code" in key_text
                    or key_text in {"id", "emd_cd", "li_cd", "bjd_cd", "legalcode"}
                ):
                    candidates.append(digits)
            candidates.extend(legal_code_candidates_from_json(item))
    elif isinstance(value, list):
        for item in value:
            candidates.extend(legal_code_candidates_from_json(item))
    return list(dict.fromkeys(candidates))


def district_items_from_vworld_json(data: dict) -> list[dict]:
    response = data.get("response", {}) if isinstance(data, dict) else {}
    status = str(response.get("status", "")).upper()
    if status and status not in {"OK", "NOT_FOUND"}:
        error = response.get("error", {})
        message = error.get("text") or error.get("message") or status
        raise RuntimeError(f"V-World 행정구역 검색 오류: {message}")
    result = response.get("result", {})
    items = result.get("items", []) if isinstance(result, dict) else []
    if isinstance(items, dict):
        items = items.get("item", [])
    if isinstance(items, dict):
        items = [items]
    return items if isinstance(items, list) else []


def parse_vworld_district_search_json(json_text: str, query: str) -> dict | None:
    data = json.loads(json_text)
    items = district_items_from_vworld_json(data)
    if not items:
        return None
    compact_query = re.sub(r"\s+", "", query)
    parsed: list[dict] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        title = strip_markup(item.get("title") or item.get("address") or item.get("name") or "")
        codes = legal_code_candidates_from_json(item)
        for code in codes:
            parsed.append({"code": code, "title": title, "raw": item})
    if not parsed:
        return None

    def score(candidate: dict) -> tuple[int, int]:
        compact_title = re.sub(r"\s+", "", candidate.get("title") or "")
        exact = compact_title == compact_query
        contains = compact_query and (
            compact_title.endswith(compact_query) or compact_query.endswith(compact_title)
        )
        return (0 if exact else 1 if contains else 2, len(compact_title))

    return sorted(parsed, key=score)[0]


def fetch_vworld_legal_dong_code(
    admin_name: str,
    api_key: str,
    domain: str = "",
) -> dict | None:
    query = re.sub(r"\s+", " ", admin_name or "").strip()
    if not query:
        return None
    categories = ["L4", "L3"]
    last_error: Exception | None = None
    for category in categories:
        params = {
            "service": "search",
            "request": "search",
            "version": "2.0",
            "format": "json",
            "type": "DISTRICT",
            "category": category,
            "size": "20",
            "query": query,
            "key": api_key.strip(),
        }
        if domain.strip():
            params["domain"] = domain.strip()
        url = f"{VWORLD_SEARCH_URL}?{urllib.parse.urlencode(params)}"
        request = urllib.request.Request(url, headers={"User-Agent": "L-JijeokChecker/0.1"})
        try:
            with urllib.request.urlopen(request, timeout=VWORLD_TIMEOUT_SECONDS) as response:
                json_text = response.read().decode("utf-8", errors="replace")
            result = parse_vworld_district_search_json(json_text, query)
        except Exception as exc:
            last_error = exc
            continue
        if result:
            result["query"] = query
            result["category"] = category
            return result
    if last_error:
        raise last_error
    return None


def parcel_no_for_address(parcel_no: str) -> str:
    text = normalize_parcel_no(parcel_no)
    if text.startswith("산") and not text.startswith("산 "):
        return f"산 {text[1:]}"
    return text


def parse_vworld_address_json(json_text: str) -> dict | None:
    data = json.loads(json_text)
    response = data.get("response", {}) if isinstance(data, dict) else {}
    status = str(response.get("status", "")).upper()
    if status and status != "OK":
        error = response.get("error", {})
        message = error.get("text") or error.get("message") or status
        if status == "NOT_FOUND":
            return None
        raise RuntimeError(f"V-World 주소검색 오류: {message}")
    refined = response.get("refined", {}) if isinstance(response, dict) else {}
    structure = refined.get("structure", {}) if isinstance(refined, dict) else {}
    pnu = ""
    for key in ("level4LC", "level4AC"):
        value = re.sub(r"\D", "", str(structure.get(key, "")))
        if len(value) >= 19:
            pnu = value[:19]
            break
    if not pnu:
        return None
    return {
        "pnu": pnu,
        "legal_dong_code": pnu[:10],
        "title": refined.get("text", ""),
        "structure": structure,
    }


def fetch_vworld_pnu_by_address(
    admin_name: str,
    parcel_no: str,
    api_key: str,
    domain: str = "",
) -> dict | None:
    admin_text = re.sub(r"\s+", " ", admin_name or "").strip()
    address = f"{admin_text} {parcel_no_for_address(parcel_no)}".strip()
    if not address:
        return None
    params = {
        "service": "address",
        "request": "getcoord",
        "version": "2.0",
        "crs": "epsg:4326",
        "address": address,
        "refine": "true",
        "simple": "false",
        "format": "json",
        "type": "parcel",
        "key": api_key.strip(),
    }
    if domain.strip():
        params["domain"] = domain.strip()
    url = f"{VWORLD_ADDRESS_URL}?{urllib.parse.urlencode(params)}"
    request = urllib.request.Request(url, headers={"User-Agent": "L-JijeokChecker/0.1"})
    with urllib.request.urlopen(request, timeout=VWORLD_TIMEOUT_SECONDS) as response:
        json_text = response.read().decode("utf-8", errors="replace")
    result = parse_vworld_address_json(json_text)
    if result:
        result["query_address"] = address
    return result


def looks_like_incomplete_admin_name(admin_name: str) -> bool:
    text = re.sub(r"\s+", " ", admin_name or "").strip()
    if not text:
        return True
    tokens = text.split()
    compact = text.replace(" ", "")
    has_city_county_gu = any(token.endswith(("시", "군", "구")) for token in tokens)
    has_eup_myeon = "읍" in compact or "면" in compact
    has_ri = compact.endswith("리") or "리" in compact
    return has_eup_myeon and has_ri and not has_city_county_gu


def resolve_vworld_legal_dong_codes(
    admin_names: list[str],
    api_key: str,
    domain: str = "",
) -> tuple[dict[str, dict], list[str]]:
    records: dict[str, dict] = {}
    errors: list[str] = []
    unique_names = sorted({name.strip() for name in admin_names if name and name.strip()})
    for name in unique_names:
        if looks_like_incomplete_admin_name(name):
            errors.append(
                f"{name}: 시/군/구가 빠진 행정구역명입니다. 예) 경기도 연천군 연천읍 읍내리"
            )
            continue
        try:
            record = fetch_vworld_legal_dong_code(name, api_key, domain)
        except Exception as exc:
            errors.append(f"{name}: {exc}")
            if isinstance(exc, urllib.error.URLError):
                break
            continue
        if not record:
            errors.append(
                f"{name}: 법정동코드 검색 결과 없음. 시/군/구까지 포함한 전체 행정구역명인지 확인해주세요."
            )
            continue
        records[name] = record
    return records, errors


def resolve_vworld_legal_dong_codes_from_entries(
    entries: list[dict],
    api_key: str,
    domain: str = "",
) -> tuple[dict[str, dict], list[str]]:
    grouped: dict[str, list[dict]] = defaultdict(list)
    for entry in entries:
        admin_name = (entry.get("admin_name") or "").strip()
        if admin_name:
            grouped[admin_name].append(entry)

    records: dict[str, dict] = {}
    errors: list[str] = []
    for admin_name, group in sorted(grouped.items()):
        if looks_like_incomplete_admin_name(admin_name):
            errors.append(
                f"{admin_name}: 시/군/구가 빠진 행정구역명입니다. 예) 경기도 연천군 연천읍 읍내리"
            )
            continue

        district_error = ""
        try:
            record = fetch_vworld_legal_dong_code(admin_name, api_key, domain)
        except Exception as exc:
            record = None
            district_error = str(exc)
            if isinstance(exc, urllib.error.URLError):
                errors.append(f"{admin_name}: {exc}")
                break

        if record:
            records[admin_name] = record
            continue

        address_errors: list[str] = []
        sample_entries = sorted(
            group,
            key=lambda item: (natural_parcel_key(item.get("parcel_no", "")), item.get("parcel_index", 0)),
        )
        for entry in sample_entries[:12]:
            parcel_no = entry.get("parcel_no", "")
            try:
                address_result = fetch_vworld_pnu_by_address(
                    admin_name,
                    parcel_no,
                    api_key,
                    domain,
                )
            except Exception as exc:
                address_errors.append(f"{parcel_no}: {exc}")
                if isinstance(exc, urllib.error.URLError):
                    break
                continue
            if not address_result:
                address_errors.append(f"{parcel_no}: 주소검색 결과 없음")
                continue
            records[admin_name] = {
                "code": address_result["legal_dong_code"],
                "title": address_result.get("title") or admin_name,
                "category": "ADDRESS",
                "sample_pnu": address_result.get("pnu", ""),
                "sample_parcel": parcel_no,
            }
            break

        if admin_name not in records:
            preview_parts = []
            if district_error:
                preview_parts.append(f"행정구역검색: {district_error}")
            if address_errors:
                preview_parts.append("주소검색: " + "; ".join(address_errors[:3]))
            detail = " / ".join(preview_parts)
            errors.append(
                f"{admin_name}: 법정동코드 확인 실패. 행정구역 TEXT와 지번이 실제 주소와 맞는지 확인해주세요."
                + (f" ({detail})" if detail else "")
            )
    return records, errors


def load_vworld_land_records(
    parcel_numbers: list[str],
    api_key: str,
    legal_dong_code: str,
    domain: str = "",
) -> tuple[dict[str, dict], dict]:
    records: dict[str, dict] = {}
    errors: list[str] = []
    attempted = 0
    unique_parcels = sorted({normalize_parcel_no(value) for value in parcel_numbers if value}, key=natural_parcel_key)
    for parcel_no in unique_parcels:
        pnu = parcel_no_to_pnu(parcel_no, legal_dong_code)
        if not pnu:
            errors.append(f"{parcel_no}: PNU 생성 실패")
            continue
        attempted += 1
        try:
            record = fetch_vworld_ladfrl_record(pnu, api_key, domain)
        except Exception as exc:
            errors.append(f"{parcel_no}: {exc}")
            if isinstance(exc, urllib.error.URLError):
                break
            continue
        if not record:
            errors.append(f"{parcel_no}: 조회 결과 없음")
            continue
        ledger_area = numeric_value(record.get("ledger_area"))
        records[parcel_no] = {
            "myeon": record.get("myeon", ""),
            "ri": record.get("ri", ""),
            "land_category": record.get("land_category", ""),
            "ledger_area": ledger_area if ledger_area is not None else record.get("ledger_area", ""),
            "owner_type": record.get("owner_type", ""),
            "owner_name": "",
            "address": "",
            "pnu": record.get("pnu", pnu),
            "register_type": record.get("register_type", ""),
            "last_update": record.get("last_update", ""),
            "legal_location": record.get("legal_location", ""),
            "vworld_matched": True,
        }
    return records, {
        "source": "V-World 토지임야정보",
        "legal_dong_code": legal_dong_code,
        "requested_count": len(unique_parcels),
        "attempted_count": attempted,
        "record_count": len(records),
        "error_count": len(errors),
        "errors": errors[:30],
    }


def parcel_no_from_text(text: str) -> str | None:
    cleaned = text.strip().replace(" ", "")
    match = re.match(r"^(산)?\d+(?:-\d+)?", cleaned)
    return match.group(0) if match else None


def normalize_header_text(value) -> str:
    return str(value).replace("\n", "").replace(" ", "").strip() if value else ""


def header_alias_map() -> dict[str, str]:
    aliases: dict[str, str] = {}
    for key, names in HEADER_ALIASES.items():
        for name in names:
            aliases[name.replace(" ", "")] = key
    return aliases


def numeric_value(value) -> float | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip().replace(",", "")
    if not text:
        return None
    if text.startswith("="):
        formula_body = text[1:].strip()
        if not re.fullmatch(r"[0-9.\s+\-*/()]+", formula_body):
            return None
        try:
            return float(eval(formula_body, {"__builtins__": {}}, {}))
        except Exception:
            return None
    try:
        return float(text)
    except ValueError:
        return None


def dxf_text_content(entity_lines: list[str], entity_type: str) -> str:
    text_parts = dxf_pair_values(entity_lines, "1")
    if entity_type == "MTEXT":
        text_parts = dxf_pair_values(entity_lines, "3") + text_parts
    text = decode_dxf_unicode("".join(text_parts))
    text = text.replace("\\P", " ").replace("\\~", " ").strip()
    return re.sub(r"\s+", " ", text)


def dxf_text_point(entity_lines: list[str]) -> Point | None:
    x_values = dxf_pair_values(entity_lines, "10")
    y_values = dxf_pair_values(entity_lines, "20")
    if not x_values or not y_values:
        return None
    try:
        return float(x_values[0]), float(y_values[0])
    except ValueError:
        return None


def polygon_identity(vertices: list[Point]) -> tuple[tuple[float, float], ...]:
    return tuple((round(x, 3), round(y, 3)) for x, y in clean_polygon(vertices))


def read_admin_regions_from_dxf(path: Path, admin_layer: str = ADMIN_REGION_LAYER) -> dict:
    if not admin_layer:
        return {"layer": "", "regions": [], "texts": [], "text_count": 0, "region_count": 0}
    lines = read_text_lines(path)
    raw_regions: list[dict] = []
    texts: list[dict] = []
    seen_polygons: set[tuple[tuple[float, float], ...]] = set()

    for _, _, entity_type, entity in iter_dxf_entities(lines):
        layer = entity_layer(entity)
        if layer != admin_layer:
            continue
        if entity_type == "LWPOLYLINE":
            vertices, _ = extract_lwpolyline_vertices_with_meta(entity)
            if len(vertices) < 3:
                continue
            key = polygon_identity(vertices)
            if key in seen_polygons:
                continue
            seen_polygons.add(key)
            raw_regions.append(
                {
                    "name": "",
                    "vertices": vertices,
                    "area": polygon_area(vertices),
                    "bbox": polygon_bbox(vertices),
                }
            )
        elif entity_type in {"TEXT", "MTEXT"}:
            text = dxf_text_content(entity, entity_type)
            point = dxf_text_point(entity)
            if text and point:
                texts.append({"name": text, "point": point})

    for text_item in texts:
        point = text_item["point"]
        candidates = []
        for index, region in enumerate(raw_regions):
            min_x, min_y, max_x, max_y = region["bbox"]
            if (
                min_x - GEOM_EPS <= point[0] <= max_x + GEOM_EPS
                and min_y - GEOM_EPS <= point[1] <= max_y + GEOM_EPS
                and point_in_polygon(point, region["vertices"])
            ):
                candidates.append((region["area"], index))
        if candidates:
            _, region_index = min(candidates)
            raw_regions[region_index]["name"] = text_item["name"]

    regions = [region for region in raw_regions if region["name"]]
    if not regions and len(texts) == 1:
        regions = [
            {
                "name": texts[0]["name"],
                "vertices": None,
                "area": 0.0,
                "bbox": None,
            }
        ]
    return {
        "layer": admin_layer,
        "regions": regions,
        "texts": texts,
        "text_count": len(texts),
        "region_count": len(regions),
    }


def admin_region_name_for_point(point: Point, admin_data: dict) -> str:
    regions = admin_data.get("regions", [])
    bounded_regions = [region for region in regions if region.get("vertices")]
    for region in sorted(bounded_regions, key=lambda item: item.get("area", 0.0)):
        min_x, min_y, max_x, max_y = region["bbox"]
        if (
            min_x - GEOM_EPS <= point[0] <= max_x + GEOM_EPS
            and min_y - GEOM_EPS <= point[1] <= max_y + GEOM_EPS
            and point_in_polygon(point, region["vertices"])
        ):
            return region["name"]
    if len(regions) == 1 and not regions[0].get("vertices"):
        return regions[0]["name"]
    return ""


def is_site_boundary_layer(layer: str) -> bool:
    return "SITE" in layer.upper() or "전체구역" in layer or "구역계" in layer


def assign_site_boundary_text_names(site_boundaries: list[dict], site_texts: list[CadastralText]) -> None:
    if not site_texts:
        return

    assigned_text_indices: set[int] = set()
    site_text_names: dict[int, list[str]] = defaultdict(list)
    for text_index, text in enumerate(site_texts):
        point_x, point_y = text.point
        containing_sites = []
        for site_index, site in enumerate(site_boundaries):
            min_x, min_y, max_x, max_y = site["bbox"]
            if not (
                min_x - GEOM_EPS <= point_x <= max_x + GEOM_EPS
                and min_y - GEOM_EPS <= point_y <= max_y + GEOM_EPS
                and point_in_polygon(text.point, site["vertices"])
            ):
                continue
            containing_sites.append((site["area"], site_index))
        if not containing_sites:
            continue
        _, site_index = min(containing_sites)
        site_text_names[site_index].append(text.text)
        assigned_text_indices.add(text_index)

    empty_site_indices = [
        index for index, site in enumerate(site_boundaries) if not site_text_names.get(index)
    ]
    remaining_texts = [
        (index, text)
        for index, text in enumerate(site_texts)
        if index not in assigned_text_indices
    ]
    if empty_site_indices and len(empty_site_indices) == len(remaining_texts):
        candidates = []
        for text_index, text in remaining_texts:
            text_x, text_y = text.point
            for site_index in empty_site_indices:
                center_x, center_y = polygon_centroid(site_boundaries[site_index]["vertices"])
                distance = math.hypot(text_x - center_x, text_y - center_y)
                candidates.append((distance, site_index, text_index, text.text))
        used_sites: set[int] = set()
        used_texts: set[int] = set()
        for _, site_index, text_index, text_name in sorted(candidates):
            if site_index in used_sites or text_index in used_texts:
                continue
            site_text_names[site_index].append(text_name)
            used_sites.add(site_index)
            used_texts.add(text_index)

    for site_index, names in site_text_names.items():
        clean_names = [name.strip() for name in names if name and name.strip()]
        if clean_names:
            site_boundaries[site_index]["text_name"] = clean_names[0]
            site_boundaries[site_index]["text_names"] = clean_names


def read_dxf_cadastral_components(
    path: Path,
    *,
    boundary_layer: str = "",
    boundary_aliases: set[str] | None = None,
    parcel_layer: str = "연속지적도",
    label_layer: str = "연속지적도",
) -> tuple[list[dict], list[CadastralParcel], dict[str, list[int]]]:
    lines = read_text_lines(path)
    site_boundaries: list[dict] = []
    parcels: list[CadastralParcel] = []
    texts: list[CadastralText] = []
    site_texts: list[CadastralText] = []

    def is_boundary(layer: str) -> bool:
        if boundary_layer:
            return layer == boundary_layer
        return is_site_boundary_layer(layer) or layer in (boundary_aliases or ())

    def add_polygon_entity(layer: str, vertices: list[Point]) -> None:
        if len(vertices) < 3:
            return
        if is_boundary(layer):
            site_boundaries.append(
                {
                    "name": f"{layer}_{len(site_boundaries) + 1}",
                    "layer": layer,
                    "vertices": vertices,
                    "area": polygon_area(vertices),
                    "bbox": polygon_bbox(vertices),
                    "order": len(site_boundaries) + 1,
                }
            )
        elif layer == parcel_layer:
            parcels.append(
                CadastralParcel(
                    vertices=vertices,
                    area=polygon_area(vertices),
                    bbox=polygon_bbox(vertices),
                )
            )

    records = list(iter_dxf_entities(lines))
    record_index = 0
    while record_index < len(records):
        _, _, entity_type, entity = records[record_index]
        layer = entity_layer(entity)
        if entity_type == "LWPOLYLINE":
            vertices, _ = extract_lwpolyline_vertices_with_meta(entity)
            add_polygon_entity(layer, vertices)
        elif entity_type == "POLYLINE":
            vertex_entities: list[list[str]] = []
            scan_index = record_index + 1
            while scan_index < len(records):
                _, _, child_type, child_entity = records[scan_index]
                if child_type == "VERTEX":
                    vertex_entities.append(child_entity)
                elif child_type == "SEQEND":
                    break
                else:
                    break
                scan_index += 1
            vertices, _ = extract_polyline_vertices_with_meta(entity, vertex_entities)
            add_polygon_entity(layer, vertices)
            record_index = scan_index
        elif entity_type in {"TEXT", "MTEXT"}:
            text = dxf_text_content(entity, entity_type)
            point = dxf_text_point(entity)
            if not text or not point:
                record_index += 1
                continue
            if layer == label_layer:
                texts.append(CadastralText(text=text, point=point, parcel_no=parcel_no_from_text(text)))
            elif is_boundary(layer):
                site_texts.append(CadastralText(text=text, point=point, parcel_no=None))
        record_index += 1

    if not site_boundaries:
        raise RuntimeError("대상지 경계를 찾지 못했습니다. 레이어 목록에서 구역계로 쓸 폴리라인 레이어를 선택해주세요.")

    assign_site_boundary_text_names(site_boundaries, site_texts)

    label_to_indices: dict[str, list[int]] = defaultdict(list)
    for text in texts:
        if not text.parcel_no:
            continue
        point_x, point_y = text.point
        candidates = []
        for index, parcel in enumerate(parcels):
            min_x, min_y, max_x, max_y = parcel.bbox
            if (
                min_x - GEOM_EPS <= point_x <= max_x + GEOM_EPS
                and min_y - GEOM_EPS <= point_y <= max_y + GEOM_EPS
                and point_in_polygon(text.point, parcel.vertices)
            ):
                candidates.append((parcel.area, index))
        if not candidates:
            continue
        _, parcel_index = min(candidates)
        if parcels[parcel_index].label is None:
            parcels[parcel_index].label = text.parcel_no
            parcels[parcel_index].raw_label = text.text
            parcels[parcel_index].label_point = text.point
            label_to_indices[text.parcel_no].append(parcel_index)

    return site_boundaries, parcels, label_to_indices


def active_site_boundaries(
    site_boundaries: list[dict],
    parcels: list[CadastralParcel],
) -> list[dict]:
    active: list[dict] = []
    for site in site_boundaries:
        triangles = triangulate_polygon(site["vertices"])
        if not triangles:
            continue
        triangle_bboxes = [polygon_bbox(triangle) for triangle in triangles]
        label_count = 0
        included_area = 0.0
        for parcel in parcels:
            if not parcel.label:
                continue
            area = polygon_intersection_area(parcel.vertices, triangles, triangle_bboxes)
            if area > 0.05:
                label_count += 1
                included_area += area
        site = dict(site)
        site["label_count"] = label_count
        site["included_area"] = included_area
        site["triangles"] = triangles
        site["triangle_bboxes"] = triangle_bboxes
        if label_count > 0:
            active.append(site)
    return active


def read_dxf_cadastral_data(path: Path) -> tuple[list[Point], list[CadastralParcel], dict[str, list[int]]]:
    site_boundaries, parcels, label_to_indices = read_dxf_cadastral_components(path)
    active_sites = active_site_boundaries(site_boundaries, parcels)
    if active_sites:
        site_boundary = active_sites[0]["vertices"]
    else:
        site_boundary = max(site_boundaries, key=lambda item: item["area"])["vertices"]
    return site_boundary, parcels, label_to_indices


def no_decimal_area(area: float) -> int:
    return int(math.floor(area + 0.5))


def is_full_inclusion(full_area: float, included_area: float) -> bool:
    tolerance = max(0.5, full_area * 0.000001)
    return included_area >= full_area - tolerance


def choose_review_area(
    candidates: list[dict],
    expected_area: float | None,
    ledger_area: float | None,
) -> dict:
    usable_candidates = [candidate for candidate in candidates if candidate["included_area"] > 0.05]
    if not usable_candidates:
        return {
            "review_area": None,
            "difference_base": expected_area,
            "mode": "미매칭",
            "candidate_count": 0,
            "selected_count": 0,
        }

    for candidate in usable_candidates:
        if candidate["is_full"]:
            candidate["review_value"] = (
                ledger_area if ledger_area is not None else round(candidate["full_area"], 10)
            )
            candidate["mode"] = "완전편입"
        else:
            candidate["review_value"] = no_decimal_area(candidate["included_area"])
            candidate["mode"] = "부분편입"

    if expected_area is None:
        selected = usable_candidates
    elif len(usable_candidates) <= 10:
        selected = usable_candidates
        best_total = sum(candidate["review_value"] for candidate in usable_candidates)
        best_diff = abs(best_total - expected_area)
        for mask in range(1, 1 << len(usable_candidates)):
            subset = [
                usable_candidates[index]
                for index in range(len(usable_candidates))
                if mask & (1 << index)
            ]
            total = sum(candidate["review_value"] for candidate in subset)
            diff = abs(total - expected_area)
            if diff < best_diff:
                selected = subset
                best_total = total
                best_diff = diff
    else:
        selected = [
            min(
                usable_candidates,
                key=lambda candidate: abs(candidate["review_value"] - expected_area),
            )
        ]

    review_area = sum(candidate["review_value"] for candidate in selected)
    mode = "완전편입" if all(candidate["mode"] == "완전편입" for candidate in selected) else "부분편입"
    return {
        "review_area": review_area,
        "difference_base": expected_area,
        "mode": mode,
        "candidate_count": len(usable_candidates),
        "selected_count": len(selected),
        "full_count": sum(1 for candidate in selected if candidate["mode"] == "완전편입"),
        "partial_count": sum(1 for candidate in selected if candidate["mode"] == "부분편입"),
    }


def find_header_columns(ws) -> dict[str, int]:
    aliases = header_alias_map()
    for row in range(1, min(ws.max_row, 30) + 1):
        found: dict[str, int] = {}
        for cell in ws[row]:
            value = normalize_header_text(cell.value)
            key = aliases.get(value)
            if key:
                found[key] = cell.column
        if "parcel_no" in found and ("review_area" in found or "applied_area" in found):
            found["header_row"] = row
            return found
    raise RuntimeError(f"'{ws.title}' 시트에서 지번/검토면적/적용면적 헤더를 찾지 못했습니다.")


def find_land_record_columns(ws) -> dict[str, int] | None:
    aliases = header_alias_map()
    for row in range(1, min(ws.max_row, 60) + 1):
        found: dict[str, int] = {}
        for cell in ws[row]:
            value = normalize_header_text(cell.value)
            key = aliases.get(value)
            if key:
                found[key] = cell.column
        if "parcel_no" in found and (
            "ledger_area" in found
            or "owner_name" in found
            or "owner_type" in found
            or "address" in found
        ):
            found["header_row"] = row
            return found
    return None


def populate_dobido_review_areas(wb, dxf_path: Path) -> dict:
    site_boundary, parcels, label_to_indices = read_dxf_cadastral_data(dxf_path)
    triangles = triangulate_polygon(site_boundary)
    if not triangles:
        raise RuntimeError("SITE 경계 면적 계산에 실패했습니다.")
    triangle_bboxes = [polygon_bbox(triangle) for triangle in triangles]

    ws = detail_sheet(wb)
    columns = find_header_columns(ws)
    header_row = columns["header_row"]
    parcel_col = columns["parcel_no"]
    ledger_area_col = columns.get("ledger_area")
    input_area_col = columns.get("input_area")
    review_area_col = columns.get("applied_area") or columns.get("review_area")
    ri_col = columns.get("ri")

    area_cache: dict[int, float] = {}
    missing: list[str] = []
    written_rows: list[dict] = []
    orange_fill = PatternFill("solid", fgColor="F4B183")
    full_count = 0
    partial_count = 0
    orange_count = 0
    sum_row = None

    for row in range(header_row + 1, ws.max_row + 1):
        marker = ws.cell(row, 1).value
        parcel_no = normalize_parcel_no(ws.cell(row, parcel_col).value)
        if marker and ("합" in str(marker) or "총" in str(marker)):
            sum_row = row
            start_row = header_row + 1
            end_row = row - 1
            ws.cell(row, review_area_col).value = (
                f"=SUBTOTAL(109,{get_column_letter(review_area_col)}{start_row}:"
                f"{get_column_letter(review_area_col)}{end_row})"
            )
            continue
        if not parcel_no:
            continue

        candidates = []
        for parcel_index in label_to_indices.get(parcel_no, []):
            if parcel_index not in area_cache:
                area_cache[parcel_index] = polygon_intersection_area(
                    parcels[parcel_index].vertices,
                    triangles,
                    triangle_bboxes,
                )
            included_area = area_cache[parcel_index]
            full_area = parcels[parcel_index].area
            candidates.append(
                {
                    "parcel_index": parcel_index,
                    "included_area": included_area,
                    "full_area": full_area,
                    "is_full": is_full_inclusion(full_area, included_area),
                }
            )

        ledger_area = (
            numeric_value(ws.cell(row, ledger_area_col).value) if ledger_area_col else None
        )
        expected_area = (
            numeric_value(ws.cell(row, input_area_col).value) if input_area_col else None
        )
        review_choice = choose_review_area(candidates, expected_area, ledger_area)
        review_area = review_choice["review_area"]
        cell = ws.cell(row, review_area_col)
        normal_fill = copy(ws.cell(row, input_area_col).fill) if input_area_col else copy(cell.fill)
        if review_area is not None:
            cell.value = review_area
            if review_choice["mode"] == "완전편입":
                cell.number_format = "#,##0.##########"
                full_count += 1
            else:
                cell.number_format = "#,##0"
                partial_count += 1

            difference = (
                review_area - expected_area if expected_area is not None else None
            )
            if (
                review_choice["mode"] != "완전편입"
                and difference is not None
                and abs(difference) > 0.05
            ):
                cell.fill = orange_fill
                orange_count += 1
            else:
                cell.fill = normal_fill

            written_rows.append(
                {
                    "row": row,
                    "ri": ws.cell(row, ri_col).value if ri_col else "",
                    "parcel_no": parcel_no,
                    "ledger_area": ledger_area,
                    "input_area": expected_area,
                    "review_area": review_area,
                    "difference": difference,
                    "mode": review_choice["mode"],
                    "candidate_count": review_choice["candidate_count"],
                    "selected_count": review_choice["selected_count"],
                }
            )
        else:
            cell.value = None
            cell.fill = normal_fill
            missing.append(parcel_no)

    if sum_row:
        sync_detail_formula_ranges(wb, ws.title, columns, header_row, sum_row)

    total_review_area = sum(row["review_area"] for row in written_rows)
    total_input_area = sum(
        row["input_area"] for row in written_rows if row["input_area"] is not None
    )
    top_differences = sorted(
        [row for row in written_rows if row["difference"] is not None],
        key=lambda row: abs(row["difference"]),
        reverse=True,
    )[:30]
    return {
        "sheet": ws.title,
        "header_row": header_row,
        "review_area_col": review_area_col,
        "row_count": len(written_rows) + len(missing),
        "written_count": len(written_rows),
        "missing_count": len(missing),
        "missing": missing[:100],
        "site_area": round(polygon_area(site_boundary), 1),
        "total_review_area": round(total_review_area, 1),
        "total_input_area": round(total_input_area, 1),
        "diff_review_minus_site": round(total_review_area - polygon_area(site_boundary), 1),
        "diff_review_minus_input": round(total_review_area - total_input_area, 1),
        "top_differences": top_differences,
        "labeled_parcel_count": sum(1 for parcel in parcels if parcel.label),
        "dxf_parcel_count": len(parcels),
        "full_count": full_count,
        "partial_count": partial_count,
        "orange_count": orange_count,
    }


def land_category_from_label(raw_label: str | None, parcel_no: str) -> str:
    if not raw_label:
        return ""
    text = raw_label.replace(" ", "")
    if text.startswith(parcel_no):
        suffix = text[len(parcel_no) :]
    else:
        suffix = re.sub(r"^(산)?\d+(?:-\d+)?", "", text)
    if not suffix:
        return ""
    code = suffix[0]
    category_map = {
        "전": "전",
        "답": "답",
        "구": "구거",
        "대": "대지",
        "임": "임야",
        "공": "공원",
        "도": "도로",
        "제": "제방",
        "하": "하천",
        "천": "하천",
        "잡": "잡종지",
        "유": "유지",
        "수": "수도용지",
        "주": "주차장",
    }
    return category_map.get(code, suffix)


def natural_parcel_key(parcel_no: str) -> tuple:
    text = parcel_no.replace("산", "")
    numbers = [int(part) for part in re.findall(r"\d+", text)]
    first = numbers[0] if numbers else 0
    second = numbers[1] if len(numbers) > 1 else 0
    return (0 if parcel_no.startswith("산") else 1, first, second, parcel_no)


def parcel_record_key(parcel_no: str, parcel_index: int) -> str:
    return f"{normalize_parcel_no(parcel_no)}@@{parcel_index}"


def normalize_admin_code_map(code_map: dict | None) -> dict[str, str]:
    normalized: dict[str, str] = {}
    for name, code in (code_map or {}).items():
        admin_name = str(name or "").strip()
        digits = re.sub(r"\D", "", str(code or ""))
        if admin_name and len(digits) == 10:
            normalized[admin_name] = digits
    return normalized


def included_parcel_numbers_from_dxf(dxf_path: Path) -> list[str]:
    site_boundaries, parcels, label_to_indices = read_dxf_cadastral_components(dxf_path)
    active_sites = active_site_boundaries(site_boundaries, parcels)
    if not active_sites:
        raise RuntimeError("구역계 내부에서 편입 필지를 찾지 못했습니다.")
    included: set[str] = set()
    for site in active_sites:
        triangles = site.get("triangles") or triangulate_polygon(site["vertices"])
        if not triangles:
            continue
        triangle_bboxes = site.get("triangle_bboxes") or [polygon_bbox(triangle) for triangle in triangles]
        for parcel_no, parcel_indices in label_to_indices.items():
            for parcel_index in parcel_indices:
                area = polygon_intersection_area(
                    parcels[parcel_index].vertices,
                    triangles,
                    triangle_bboxes,
                )
                if area > 0.05:
                    included.add(parcel_no)
                    break
    return sorted(included, key=natural_parcel_key)


def included_parcel_region_entries_from_dxf(
    dxf_path: Path,
    *,
    components: tuple[list[dict], list[CadastralParcel], dict[str, list[int]]] | None = None,
    admin_layer: str = ADMIN_REGION_LAYER,
) -> tuple[list[dict], dict]:
    if components is None:
        components = read_dxf_cadastral_components(dxf_path)
    site_boundaries, parcels, label_to_indices = components
    active_sites = active_site_boundaries(site_boundaries, parcels)
    if not active_sites:
        raise RuntimeError("구역계 내부에서 편입 필지를 찾지 못했습니다.")
    admin_data = read_admin_regions_from_dxf(dxf_path, admin_layer)

    entries: list[dict] = []
    seen_record_keys: set[str] = set()
    for site_index, site in enumerate(active_sites, 1):
        triangles = site.get("triangles") or triangulate_polygon(site["vertices"])
        if not triangles:
            continue
        triangle_bboxes = site.get("triangle_bboxes") or [polygon_bbox(triangle) for triangle in triangles]
        for parcel_no, parcel_indices in label_to_indices.items():
            for parcel_index in parcel_indices:
                parcel = parcels[parcel_index]
                included_area = polygon_intersection_area(
                    parcel.vertices,
                    triangles,
                    triangle_bboxes,
                )
                if included_area <= 0.05:
                    continue
                record_key = parcel_record_key(parcel_no, parcel_index)
                if record_key in seen_record_keys:
                    continue
                seen_record_keys.add(record_key)
                point = parcel.label_point or polygon_centroid(parcel.vertices)
                admin_name = admin_region_name_for_point(point, admin_data)
                entries.append(
                    {
                        "parcel_no": parcel_no,
                        "parcel_index": parcel_index,
                        "record_key": record_key,
                        "admin_name": admin_name,
                        "included_area": included_area,
                        "site_index": site_index,
                        "site_name": site.get("name", ""),
                    }
                )
    entries.sort(
        key=lambda item: (
            item.get("admin_name") or "",
            natural_parcel_key(item["parcel_no"]),
            item["parcel_index"],
        )
    )
    summary = {
        "admin_layer": admin_layer,
        "admin_text_count": admin_data.get("text_count", 0),
        "admin_region_count": admin_data.get("region_count", 0),
        "included_count": len(entries),
        "site_count": len(site_boundaries),
        "active_site_count": len(active_sites),
        "missing_admin_count": sum(1 for item in entries if not item.get("admin_name")),
        "admin_names": sorted({item["admin_name"] for item in entries if item.get("admin_name")}),
    }
    return entries, summary


def load_vworld_land_records_from_entries(
    entries: list[dict],
    api_key: str,
    domain: str = "",
    code_overrides: dict | None = None,
) -> tuple[dict[str, dict], dict]:
    records: dict[str, dict] = {}
    errors: list[str] = []
    attempted = 0
    admin_names = [entry.get("admin_name", "") for entry in entries]
    code_records = {
        name: {"code": code, "title": name, "category": "MANUAL"}
        for name, code in normalize_admin_code_map(code_overrides).items()
    }
    entries_to_resolve = [
        entry for entry in entries if (entry.get("admin_name") or "").strip() not in code_records
    ]
    auto_code_records, code_errors = resolve_vworld_legal_dong_codes_from_entries(
        entries_to_resolve, api_key, domain
    )
    code_records.update(auto_code_records)
    errors.extend(code_errors)

    missing_admin = [entry["parcel_no"] for entry in entries if not entry.get("admin_name")]
    for parcel_no in missing_admin[:30]:
        errors.append(f"{parcel_no}: {ADMIN_REGION_LAYER} 행정구역 배정 실패")

    matched_count = 0
    fallback_count = 0
    for entry in entries:
        parcel_no = normalize_parcel_no(entry.get("parcel_no"))
        admin_name = entry.get("admin_name", "")
        if not parcel_no or not admin_name:
            continue
        code_record = code_records.get(admin_name)
        if not code_record:
            continue
        legal_dong_code = code_record.get("code", "")
        pnu = parcel_no_to_pnu(parcel_no, legal_dong_code)
        if not pnu:
            errors.append(f"{admin_name} {parcel_no}: PNU 생성 실패")
            continue
        fallback_myeon, fallback_ri = split_legal_location(admin_name)
        base_record = records.setdefault(
            entry["record_key"],
            {
                "myeon": fallback_myeon,
                "ri": fallback_ri,
                "land_category": "",
                "ledger_area": "",
                "owner_type": "",
                "owner_name": "",
                "address": "",
                "pnu": pnu,
                "register_type": "",
                "last_update": "",
                "legal_location": admin_name,
                "legal_dong_code": legal_dong_code,
                "admin_name": admin_name,
                "vworld_matched": False,
            },
        )
        fallback_count += 1
        attempted += 1
        try:
            record = fetch_vworld_ladfrl_record(pnu, api_key, domain)
        except Exception as exc:
            errors.append(f"{admin_name} {parcel_no}: {exc}")
            if isinstance(exc, urllib.error.URLError):
                break
            continue
        if not record:
            errors.append(f"{admin_name} {parcel_no}: 조회 결과 없음")
            continue
        ledger_area = numeric_value(record.get("ledger_area"))
        base_record.update(
            {
            "myeon": record.get("myeon", ""),
            "ri": record.get("ri", ""),
            "land_category": record.get("land_category", ""),
            "ledger_area": ledger_area if ledger_area is not None else record.get("ledger_area", ""),
            "owner_type": record.get("owner_type", ""),
            "owner_name": "",
            "address": "",
            "pnu": record.get("pnu", pnu),
            "register_type": record.get("register_type", ""),
            "last_update": record.get("last_update", ""),
            "legal_location": record.get("legal_location", ""),
            "legal_dong_code": legal_dong_code,
            "admin_name": admin_name,
            "vworld_matched": True,
            }
        )
        matched_count += 1
    unique_admin_names = sorted({name for name in admin_names if name})
    return records, {
        "source": "V-World 토지임야정보",
        "legal_dong_code": "",
        "legal_region_count": len(unique_admin_names),
        "legal_region_resolved_count": len(code_records),
        "legal_regions": {
            name: {
                "code": record.get("code", ""),
                "title": record.get("title", ""),
                "category": record.get("category", ""),
            }
            for name, record in code_records.items()
        },
        "requested_count": len(entries),
        "attempted_count": attempted,
        "record_count": matched_count,
        "fallback_count": fallback_count - matched_count,
        "error_count": len(errors),
        "errors": errors[:30],
    }


def build_new_rows_for_site(
    site_boundary: list[Point],
    parcels: list[CadastralParcel],
    label_to_indices: dict[str, list[int]],
    land_records: dict[str, dict] | None = None,
    triangles: list[list[Point]] | None = None,
    triangle_bboxes: list[tuple[float, float, float, float]] | None = None,
) -> list[dict]:
    land_records = land_records or {}
    triangles = triangles or triangulate_polygon(site_boundary)
    if not triangles:
        raise RuntimeError("구역계 면적 계산에 실패했습니다.")
    triangle_bboxes = triangle_bboxes or [polygon_bbox(triangle) for triangle in triangles]

    rows: list[dict] = []
    seen: set[tuple[str, int]] = set()
    for parcel_no, parcel_indices in label_to_indices.items():
        for parcel_index in parcel_indices:
            key = (parcel_no, parcel_index)
            if key in seen:
                continue
            seen.add(key)
            parcel = parcels[parcel_index]
            included_area = polygon_intersection_area(parcel.vertices, triangles, triangle_bboxes)
            if included_area <= 0.05:
                continue
            full = is_full_inclusion(parcel.area, included_area)
            land_record = land_records.get(parcel_record_key(parcel_no, parcel_index)) or land_records.get(parcel_no, {})
            ledger_source = numeric_value(land_record.get("ledger_area"))
            ledger_area = no_decimal_area(ledger_source if ledger_source is not None else parcel.area)
            cad_area = no_decimal_area(included_area)
            applied_area = ledger_area if full else cad_area
            rows.append(
                {
                    "myeon": land_record.get("myeon", ""),
                    "ri": land_record.get("ri", ""),
                    "parcel_no": parcel_no,
                    "land_category": land_record.get("land_category")
                    or land_category_from_label(parcel.raw_label, parcel_no),
                    "ledger_area": ledger_area,
                    "cad_area": cad_area,
                    "included_area": cad_area,
                    "applied_area": applied_area,
                    "include_type": "완전편입" if full else "부분편입",
                    "owner_type": land_record.get("owner_type", ""),
                    "owner_name": land_record.get("owner_name", ""),
                    "address": land_record.get("address", ""),
                    "land_record_matched": bool(land_record),
                    "vworld_matched": bool(land_record.get("vworld_matched")),
                    "pnu": land_record.get("pnu", ""),
                }
            )
    rows.sort(key=lambda item: natural_parcel_key(item["parcel_no"]))
    return rows


def build_new_rows_from_dxf(dxf_path: Path, land_records: dict[str, dict] | None = None) -> list[dict]:
    site_boundaries, parcels, label_to_indices = read_dxf_cadastral_components(dxf_path)
    active_sites = active_site_boundaries(site_boundaries, parcels)
    if not active_sites:
        raise RuntimeError("구역계 내부에서 편입 필지를 찾지 못했습니다.")
    site = active_sites[0]
    return build_new_rows_for_site(
        site["vertices"],
        parcels,
        label_to_indices,
        land_records,
        site.get("triangles"),
        site.get("triangle_bboxes"),
    )


def copy_row_style(ws, source_row: int, target_row: int, max_col: int) -> None:
    source_dimension = ws.row_dimensions[source_row]
    target_dimension = ws.row_dimensions[target_row]
    target_dimension.height = source_dimension.height
    target_dimension.hidden = source_dimension.hidden
    for col in range(1, max_col + 1):
        source = ws.cell(source_row, col)
        target = ws.cell(target_row, col)
        if source.has_style:
            target._style = copy(source._style)
        if source.number_format:
            target.number_format = source.number_format
        if source.alignment:
            target.alignment = copy(source.alignment)
        if source.protection:
            target.protection = copy(source.protection)


def clear_row_values(ws, row: int, max_col: int) -> None:
    for col in range(1, max_col + 1):
        ws.cell(row, col).value = None


def existing_land_records(ws, columns: dict[str, int], header_row: int) -> dict[str, dict]:
    parcel_col = columns["parcel_no"]
    field_keys = [
        "myeon",
        "ri",
        "land_category",
        "ledger_area",
        "owner_type",
        "owner_name",
        "address",
    ]
    records: dict[str, dict] = {}
    for row in range(header_row + 1, ws.max_row + 1):
        marker = ws.cell(row, 1).value
        if marker and ("합" in str(marker) or "총" in str(marker)):
            continue
        parcel_no = normalize_parcel_no(ws.cell(row, parcel_col).value)
        if not parcel_no:
            continue
        record = records.setdefault(parcel_no, {})
        for key in field_keys:
            col = columns.get(key)
            if not col:
                continue
            value = ws.cell(row, col).value
            if value not in (None, "") and key not in record:
                record[key] = value
    return records


def land_record_from_row(ws, row: int, columns: dict[str, int]) -> dict:
    field_keys = [
        "myeon",
        "ri",
        "land_category",
        "ledger_area",
        "owner_type",
        "owner_name",
        "address",
    ]
    record: dict = {}
    for key in field_keys:
        col = columns.get(key)
        if not col:
            continue
        value = ws.cell(row, col).value
        if value not in (None, ""):
            record[key] = value
    return record


def load_land_ledger_records(ledger_path: Path | None) -> tuple[dict[str, dict], dict]:
    if not ledger_path:
        return {}, {"source": "", "record_count": 0, "sheet_count": 0}
    wb, _ = load_template_workbook(ledger_path)
    records: dict[str, dict] = {}
    sheet_count = 0
    duplicate_count = 0
    for ws in wb.worksheets:
        columns = find_land_record_columns(ws)
        if not columns:
            continue
        sheet_count += 1
        header_row = columns["header_row"]
        parcel_col = columns["parcel_no"]
        for row in range(header_row + 1, ws.max_row + 1):
            marker_values = [
                str(ws.cell(row, col).value)
                for col in range(1, min(ws.max_column, 8) + 1)
                if ws.cell(row, col).value is not None
            ]
            if any("합" in value for value in marker_values):
                continue
            parcel_no = normalize_parcel_no(ws.cell(row, parcel_col).value)
            if not parcel_no:
                continue
            record = land_record_from_row(ws, row, columns)
            if not record:
                continue
            if parcel_no in records:
                duplicate_count += 1
                for key, value in record.items():
                    records[parcel_no].setdefault(key, value)
            else:
                records[parcel_no] = record
    return records, {
        "source": str(ledger_path),
        "record_count": len(records),
        "sheet_count": sheet_count,
        "duplicate_count": duplicate_count,
    }


def merge_land_records(primary: dict[str, dict], fallback: dict[str, dict]) -> dict[str, dict]:
    merged = {key: dict(value) for key, value in fallback.items()}
    for parcel_no, record in primary.items():
        base = merged.setdefault(parcel_no, {})
        for key, value in record.items():
            if value not in (None, ""):
                base[key] = value
    return merged


def save_land_ledger_review_workbook(
    rows: list[dict],
    output_folder: Path,
    output_name: str,
    ledger_summary: dict,
) -> Path:
    wb = Workbook()
    ws = wb.active
    ws.title = LAND_LEDGER_REVIEW_SUFFIX
    headers = [
        "일련번호",
        "면",
        "리",
        "지번",
        "지목",
        "공부면적",
        "편입면적(CAD)",
        "적용면적",
        "편입여부",
        "소유자",
        "성명",
        "주소",
        "확인",
    ]
    title_fill = PatternFill("solid", fgColor="D9EAF7")
    header_fill = PatternFill("solid", fgColor="BFBFBF")
    orange_fill = PatternFill("solid", fgColor="F4B183")
    thin = Side(style="thin", color="808080")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)

    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(headers))
    title_cell = ws.cell(1, 1, "토지대장 검토용")
    title_cell.font = Font(bold=True, size=14)
    title_cell.alignment = Alignment(horizontal="center")
    title_cell.fill = title_fill
    ws.cell(2, 1, f"원천: {ledger_summary.get('source') or '토지대장 엑셀 미선택'}")
    ws.cell(
        3,
        1,
        (
            f"읽은 레코드: {ledger_summary.get('record_count', 0)}개 / "
            f"시트: {ledger_summary.get('sheet_count', 0)}개 / "
            f"중복 지번: {ledger_summary.get('duplicate_count', 0)}개"
        ),
    )
    for col, header in enumerate(headers, 1):
        cell = ws.cell(5, col, header)
        cell.font = Font(bold=True)
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center")
        cell.border = border

    for index, item in enumerate(rows, 6):
        values = [
            index - 5,
            item.get("myeon", ""),
            item.get("ri", ""),
            item.get("parcel_no", ""),
            item.get("land_category", ""),
            item.get("ledger_area", ""),
            item.get("cad_area", item.get("included_area", "")),
            item.get("applied_area", ""),
            item.get("include_type", ""),
            item.get("owner_type", ""),
            item.get("owner_name", ""),
            item.get("address", ""),
            "토지대장 매칭" if item.get("land_record_matched") else "토지대장 미매칭",
        ]
        for col, value in enumerate(values, 1):
            cell = ws.cell(index, col, value)
            cell.border = border
            if col in {6, 7, 8}:
                cell.number_format = "#,##0"
            if item.get("include_type") == "부분편입" and col in {6, 7, 8, 9}:
                cell.fill = orange_fill

    widths = {
        "A": 10,
        "B": 14,
        "C": 14,
        "D": 14,
        "E": 12,
        "F": 14,
        "G": 14,
        "H": 14,
        "I": 14,
        "J": 14,
        "K": 22,
        "L": 42,
        "M": 18,
    }
    for col, width in widths.items():
        ws.column_dimensions[col].width = width
    ws.freeze_panes = "A6"

    stem = Path(output_name).stem or Path(DEFAULT_OUTPUT_NAME).stem
    output_path = output_folder / f"{stem}_{LAND_LEDGER_REVIEW_SUFFIX}.xlsx"
    wb.save(output_path)
    return output_path


def merged_ranges_to_shift(ws, start_row: int) -> list[tuple[int, int, int, int]]:
    shifted = []
    for merged_range in list(ws.merged_cells.ranges):
        min_col, min_row, max_col, max_row = range_boundaries(str(merged_range))
        if max_row < start_row:
            continue
        ws.unmerge_cells(str(merged_range))
        shifted.append((min_col, min_row, max_col, max_row))
    return shifted


def restore_shifted_merged_ranges(ws, shifted_ranges: list[tuple[int, int, int, int]], row_delta: int) -> None:
    for min_col, min_row, max_col, max_row in shifted_ranges:
        ws.merge_cells(
            start_row=min_row + row_delta,
            start_column=min_col,
            end_row=max_row + row_delta,
            end_column=max_col,
        )


def set_sheet_print_area_to_sum(ws, sum_row: int, default_last_col: int = 13) -> None:
    last_col = default_last_col
    print_area_text = str(ws.print_area or "")
    match = re.search(r":\$?([A-Z]+)\$?\d+", print_area_text)
    if match:
        last_col = max(default_last_col, column_letter_to_index(match.group(1)))
    ws.print_area = f"A1:{get_column_letter(last_col)}{sum_row}"


def ensure_min_column_width(ws, column: int | None, width: float) -> None:
    if not column:
        return
    letter = get_column_letter(column)
    current = ws.column_dimensions[letter].width
    if current is None or current < width:
        ws.column_dimensions[letter].width = width


def formula_range_for_sheet(sheet_name: str, column: int, start_row: int, end_row: int) -> str:
    safe_name = sheet_name.replace("'", "''")
    letter = get_column_letter(column)
    return f"'{safe_name}'!${letter}${start_row}:${letter}${end_row}"


def detail_sheet_range_pattern(sheet_name: str) -> re.Pattern:
    safe_name = re.escape(sheet_name.replace("'", "''"))
    plain_name = re.escape(sheet_name)
    return re.compile(
        rf"(?:'{safe_name}'|{plain_name})!\$?[A-Z]{{1,3}}\$?\d+:\$?[A-Z]{{1,3}}\$?\d+"
    )


def replace_formula_range_matches(formula: str, matches: list[re.Match], replacements: dict[int, str]) -> str:
    updated = formula
    for index, replacement in sorted(replacements.items(), reverse=True):
        if 0 <= index < len(matches):
            match = matches[index]
            updated = updated[: match.start()] + replacement + updated[match.end() :]
    return updated


def formula_range_start_column(range_text: str) -> int | None:
    if "!" not in range_text:
        return None
    cell_range = range_text.split("!", 1)[1]
    match = re.match(r"\$?([A-Z]{1,3})\$?\d+:", cell_range)
    if not match:
        return None
    return column_letter_to_index(match.group(1))


def sync_detail_formula_ranges(
    wb,
    detail_sheet_name: str,
    columns: dict[str, int],
    header_row: int,
    sum_row: int,
) -> None:
    first_data_row = header_row + 1
    last_data_row = sum_row - 1
    if last_data_row < first_data_row:
        return

    area_col = columns.get("applied_area") or columns.get("review_area") or columns.get("input_area")
    if not area_col:
        return

    area_range = formula_range_for_sheet(detail_sheet_name, area_col, first_data_row, last_data_row)
    area_columns = {
        col
        for col in (
            columns.get("ledger_area"),
            columns.get("input_area"),
            columns.get("applied_area"),
            columns.get("review_area"),
        )
        if col
    }
    range_pattern = detail_sheet_range_pattern(detail_sheet_name)

    def stretched_range(match: re.Match) -> str:
        original_col = formula_range_start_column(match.group(0)) or area_col
        return formula_range_for_sheet(detail_sheet_name, original_col, first_data_row, last_data_row)

    def area_or_stretched_range(match: re.Match) -> str:
        original_col = formula_range_start_column(match.group(0))
        if original_col in area_columns or original_col is None:
            return area_range
        return formula_range_for_sheet(detail_sheet_name, original_col, first_data_row, last_data_row)

    for ws in wb.worksheets:
        if ws.title == detail_sheet_name:
            continue
        for row in ws.iter_rows():
            for cell in row:
                formula = cell.value
                if not isinstance(formula, str) or not formula.startswith("="):
                    continue
                matches = list(range_pattern.finditer(formula))
                if not matches:
                    continue
                upper_formula = formula.upper()
                if "SUMIFS" in upper_formula and len(matches) >= 2:
                    replacements = {0: area_range}
                    replacements.update(
                        {index: stretched_range(match) for index, match in enumerate(matches[1:], 1)}
                    )
                    cell.value = replace_formula_range_matches(formula, matches, replacements)
                elif "SUMIF" in upper_formula and len(matches) >= 2:
                    cell.value = replace_formula_range_matches(
                        formula, matches, {0: stretched_range(matches[0]), 1: area_range}
                    )
                elif "COUNTIF" in upper_formula:
                    cell.value = replace_formula_range_matches(
                        formula, matches, {0: stretched_range(matches[0])}
                    )
                else:
                    replacements = {
                        index: area_or_stretched_range(match)
                        for index, match in enumerate(matches)
                    }
                    cell.value = replace_formula_range_matches(formula, matches, replacements)


def column_letter_to_index(column_letter: str) -> int:
    value = 0
    for char in column_letter.upper():
        if "A" <= char <= "Z":
            value = value * 26 + ord(char) - ord("A") + 1
    return value


def is_generated_detail_sheet_name(sheet_name: str) -> bool:
    return (
        sheet_name == DETAIL_SHEET_NAME
        or sheet_name == LEGACY_DETAIL_SHEET_NAME
        or sheet_name.startswith(f"{DETAIL_SHEET_NAME}_")
    )


def set_detail_sheet_title(ws, title: str) -> None:
    ws.title = title
    if ws.merged_cells.ranges:
        ws.cell(1, 1).value = title
    elif ws.max_row >= 1:
        ws.cell(1, 1).value = title


def safe_excel_sheet_name(name: str, fallback: str, used_names: set[str]) -> str:
    text = re.sub(r"[\[\]:*?/\\]", "_", str(name or "").strip())
    text = re.sub(r"\s+", " ", text).strip(" '")
    if not text:
        text = fallback
    text = text[:31].strip(" '") or fallback
    base = text
    candidate = base
    counter = 2
    while candidate in used_names:
        suffix = f"_{counter}"
        candidate = (base[: 31 - len(suffix)] + suffix).strip(" '") or f"{fallback[: 31 - len(suffix)]}{suffix}"
        counter += 1
    used_names.add(candidate)
    return candidate


def prepare_detail_sheets(wb, count: int, preferred_names: list[str] | None = None) -> list:
    count = max(1, count)
    base = detail_sheet(wb)
    for sheet_name in list(wb.sheetnames):
        if sheet_name != base.title and is_generated_detail_sheet_name(sheet_name):
            del wb[sheet_name]

    used_names = {sheet_name for sheet_name in wb.sheetnames if sheet_name != base.title}
    preferred_names = preferred_names or []
    target_names = []
    for index in range(count):
        fallback = DETAIL_SHEET_NAME if count == 1 else f"{DETAIL_SHEET_NAME}_{index + 1}"
        preferred = preferred_names[index] if index < len(preferred_names) else ""
        target_names.append(safe_excel_sheet_name(preferred, fallback, used_names))
    set_detail_sheet_title(base, target_names[0])
    sheets = [base]
    for target_name in target_names[1:]:
        copied = wb.copy_worksheet(base)
        set_detail_sheet_title(copied, target_name)
        sheets.append(copied)
    return sheets


def excel_string_literal(value: str) -> str:
    return '"' + str(value).replace('"', '""') + '"'


def excel_sum_formula(parts: list[str]) -> str:
    return "=" + "+".join(parts) if parts else "=0"


def detail_field_range(result: dict, field_key: str) -> str | None:
    columns = result.get("columns", {})
    col = columns.get(field_key)
    if not col:
        return None
    first_data_row = result.get("header_row", 0) + 1
    last_data_row = result.get("sum_row", 0) - 1
    if last_data_row < first_data_row:
        return None
    return formula_range_for_sheet(result["sheet_name"], col, first_data_row, last_data_row)


def multi_countif_formula(detail_results: list[dict], field_key: str, criteria: str) -> str:
    criteria_text = excel_string_literal(criteria)
    parts = []
    for result in detail_results:
        criteria_range = detail_field_range(result, field_key)
        if criteria_range:
            parts.append(f"COUNTIF({criteria_range},{criteria_text})")
    return excel_sum_formula(parts)


def multi_sumif_formula(
    detail_results: list[dict],
    criteria_field_key: str,
    criteria: str,
    sum_field_key: str = "applied_area",
) -> str:
    criteria_text = excel_string_literal(criteria)
    parts = []
    for result in detail_results:
        criteria_range = detail_field_range(result, criteria_field_key)
        sum_range = detail_field_range(result, sum_field_key)
        if criteria_range and sum_range:
            parts.append(f"SUMIF({criteria_range},{criteria_text},{sum_range})")
    return excel_sum_formula(parts)


def shared_owner_summary_formulas(detail_results: list[dict]) -> tuple[str, str]:
    counts = []
    areas = []
    terms = ("도유", "시유", "군유", "구유", "시군구유", "공유", "지방자치")
    for result in detail_results:
        owner_range = detail_field_range(result, "owner_type")
        if not owner_range:
            continue
        normalized = f'SUBSTITUTE({owner_range}," ","")'
        matches = "+".join(f"ISNUMBER(SEARCH({excel_string_literal(term)},{normalized}))" for term in terms)
        is_shared = f"--(({matches})>0)"
        counts.append(f"SUMPRODUCT({is_shared})")
        area_range = detail_field_range(result, "applied_area")
        if area_range:
            areas.append(f"SUMPRODUCT({is_shared},{area_range})")
    return excel_sum_formula(counts), excel_sum_formula(areas)


def sync_cover_summary_formulas(wb, detail_results: list[dict]) -> None:
    if COVER_SHEET_NAME not in wb.sheetnames:
        return
    cover = wb[COVER_SHEET_NAME]
    sheet_label = (
        detail_results[0]["sheet_name"] if len(detail_results) == 1 else f"{DETAIL_SHEET_NAME} 합계"
    )
    for cell_address in ("E4", "E17"):
        cover[cell_address] = sheet_label

    owner_rows = {
        7: "국유지",
        11: "개인",
        12: "법인",
        13: "기타단체",
    }
    for row, criteria in owner_rows.items():
        cover.cell(row, 5).value = multi_countif_formula(detail_results, "owner_type", criteria)
        cover.cell(row, 6).value = multi_sumif_formula(detail_results, "owner_type", criteria)
    cover["B9"] = "공유지"
    cover["E9"], cover["F9"] = shared_owner_summary_formulas(detail_results)

    land_categories = [
        ("전", "전"),
        ("답", "답"),
        ("구 거", "구거"),
        ("대 지", "대"),
        ("임 야", "임야"),
        ("공 원", "공원"),
        ("도 로", "도로"),
        ("제 방", "제방"),
        ("하 천", "하천"),
        ("잡종지", "잡종지"),
        ("유 지", "유지"),
        ("수도용지", "수도용지"),
        ("주 차 장", "주차장"),
    ]
    for row, (_, criteria) in enumerate(land_categories, 19):
        cover.cell(row, 5).value = multi_countif_formula(detail_results, "land_category", criteria)
        cover.cell(row, 6).value = multi_sumif_formula(detail_results, "land_category", criteria)
    for row in [*owner_rows, 9, *range(19, 32)]:
        cover.cell(row, 6).number_format = "#,##0"


def populate_new_rows_into_sheet(
    wb,
    ws,
    rows: list[dict],
) -> dict:
    columns = find_header_columns(ws)
    header_row = columns["header_row"]
    parcel_col = columns["parcel_no"]
    myeon_col = columns.get("myeon")
    ri_col = columns.get("ri")
    ledger_area_col = columns.get("ledger_area")
    input_area_col = columns.get("input_area")
    applied_area_col = columns.get("applied_area") or columns.get("review_area")
    owner_type_col = columns.get("owner_type")
    owner_name_col = columns.get("owner_name")
    address_col = columns.get("address")

    land_category_col = columns.get("land_category")
    include_type_col = None
    for cell in ws[header_row]:
        value = str(cell.value).replace("\n", "").replace(" ", "") if cell.value else ""
        if value == "편입여부":
            include_type_col = cell.column

    sum_row = None
    for row in range(header_row + 1, ws.max_row + 1):
        marker = ws.cell(row, 1).value
        if marker and ("합" in str(marker) or "총" in str(marker)):
            sum_row = row
            break
    if sum_row is None:
        raise RuntimeError(f"'{ws.title}' 탭에서 합계 행을 찾지 못했습니다.")

    available_rows = sum_row - header_row - 1
    max_col = max(ws.max_column, 12)
    template_row = header_row + 1
    if len(rows) > available_rows:
        insert_count = len(rows) - available_rows
        shifted_merged_ranges = merged_ranges_to_shift(ws, sum_row)
        ws.insert_rows(sum_row, insert_count)
        for row in range(sum_row, sum_row + insert_count):
            copy_row_style(ws, template_row, row, max_col)
        restore_shifted_merged_ranges(ws, shifted_merged_ranges, insert_count)
        sum_row += insert_count
        available_rows = len(rows)

    orange_fill = PatternFill("solid", fgColor="F4B183")
    normal_fills = {
        col: copy(ws.cell(template_row, col).fill)
        for col in range(1, max_col + 1)
    }
    for offset in range(available_rows):
        row = header_row + 1 + offset
        clear_row_values(ws, row, max_col)
        if offset >= len(rows):
            continue
        item = rows[offset]
        ws.cell(row, 1).value = offset + 1
        if myeon_col:
            ws.cell(row, myeon_col).value = item["myeon"]
        if ri_col:
            ws.cell(row, ri_col).value = item["ri"]
        ws.cell(row, parcel_col).value = item["parcel_no"]
        if land_category_col:
            ws.cell(row, land_category_col).value = item["land_category"]
        if ledger_area_col:
            ws.cell(row, ledger_area_col).value = item["ledger_area"]
            ws.cell(row, ledger_area_col).number_format = "#,##0"
            ws.cell(row, ledger_area_col).fill = (
                orange_fill if item["include_type"] == "부분편입" else copy(normal_fills[ledger_area_col])
            )
        if input_area_col:
            ws.cell(row, input_area_col).value = item["cad_area"]
            ws.cell(row, input_area_col).number_format = "#,##0"
            ws.cell(row, input_area_col).fill = (
                orange_fill if item["include_type"] == "부분편입" else copy(normal_fills[input_area_col])
            )
        if applied_area_col:
            ws.cell(row, applied_area_col).value = item["applied_area"]
            ws.cell(row, applied_area_col).number_format = "#,##0"
            ws.cell(row, applied_area_col).fill = (
                orange_fill if item["include_type"] == "부분편입" else copy(normal_fills[applied_area_col])
            )
        if include_type_col:
            ws.cell(row, include_type_col).value = item["include_type"]
        if owner_type_col:
            ws.cell(row, owner_type_col).value = item["owner_type"]
        if owner_name_col:
            ws.cell(row, owner_name_col).value = item["owner_name"]
        if address_col:
            ws.cell(row, address_col).value = item["address"]

    if ledger_area_col:
        ws.cell(sum_row, ledger_area_col).value = (
            f"=SUBTOTAL(109,{get_column_letter(ledger_area_col)}{header_row + 1}:"
            f"{get_column_letter(ledger_area_col)}{sum_row - 1})"
        )
    if input_area_col:
        ws.cell(sum_row, input_area_col).value = (
            f"=SUBTOTAL(109,{get_column_letter(input_area_col)}{header_row + 1}:"
            f"{get_column_letter(input_area_col)}{sum_row - 1})"
        )
    if applied_area_col:
        ws.cell(sum_row, applied_area_col).value = (
            f"=SUBTOTAL(109,{get_column_letter(applied_area_col)}{header_row + 1}:"
            f"{get_column_letter(applied_area_col)}{sum_row - 1})"
        )
    set_sheet_print_area_to_sum(ws, sum_row, 13)
    for width_col in (ledger_area_col, input_area_col, applied_area_col):
        ensure_min_column_width(ws, width_col, 14)
    ensure_min_column_width(ws, owner_name_col, 18)
    ensure_min_column_width(ws, address_col, 36)

    return {
        "sheet_name": ws.title,
        "row_count": len(rows),
        "sum_row": sum_row,
        "header_row": header_row,
        "columns": columns,
        "rows": rows,
        "matched_land_record_count": sum(1 for item in rows if item.get("land_record_matched")),
    }


def populate_dobido_new_rows(
    wb,
    dxf_path: Path,
    external_land_records: dict[str, dict] | None = None,
    *,
    components=None,
) -> dict:
    site_boundaries, parcels, label_to_indices = components or read_dxf_cadastral_components(dxf_path)
    active_sites = active_site_boundaries(site_boundaries, parcels)
    if not active_sites:
        raise RuntimeError("구역계 내부에서 편입 필지를 찾지 못했습니다.")

    template_ws = detail_sheet(wb)
    template_columns = find_header_columns(template_ws)
    template_header_row = template_columns["header_row"]
    land_records = existing_land_records(template_ws, template_columns, template_header_row)
    land_records = merge_land_records(external_land_records or {}, land_records)
    preferred_sheet_names = [site.get("text_name", "") for site in active_sites]
    detail_sheets = prepare_detail_sheets(wb, len(active_sites), preferred_sheet_names)

    detail_results: list[dict] = []
    for site_index, (ws, site) in enumerate(zip(detail_sheets, active_sites), 1):
        rows = build_new_rows_for_site(
            site["vertices"],
            parcels,
            label_to_indices,
            land_records,
            site.get("triangles"),
            site.get("triangle_bboxes"),
        )
        result = populate_new_rows_into_sheet(wb, ws, rows)
        result.update(
            {
                "site_index": site_index,
                "site_name": site.get("name", ""),
                "site_text_name": site.get("text_name", ""),
                "site_layer": site.get("layer", ""),
                "site_area": site.get("area", 0.0),
                "included_area": site.get("included_area", 0.0),
            }
        )
        detail_results.append(result)

    sync_cover_summary_formulas(wb, detail_results)

    return {
        "row_count": sum(result["row_count"] for result in detail_results),
        "sheet_count": len(detail_results),
        "sheets": [
            {
                "sheet_name": result["sheet_name"],
                "row_count": result["row_count"],
                "sum_row": result["sum_row"],
                "site_layer": result.get("site_layer", ""),
                "site_text_name": result.get("site_text_name", ""),
                "site_area": round(result.get("site_area", 0.0), 1),
                "included_area": round(result.get("included_area", 0.0), 1),
            }
            for result in detail_results
        ],
        "matched_land_record_count": sum(
            result.get("matched_land_record_count", 0) for result in detail_results
        ),
    }


def parse_float_text(value: str) -> float | None:
    text = (value or "").strip().replace(",", "")
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def dxf_fmt(value: float) -> str:
    if abs(value) < 1e-10:
        value = 0.0
    text = f"{value:.8f}".rstrip("0").rstrip(".")
    return text or "0"


def max_dxf_handle(lines: list[str]) -> int:
    max_handle = 0
    for index in range(len(lines) - 1):
        if lines[index].strip() != "5":
            continue
        value = lines[index + 1].strip()
        if not re.fullmatch(r"[0-9A-Fa-f]+", value):
            continue
        max_handle = max(max_handle, int(value, 16))
    return max(max_handle, 0x1000)


def find_model_space_owner_handle(lines: list[str]) -> str | None:
    for _, _, entity_type, entity in iter_dxf_entities(lines):
        if entity_type != "BLOCK_RECORD":
            continue
        names = dxf_pair_values(entity, "2")
        if not names or names[0] != "*Model_Space":
            continue
        handles = dxf_pair_values(entity, "5")
        if handles:
            return handles[0]
    return None


def next_dxf_handle_factory(lines: list[str]):
    next_value = max_dxf_handle(lines) + 1

    def next_handle() -> str:
        nonlocal next_value
        handle = f"{next_value:X}"
        next_value += 1
        return handle

    return next_handle


def find_dxf_table_range(lines: list[str], table_name: str) -> tuple[int, int] | None:
    wanted = table_name.upper()
    for index in range(len(lines) - 3):
        if lines[index].strip() != "0" or lines[index + 1].strip() != "TABLE":
            continue
        if lines[index + 2].strip() != "2" or lines[index + 3].strip().upper() != wanted:
            continue
        end_index = index + 4
        while end_index < len(lines) - 1:
            if lines[end_index].strip() == "0" and lines[end_index + 1].strip() == "ENDTAB":
                return index, end_index
            end_index += 1
    return None


def existing_dxf_layer_names(lines: list[str]) -> set[str]:
    table_range = find_dxf_table_range(lines, "LAYER")
    if not table_range:
        return set()
    _, end_index = table_range
    names: set[str] = set()
    index = 0
    while index < end_index - 1:
        if lines[index].strip() == "0" and lines[index + 1].strip() == "LAYER":
            scan = index + 2
            while scan < end_index - 1 and lines[scan].strip() != "0":
                if lines[scan].strip() == "2":
                    names.add(decode_dxf_unicode(lines[scan + 1].strip()))
                    break
                scan += 2
            index = scan
        index += 1
    return names


def make_dxf_layer_record(layer_name: str, color: int, handle: str) -> list[str]:
    return [
        "0",
        "LAYER",
        "5",
        handle,
        "330",
        "2",
        "100",
        "AcDbSymbolTableRecord",
        "100",
        "AcDbLayerTableRecord",
        "2",
        layer_name,
        "70",
        "0",
        "62",
        str(color),
        "6",
        "Continuous",
        "370",
        "100",
    ]


def ensure_dxf_layers(lines: list[str], layer_colors: dict[str, int], next_handle) -> None:
    table_range = find_dxf_table_range(lines, "LAYER")
    if not table_range:
        return
    existing_layers = existing_dxf_layer_names(lines)
    _, end_index = table_range
    insertion: list[str] = []
    for layer_name, color in layer_colors.items():
        if layer_name in existing_layers:
            continue
        insertion.extend(make_dxf_layer_record(layer_name, color, next_handle()))
    if insertion:
        lines[end_index:end_index] = insertion


def update_dxf_handseed(lines: list[str], next_handle_value: int) -> None:
    for index in range(len(lines) - 3):
        if lines[index].strip() != "9" or lines[index + 1].strip().upper() != "$HANDSEED":
            continue
        scan = index + 2
        while scan < len(lines) - 1 and lines[scan].strip() != "9":
            if lines[scan].strip() == "5":
                lines[scan + 1] = f"{next_handle_value:X}"
                return
            scan += 2
        return


def find_entities_end_index(lines: list[str]) -> int | None:
    in_entities = False
    for index in range(len(lines) - 1):
        if lines[index].strip() == "0" and lines[index + 1].strip() == "SECTION":
            in_entities = False
            if (
                index + 3 < len(lines)
                and lines[index + 2].strip() == "2"
                and lines[index + 3].strip().upper() == "ENTITIES"
            ):
                in_entities = True
            continue
        if in_entities and lines[index].strip() == "0" and lines[index + 1].strip() == "ENDSEC":
            return index
    return None


def insert_dxf_entities(lines: list[str], entity_lines: list[str]) -> None:
    end_index = find_entities_end_index(lines)
    if end_index is not None:
        lines[end_index:end_index] = entity_lines
        return
    eof_index = None
    for index in range(len(lines) - 1):
        if lines[index].strip() == "0" and lines[index + 1].strip() == "EOF":
            eof_index = index
            break
    if eof_index is None:
        eof_index = len(lines)
    lines[eof_index:eof_index] = ["0", "SECTION", "2", "ENTITIES", *entity_lines, "0", "ENDSEC"]


def make_dxf_hatch(
    vertices: list[Point],
    handle: str,
    owner_handle: str | None,
    layer_name: str = HATCH_MARK_LAYER,
    color: int = HATCH_MARK_ACI,
    *,
    holes: list[list[Point]] | None = None,
) -> list[str]:
    entity = [
        "0",
        "HATCH",
        "5",
        handle,
    ]
    if owner_handle:
        entity.extend(["330", owner_handle])
    entity.extend(
        [
            "100",
            "AcDbEntity",
            "8",
            layer_name,
            "62",
            str(color),
            "100",
            "AcDbHatch",
            "10",
            "0.0",
            "20",
            "0.0",
            "30",
            "0.0",
            "210",
            "0.0",
            "220",
            "0.0",
            "230",
            "1.0",
            "2",
            "SOLID",
            "70",
            "1",
            "71",
            "0",
            "91",
            str(1 + len(holes or [])),
        ]
    )
    for flags, ring in [(7, vertices), *((18, hole) for hole in holes or [])]:
        entity.extend(["92", str(flags), "72", "1", "73", "1", "93", str(len(ring))])
        for x, y in ring:
            entity.extend(["10", dxf_fmt(x), "20", dxf_fmt(y), "42", "0.0"])
        entity.extend(["97", "0"])
    entity.extend(["75", "0", "76", "1", "98", "0"])
    return entity


def make_cut_boundary_entities(cuts, next_handle, owner_handle) -> list[str]:
    entities = []
    for cut in cuts.values():
        for exterior, holes in cut["parts"]:
            for ring in [exterior, *holes]:
                entities.extend(["0", "LWPOLYLINE", "5", next_handle()])
                if owner_handle:
                    entities.extend(["330", owner_handle])
                entities.extend([
                    "100", "AcDbEntity", "8", CUT_BOUNDARY_LAYER,
                    "100", "AcDbPolyline", "90", str(len(ring)), "70", "1",
                ])
                for x, y in ring:
                    entities.extend(["10", dxf_fmt(x), "20", dxf_fmt(y)])
    return entities


def make_dxf_circle(
    point: Point,
    radius: float,
    handle: str,
    owner_handle: str | None,
    layer_name: str = CIRCLE_MARK_LAYER,
    color: int = MARK_ORANGE_ACI,
) -> list[str]:
    x, y = point
    entity = [
        "0",
        "CIRCLE",
        "5",
        handle,
    ]
    if owner_handle:
        entity.extend(["330", owner_handle])
    entity.extend(
        [
            "100",
            "AcDbEntity",
            "8",
            layer_name,
            "62",
            str(color),
            "370",
            "100",
            "100",
            "AcDbCircle",
            "10",
            dxf_fmt(x),
            "20",
            dxf_fmt(y),
            "30",
            "0.0",
            "40",
            dxf_fmt(radius),
        ]
    )
    return entity


def make_dxf_line(
    start: Point,
    end: Point,
    handle: str,
    owner_handle: str | None,
    layer_name: str = STATUS_TABLE_LAYER,
    color: int = 7,
) -> list[str]:
    entity = [
        "0",
        "LINE",
        "5",
        handle,
    ]
    if owner_handle:
        entity.extend(["330", owner_handle])
    entity.extend(
        [
            "100",
            "AcDbEntity",
            "8",
            layer_name,
            "62",
            str(color),
            "100",
            "AcDbLine",
            "10",
            dxf_fmt(start[0]),
            "20",
            dxf_fmt(start[1]),
            "30",
            "0.0",
            "11",
            dxf_fmt(end[0]),
            "21",
            dxf_fmt(end[1]),
            "31",
            "0.0",
        ]
    )
    return entity


def make_dxf_text(
    text: str,
    point: Point,
    height: float,
    handle: str,
    owner_handle: str | None,
    layer_name: str = STATUS_TABLE_LAYER,
    color: int = 7,
) -> list[str]:
    x, y = point
    entity = [
        "0",
        "TEXT",
        "5",
        handle,
    ]
    if owner_handle:
        entity.extend(["330", owner_handle])
    entity.extend(
        [
            "100",
            "AcDbEntity",
            "8",
            layer_name,
            "62",
            str(color),
            "100",
            "AcDbText",
            "10",
            dxf_fmt(x),
            "20",
            dxf_fmt(y),
            "30",
            "0.0",
            "40",
            dxf_fmt(height),
            "1",
            str(text),
            "50",
            "0.0",
        ]
    )
    return entity


def rectangle_vertices(x: float, y: float, width: float, height: float) -> list[Point]:
    return [
        (x, y),
        (x + width, y),
        (x + width, y - height),
        (x, y - height),
    ]


def make_dxf_rectangle_lines(
    x: float,
    y: float,
    width: float,
    height: float,
    handle_factory,
    owner_handle: str | None,
    layer_name: str = STATUS_TABLE_LAYER,
    color: int = 7,
) -> list[str]:
    vertices = rectangle_vertices(x, y, width, height)
    return make_dxf_polyline_lines(vertices, handle_factory, owner_handle, layer_name, color, closed=True)


def make_dxf_polyline_lines(
    vertices: list[Point],
    handle_factory,
    owner_handle: str | None,
    layer_name: str = STATUS_TABLE_LAYER,
    color: int = 7,
    closed: bool = False,
) -> list[str]:
    entity_lines: list[str] = []
    if len(vertices) < 2:
        return entity_lines
    segment_count = len(vertices) if closed else len(vertices) - 1
    for index in range(segment_count):
        entity_lines.extend(
            make_dxf_line(
                vertices[index],
                vertices[(index + 1) % len(vertices)],
                handle_factory(),
                owner_handle,
                layer_name,
                color,
            )
        )
    return entity_lines


def format_dxf_area(value: float, decimals: int = 1) -> str:
    return f"{value:,.{decimals}f}"


def format_dxf_ratio(value: float) -> str:
    return f"{value:.1f}"


def collect_dxf_review_marks(dxf_path: Path, *, components=None, cuts=None) -> tuple[list[dict], float]:
    site_boundaries, parcels, _ = components or read_dxf_cadastral_components(dxf_path)
    active_sites = active_site_boundaries(site_boundaries, parcels)
    if not active_sites:
        raise RuntimeError("구역계 내부에서 편입 필지를 찾지 못했습니다.")
    site_min_x = min(site["bbox"][0] for site in active_sites)
    site_min_y = min(site["bbox"][1] for site in active_sites)
    site_max_x = max(site["bbox"][2] for site in active_sites)
    site_max_y = max(site["bbox"][3] for site in active_sites)
    base_radius = max(6.0, min(site_max_x - site_min_x, site_max_y - site_min_y) / 90.0)

    marks: list[dict] = []
    seen_polygons: set[tuple[tuple[float, float], ...]] = set()
    for parcel_index, parcel in enumerate(parcels):
        if not parcel.label:
            continue
        included_area = 0.0
        for site in active_sites:
            triangles = site.get("triangles") or triangulate_polygon(site["vertices"])
            if not triangles:
                continue
            triangle_bboxes = site.get("triangle_bboxes") or [polygon_bbox(triangle) for triangle in triangles]
            included_area += polygon_intersection_area(parcel.vertices, triangles, triangle_bboxes)
        if included_area <= 0.05:
            continue
        vertices = clean_polygon(parcel.vertices)
        if len(vertices) < 3:
            continue
        key = tuple((round(x, 4), round(y, 4)) for x, y in vertices)
        if key in seen_polygons:
            continue
        seen_polygons.add(key)
        cut = cuts.get(parcel_index) if cuts else None
        if cut:
            included_area = cut["area"]
        label_point = cut["label_point"] if cut else parcel.label_point or polygon_centroid(vertices)
        marks.append(
            {
                "parcel_no": parcel.label,
                "parcel_index": parcel_index,
                "vertices": vertices,
                "label_point": label_point,
                "included_area": included_area,
                "full_area": parcel.area,
                "include_type": "완전편입" if is_full_inclusion(parcel.area, included_area) else "부분편입",
            }
        )
    return marks, base_radius


def annotated_dxf_output_path(output_folder: Path, output_name: str, mode: str) -> Path:
    stem = Path(output_name).stem or Path(DEFAULT_OUTPUT_NAME).stem
    return output_folder / f"{stem}_{mode}_지적검토.dxf"


def status_dxf_output_path(output_folder: Path, output_name: str, suffix: str) -> Path:
    stem = Path(output_name).stem or Path(DEFAULT_OUTPUT_NAME).stem
    return output_folder / f"{stem}_{suffix}.dxf"


def alternate_output_path(path: Path) -> Path:
    for index in range(1, 1000):
        candidate = path.with_name(f"{path.stem}_{index}{path.suffix}")
        if not candidate.exists():
            return candidate
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    return path.with_name(f"{path.stem}_{timestamp}{path.suffix}")


def save_workbook_with_permission_fallback(wb, output_path: Path) -> tuple[Path, str]:
    try:
        wb.save(output_path)
        return output_path, ""
    except PermissionError as exc:
        fallback_path = alternate_output_path(output_path)
        try:
            wb.save(fallback_path)
        except PermissionError:
            raise PermissionError(
                f"엑셀 저장 권한이 없습니다.\n"
                f"파일이 열려 있으면 닫고 다시 실행해주세요.\n"
                f"대상 파일: {output_path}"
            ) from exc
        return fallback_path, f"기존 엑셀 파일이 열려 있거나 잠겨 있어 {fallback_path.name}로 저장했습니다."


def write_text_with_permission_fallback(
    output_path: Path,
    text: str,
    encoding: str,
) -> tuple[Path, str]:
    try:
        output_path.write_text(text, encoding=encoding, newline="")
        return output_path, ""
    except UnicodeEncodeError:
        try:
            output_path.write_text(text, encoding="utf-8", newline="")
            return output_path, ""
        except PermissionError as exc:
            fallback_path = alternate_output_path(output_path)
            fallback_path.write_text(text, encoding="utf-8", newline="")
            return fallback_path, f"기존 DXF 파일이 열려 있거나 잠겨 있어 {fallback_path.name}로 저장했습니다."
    except PermissionError as exc:
        fallback_path = alternate_output_path(output_path)
        try:
            fallback_path.write_text(text, encoding=encoding, newline="")
        except UnicodeEncodeError:
            fallback_path.write_text(text, encoding="utf-8", newline="")
        except PermissionError:
            raise PermissionError(
                f"DXF 저장 권한이 없습니다.\n"
                f"CAD/GRM에서 같은 파일이 열려 있으면 닫고 다시 실행해주세요.\n"
                f"대상 파일: {output_path}"
            ) from exc
        return fallback_path, f"기존 DXF 파일이 열려 있거나 잠겨 있어 {fallback_path.name}로 저장했습니다."


def create_annotated_review_dxf(
    dxf_path: Path,
    output_folder: Path,
    output_name: str,
    mode: str,
    *,
    components=None,
    cuts=None,
) -> dict:
    cuts = cuts or {}
    marks, circle_radius = collect_dxf_review_marks(dxf_path, components=components, cuts=cuts)
    lines, encoding = read_text_lines_with_encoding(dxf_path)
    next_handle = next_dxf_handle_factory(lines)
    owner_handle = find_model_space_owner_handle(lines)
    layer_colors = {
        HATCH_MARK_LAYER: HATCH_MARK_ACI,
        CIRCLE_MARK_LAYER: MARK_ORANGE_ACI,
        PARTIAL_HATCH_MARK_LAYER: PARTIAL_HATCH_MARK_ACI,
        PARTIAL_CIRCLE_MARK_LAYER: PARTIAL_CIRCLE_MARK_ACI,
    }
    if cuts:
        layer_colors[CUT_BOUNDARY_LAYER] = CUT_BOUNDARY_ACI
    ensure_dxf_layers(lines, layer_colors, next_handle)

    entity_lines: list[str] = []
    hatch_count = 0
    partial_count = 0
    full_count = 0
    for mark in marks:
        is_partial = mark.get("include_type") == "부분편입"
        if is_partial:
            partial_count += 1
            hatch_layer = PARTIAL_HATCH_MARK_LAYER
            hatch_color = PARTIAL_HATCH_MARK_ACI
            circle_layer = PARTIAL_CIRCLE_MARK_LAYER
            circle_color = PARTIAL_CIRCLE_MARK_ACI
        else:
            full_count += 1
            hatch_layer = HATCH_MARK_LAYER
            hatch_color = HATCH_MARK_ACI
            circle_layer = CIRCLE_MARK_LAYER
            circle_color = MARK_ORANGE_ACI
        cut = cuts.get(mark["parcel_index"])
        parts = cut["parts"] if cut else [(mark["vertices"], [])]
        for vertices, holes in parts:
            entity_lines.extend(make_dxf_hatch(vertices, next_handle(), owner_handle, hatch_layer, hatch_color, holes=holes))
        hatch_count += len(parts)
        entity_lines.extend(
            make_dxf_circle(
                mark["label_point"],
                circle_radius,
                next_handle(),
                owner_handle,
                circle_layer,
                circle_color,
            )
        )
    entity_lines.extend(make_cut_boundary_entities(cuts, next_handle, owner_handle))
    insert_dxf_entities(lines, entity_lines)
    update_dxf_handseed(lines, max_dxf_handle(lines) + 1)

    output_folder.mkdir(parents=True, exist_ok=True)
    output_path = annotated_dxf_output_path(output_folder, output_name, mode)
    output_text = "\r\n".join(lines) + "\r\n"
    write_encoding = "utf-8" if encoding.lower() == "utf-8-sig" else encoding
    output_path, save_note = write_text_with_permission_fallback(
        output_path,
        output_text,
        write_encoding,
    )
    return {
        "path": output_path,
        "mark_count": len(marks),
        "circle_count": len(marks),
        "hatch_count": hatch_count,
        "full_count": full_count,
        "partial_count": partial_count,
        "save_note": save_note,
    }


def owner_status_key(owner_type: str) -> str:
    text = normalize_header_text(owner_type)
    if not text:
        return "기타"
    if "국유" in text:
        return "국유지"
    if "도유" in text:
        return "도유지"
    if "시유" in text:
        return "시유지"
    if "군유" in text:
        return "군유지"
    if "구유" in text:
        return "구유지"
    if any(keyword in text for keyword in ("공유", "지방자치")):
        return "공유지"
    if "개인" in text:
        return "개인"
    if "법인" in text:
        return "법인"
    if "종중" in text:
        return "종중"
    if "사유" in text:
        return "사유지"
    return "기타"


def land_category_status_key(land_category: str) -> str:
    text = normalize_header_text(land_category)
    if not text:
        return "기타"
    if text in LAND_CATEGORY_STATUS_STYLES:
        return text
    for key in LAND_CATEGORY_STATUS_STYLES:
        if key != "기타" and key in text:
            return key
    return "기타"


def ordered_status_keys(group_counts: Counter[str], order: list[str]) -> list[str]:
    ordered = [key for key in order if group_counts.get(key, 0)]
    extras = sorted(key for key in group_counts if key not in set(order))
    return ordered + extras


def status_map_table_title(theme: str) -> str:
    if theme == "owner":
        return "소유자별 현황"
    if theme == "land_category":
        return "지목별 현황"
    return "현황"


def estimated_dxf_text_width(text: str, height: float) -> float:
    width = 0.0
    for char in str(text):
        width += height * (1.0 if ord(char) > 127 else 0.58)
    return width


def table_text_x(
    text: str,
    left: float,
    width: float,
    height: float,
    padding: float,
    align: str = "left",
) -> float:
    if align == "center":
        return left + max(padding, (width - estimated_dxf_text_width(text, height)) / 2.0)
    if align == "right":
        return left + max(padding, width - padding - estimated_dxf_text_width(text, height))
    return left + padding


def status_map_summary_records(
    marks: list[dict],
    group_key,
    order: list[str],
) -> tuple[list[dict], float, int, Counter[str], Counter[str]]:
    group_areas: defaultdict[str, float] = defaultdict(float)
    group_counts: Counter[str] = Counter()
    for mark in marks:
        key = group_key(mark)
        group_counts[key] += 1
        group_areas[key] += float(mark.get("included_area") or 0.0)

    total_area = sum(group_areas.values())
    total_count = sum(group_counts.values())
    records: list[dict] = []
    for key in ordered_status_keys(group_counts, order):
        area = group_areas[key]
        ratio = (area / total_area * 100.0) if total_area else 0.0
        records.append(
            {
                "key": key,
                "area": area,
                "ratio": ratio,
                "count": group_counts[key],
            }
        )
    return records, total_area, total_count, Counter(group_counts), Counter(group_areas)


def status_map_marks_bbox(marks: list[dict]) -> tuple[float, float, float, float]:
    all_points = [point for mark in marks for point in mark.get("vertices", [])]
    if not all_points:
        return 0.0, 0.0, 100.0, 100.0
    xs = [point[0] for point in all_points]
    ys = [point[1] for point in all_points]
    return min(xs), min(ys), max(xs), max(ys)


def add_status_map_legend_and_table(
    entity_lines: list[str],
    marks: list[dict],
    theme: str,
    styles: dict[str, tuple[str, int]],
    group_key,
    order: list[str],
    next_handle,
    owner_handle: str | None,
) -> dict:
    records, total_area, total_count, group_counts, group_areas = status_map_summary_records(
        marks,
        group_key,
        order,
    )
    if not records:
        return {
            "group_counts": dict(group_counts),
            "group_areas": dict(group_areas),
            "total_area": total_area,
            "total_count": total_count,
        }

    min_x, min_y, max_x, max_y = status_map_marks_bbox(marks)
    span = max(max_x - min_x, max_y - min_y, 1.0)
    unit = max(1.8, min(span / 520.0, 18.0))
    text_h = unit * 1.65
    title_h = unit * 2.78
    row_h = unit * 4.2
    padding = unit * 1.1
    title_icon = unit * 2.78
    swatch_w = unit * 6.95
    swatch_h = unit * 2.4
    x0 = min_x
    y0 = min_y - row_h * 2.5

    legend_title_x = x0 + unit * 6.55
    entity_lines.extend(
        make_dxf_text(
            "범례",
            (legend_title_x, y0),
            title_h,
            next_handle(),
            owner_handle,
            STATUS_LEGEND_LAYER,
            7,
        )
    )
    entity_lines.extend(
        make_dxf_hatch(
            rectangle_vertices(x0, y0 + title_icon, title_icon, title_icon),
            next_handle(),
            owner_handle,
            STATUS_LEGEND_LAYER,
            HATCH_MARK_ACI,
        )
    )
    entity_lines.extend(
        make_dxf_rectangle_lines(
            x0,
            y0 + title_icon,
            title_icon,
            title_icon,
            next_handle,
            owner_handle,
            STATUS_LEGEND_LAYER,
            7,
        )
    )

    swatch_x = x0 + unit * 2.15
    swatch_text_x = x0 + unit * 12.95
    current_y = y0 - row_h * 0.82
    for record in records:
        key = record["key"]
        layer_name, color = styles.get(key, styles["기타"])
        swatch_vertices = rectangle_vertices(swatch_x, current_y, swatch_w, swatch_h)
        entity_lines.extend(
            make_dxf_hatch(
                swatch_vertices,
                next_handle(),
                owner_handle,
                layer_name,
                color,
            )
        )
        entity_lines.extend(
            make_dxf_rectangle_lines(
                swatch_x,
                current_y,
                swatch_w,
                swatch_h,
                next_handle,
                owner_handle,
                STATUS_LEGEND_LAYER,
                7,
            )
        )
        entity_lines.extend(
            make_dxf_text(
                key,
                (swatch_text_x, current_y - text_h * 1.32),
                text_h,
                next_handle(),
                owner_handle,
                STATUS_LEGEND_LAYER,
                7,
            )
        )
        current_y -= row_h

    table_x = x0
    table_title_y = current_y - row_h * 2.08
    table_top = table_title_y - row_h * 0.59
    col_widths = [unit * 15.25, unit * 15.4, unit * 12.85, unit * 18.0, unit * 25.0]
    table_w = sum(col_widths)
    table_rows = [
        ["구분", "면적(㎡)", "구성비(%)", "필지수(필지)", "비고"],
        [
            "구역계 면적",
            format_dxf_area(total_area),
            "100.0" if total_area else "0.0",
            str(total_count),
            "계 + 면적오차",
        ],
    ]
    for record in records:
        table_rows.append(
            [
                record["key"],
                format_dxf_area(record["area"]),
                format_dxf_ratio(record["ratio"]),
                str(record["count"]),
                "",
            ]
        )

    entity_lines.extend(
        make_dxf_text(
            status_map_table_title(theme),
            (table_x + unit * 6.55, table_title_y),
            title_h,
            next_handle(),
            owner_handle,
            STATUS_TABLE_LAYER,
            5,
        )
    )
    entity_lines.extend(
        make_dxf_hatch(
            rectangle_vertices(table_x, table_title_y + title_icon, title_icon, title_icon),
            next_handle(),
            owner_handle,
            STATUS_TABLE_LAYER,
            HATCH_MARK_ACI,
        )
    )
    entity_lines.extend(
        make_dxf_rectangle_lines(
            table_x,
            table_title_y + title_icon,
            title_icon,
            title_icon,
            next_handle,
            owner_handle,
            STATUS_TABLE_LAYER,
            7,
        )
    )

    table_h = row_h * len(table_rows)
    cursor_x = table_x
    for width in col_widths[:-1]:
        cursor_x += width
        entity_lines.extend(
            make_dxf_line(
                (cursor_x, table_top),
                (cursor_x, table_top - table_h),
                next_handle(),
                owner_handle,
                STATUS_TABLE_LAYER,
                7,
            )
        )
    for row_index in range(len(table_rows) + 1):
        y = table_top - row_h * row_index
        entity_lines.extend(
            make_dxf_line(
                (table_x, y),
                (table_x + table_w, y),
                next_handle(),
                owner_handle,
                STATUS_TABLE_LAYER,
                7,
            )
        )

    for row_index, values in enumerate(table_rows):
        text_y = table_top - row_h * row_index - row_h * 0.68
        cursor_x = table_x
        for col_index, value in enumerate(values):
            align = "center" if row_index == 0 or col_index in {1, 2, 3} else "left"
            text_x = table_text_x(
                value,
                cursor_x,
                col_widths[col_index],
                text_h,
                padding,
                align,
            )
            entity_lines.extend(
                make_dxf_text(
                    value,
                    (text_x, text_y),
                    text_h,
                    next_handle(),
                    owner_handle,
                    STATUS_TABLE_LAYER,
                    7,
                )
            )
            cursor_x += col_widths[col_index]

    return {
        "group_counts": dict(group_counts),
        "group_areas": dict(group_areas),
        "total_area": total_area,
        "total_count": total_count,
    }


def collect_status_map_marks(
    dxf_path: Path,
    land_records: dict[str, dict] | None,
    *,
    components=None,
    cuts=None,
) -> list[dict]:
    land_records = land_records or {}
    site_boundaries, parcels, label_to_indices = components or read_dxf_cadastral_components(dxf_path)
    active_sites = active_site_boundaries(site_boundaries, parcels)
    if not active_sites:
        raise RuntimeError("구역계 내부에서 편입 필지를 찾지 못했습니다.")

    marks: list[dict] = []
    seen_polygons: set[tuple[tuple[float, float], ...]] = set()
    for parcel_no, parcel_indices in label_to_indices.items():
        for parcel_index in parcel_indices:
            parcel = parcels[parcel_index]
            included_area = 0.0
            for site in active_sites:
                triangles = site.get("triangles") or triangulate_polygon(site["vertices"])
                if not triangles:
                    continue
                triangle_bboxes = site.get("triangle_bboxes") or [
                    polygon_bbox(triangle) for triangle in triangles
                ]
                included_area += polygon_intersection_area(
                    parcel.vertices,
                    triangles,
                    triangle_bboxes,
                )
            if included_area <= 0.05:
                continue
            vertices = clean_polygon(parcel.vertices)
            if len(vertices) < 3:
                continue
            polygon_key = tuple((round(x, 4), round(y, 4)) for x, y in vertices)
            if polygon_key in seen_polygons:
                continue
            seen_polygons.add(polygon_key)
            record_key = parcel_record_key(parcel_no, parcel_index)
            land_record = land_records.get(record_key) or land_records.get(parcel_no, {})
            cut = cuts.get(parcel_index) if cuts else None
            marks.append(
                {
                    "parcel_no": parcel_no,
                    "parcel_index": parcel_index,
                    "vertices": vertices,
                    "included_area": cut["area"] if cut else included_area,
                    "full_area": parcel.area,
                    "owner_type": land_record.get("owner_type", ""),
                    "land_category": land_record.get("land_category")
                    or land_category_from_label(parcel.raw_label, parcel_no),
                }
            )
    marks.sort(key=lambda item: natural_parcel_key(item["parcel_no"]))
    return marks


def create_status_map_dxf(
    dxf_path: Path,
    output_folder: Path,
    output_name: str,
    theme: str,
    land_records: dict[str, dict] | None,
    *,
    components=None,
    cuts=None,
) -> dict:
    if theme == "owner":
        suffix = "소유자별현황도"
        styles = OWNER_STATUS_STYLES
        group_key = lambda mark: owner_status_key(mark.get("owner_type", ""))
        order = OWNER_STATUS_ORDER
    elif theme == "land_category":
        suffix = "지목별현황도"
        styles = LAND_CATEGORY_STATUS_STYLES
        group_key = lambda mark: land_category_status_key(mark.get("land_category", ""))
        order = LAND_CATEGORY_STATUS_ORDER
    else:
        raise ValueError(f"지원하지 않는 현황도 종류입니다: {theme}")

    cuts = cuts or {}
    marks = collect_status_map_marks(dxf_path, land_records, components=components, cuts=cuts)
    lines, encoding = read_text_lines_with_encoding(dxf_path)
    next_handle = next_dxf_handle_factory(lines)
    owner_handle = find_model_space_owner_handle(lines)
    layer_colors = {layer_name: color for layer_name, color in styles.values()}
    layer_colors.update(
        {
            STATUS_LEGEND_LAYER: 7,
            STATUS_TABLE_LAYER: 7,
        }
    )
    if cuts:
        layer_colors[CUT_BOUNDARY_LAYER] = CUT_BOUNDARY_ACI
    ensure_dxf_layers(lines, layer_colors, next_handle)

    group_counts: Counter[str] = Counter()
    entity_lines: list[str] = []
    hatch_count = 0
    for mark in marks:
        key = group_key(mark)
        layer_name, color = styles.get(key, styles["기타"])
        group_counts[key] += 1
        cut = cuts.get(mark["parcel_index"])
        parts = cut["parts"] if cut else [(mark["vertices"], [])]
        for vertices, holes in parts:
            entity_lines.extend(make_dxf_hatch(vertices, next_handle(), owner_handle, layer_name, color, holes=holes))
        hatch_count += len(parts)
    entity_lines.extend(make_cut_boundary_entities(cuts, next_handle, owner_handle))
    summary = add_status_map_legend_and_table(
        entity_lines,
        marks,
        theme,
        styles,
        group_key,
        order,
        next_handle,
        owner_handle,
    )
    insert_dxf_entities(lines, entity_lines)
    update_dxf_handseed(lines, max_dxf_handle(lines) + 1)

    output_folder.mkdir(parents=True, exist_ok=True)
    output_path = status_dxf_output_path(output_folder, output_name, suffix)
    output_text = "\r\n".join(lines) + "\r\n"
    write_encoding = "utf-8" if encoding.lower() == "utf-8-sig" else encoding
    output_path, save_note = write_text_with_permission_fallback(
        output_path,
        output_text,
        write_encoding,
    )
    return {
        "path": output_path,
        "theme": theme,
        "mark_count": len(marks),
        "hatch_count": hatch_count,
        "group_counts": summary.get("group_counts") or dict(group_counts),
        "group_areas": summary.get("group_areas") or {},
        "total_area": summary.get("total_area", 0.0),
        "save_note": save_note,
    }


def detail_sheet(wb):
    if DETAIL_SHEET_NAME in wb.sheetnames:
        return wb[DETAIL_SHEET_NAME]
    if LEGACY_DETAIL_SHEET_NAME in wb.sheetnames:
        ws = wb[LEGACY_DETAIL_SHEET_NAME]
        ws.title = DETAIL_SHEET_NAME
        return ws
    split_sheets = [
        wb[sheet_name]
        for sheet_name in wb.sheetnames
        if sheet_name.startswith(f"{DETAIL_SHEET_NAME}_")
    ]
    if split_sheets:
        return split_sheets[0]
    raise RuntimeError(f"엑셀에서 '{DETAIL_SHEET_NAME}' 탭을 찾지 못했습니다.")


def safe_output_name(template_path: Path | None) -> str:
    return DEFAULT_OUTPUT_NAME


def convert_xls_to_xlsx_with_excel(src: Path, dst: Path) -> bool:
    script = f"""
$src = {json.dumps(str(src))}
$dst = {json.dumps(str(dst))}
$excel = $null
$wb = $null
try {{
  $excel = New-Object -ComObject Excel.Application
  $excel.Visible = $false
  $excel.DisplayAlerts = $false
  $wb = $excel.Workbooks.Open($src)
  $wb.SaveAs($dst, 51)
  exit 0
}} catch {{
  Write-Error $_
  exit 1
}} finally {{
  if ($wb -ne $null) {{
    $wb.Close($false) | Out-Null
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) | Out-Null
  }}
  if ($excel -ne $null) {{
    $excel.Quit() | Out-Null
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel) | Out-Null
  }}
}}
"""
    result = subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return result.returncode == 0 and dst.exists()


def style_cell(
    cell,
    font: Font | None = None,
    fill: PatternFill | None = None,
    alignment: Alignment | None = None,
    border: Border | None = None,
) -> None:
    if font:
        cell.font = font
    if fill:
        cell.fill = fill
    if alignment:
        cell.alignment = alignment
    if border:
        cell.border = border


def create_default_workbook():
    wb = Workbook()
    cover = wb.active
    cover.title = COVER_SHEET_NAME
    detail = wb.create_sheet(DETAIL_SHEET_NAME)

    title_font = Font(name="맑은 고딕", size=16, bold=True)
    header_font = Font(name="맑은 고딕", size=10, bold=True)
    body_font = Font(name="맑은 고딕", size=10)
    gray_fill = PatternFill("solid", fgColor="BFBFBF")
    total_fill = PatternFill("solid", fgColor="D9D9D9")
    thin = Side(style="thin", color="808080")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    center = Alignment(horizontal="center", vertical="center", wrap_text=True)
    right = Alignment(horizontal="right", vertical="center")

    cover.merge_cells("A1:G1")
    style_cell(cover["A1"], title_font, None, center)
    cover["A1"] = "편입토지조서 총괄표"
    summary_rows = {
        3: ["1. 소유자별 편입토지조서", None, None, None, None, None, None],
        4: ["구    분", None, "총 계", None, DETAIL_SHEET_NAME, None, "비고"],
        5: [None, None, "필지수", "편입면적(㎡)", "필지수", "편입면적(㎡)", None],
        6: ["국 유 지", None, "=E6", "=F6", "=SUM(E7:E7)", "=SUM(F7:F7)", None],
        7: [None, "국유지", "=E7", "=F7", f'=COUNTIF(\'{DETAIL_SHEET_NAME}\'!$K$4:$K$16,"국유지")', f'=SUMIF(\'{DETAIL_SHEET_NAME}\'!$K$4:$K$16,"국유지",\'{DETAIL_SHEET_NAME}\'!$H$4:$H$16)', None],
        8: ["시·도유지", None, "=E8", "=F8", "=SUM(E9:E9)", "=SUM(F9:F9)", None],
        9: [None, "공유지", "=E9", "=F9", "=0", "=0", None],
        10: ["사 유 지", None, "=E10", "=F10", "=SUM(E11:E13)", "=SUM(F11:F13)", None],
        11: [None, "개인", "=E11", "=F11", f'=COUNTIF(\'{DETAIL_SHEET_NAME}\'!$K$4:$K$16,"개인")', f'=SUMIF(\'{DETAIL_SHEET_NAME}\'!$K$4:$K$16,"개인",\'{DETAIL_SHEET_NAME}\'!$H$4:$H$16)', None],
        12: [None, "법인", "=E12", "=F12", f'=COUNTIF(\'{DETAIL_SHEET_NAME}\'!$K$4:$K$16,"법인")', f'=SUMIF(\'{DETAIL_SHEET_NAME}\'!$K$4:$K$16,"법인",\'{DETAIL_SHEET_NAME}\'!$H$4:$H$16)', None],
        13: [None, "기타단체", "=E13", "=F13", f'=COUNTIF(\'{DETAIL_SHEET_NAME}\'!$K$4:$K$16,"기타단체")', f'=SUMIF(\'{DETAIL_SHEET_NAME}\'!$K$4:$K$16,"기타단체",\'{DETAIL_SHEET_NAME}\'!$H$4:$H$16)', None],
        14: ["합   계", None, "=E14", "=F14", "=SUM(E10,E8,E6)", "=SUM(F10,F8,F6)", None],
        16: ["2. 지목별 편입토지조서", None, None, None, None, None, None],
        17: ["구    분", None, "총 계", None, DETAIL_SHEET_NAME, None, "비 고"],
        18: [None, None, "필지수", "편입면적(㎡)", "필지수", "편입면적(㎡)", None],
    }
    land_categories = [
        ("전", "전"),
        ("답", "답"),
        ("구 거", "구거"),
        ("대 지", "대"),
        ("임 야", "임야"),
        ("공 원", "공원"),
        ("도 로", "도로"),
        ("제 방", "제방"),
        ("하 천", "하천"),
        ("잡종지", "잡종지"),
        ("유 지", "유지"),
        ("수도용지", "수도용지"),
        ("주 차 장", "주차장"),
    ]
    for offset, (label, criteria) in enumerate(land_categories, 19):
        summary_rows[offset] = [
            "지\n목" if offset == 19 else None,
            label,
            f"=E{offset}",
            f"=F{offset}",
            f'=COUNTIF(\'{DETAIL_SHEET_NAME}\'!$E$4:$E$16,"{criteria}")',
            f'=SUMIF(\'{DETAIL_SHEET_NAME}\'!$E$4:$E$16,"{criteria}",\'{DETAIL_SHEET_NAME}\'!$H$4:$H$16)',
            None,
        ]
    summary_rows[32] = ["합  계", None, "=SUM(C19:C31)", "=SUM(D19:D31)", "=SUM(E19:E31)", "=SUM(F19:F31)", None]

    for row, values in summary_rows.items():
        for col, value in enumerate(values, 1):
            cell = cover.cell(row, col, value)
            style_cell(cell, body_font, None, center, border)
            if row in {4, 5, 17, 18}:
                style_cell(cell, header_font, gray_fill, center, border)
            if row in {6, 8, 10, 14, 32}:
                style_cell(cell, header_font, total_fill, center, border)
            if col in {4, 6} and isinstance(value, str) and value.startswith("="):
                cell.number_format = "#,##0"
    cover.merge_cells("A4:B5")
    cover.merge_cells("C4:D4")
    cover.merge_cells("E4:F4")
    cover.merge_cells("A6:B6")
    cover.merge_cells("A8:B8")
    cover.merge_cells("A10:B10")
    cover.merge_cells("A14:B14")
    cover.merge_cells("A17:B18")
    cover.merge_cells("C17:D17")
    cover.merge_cells("E17:F17")
    cover.merge_cells("A19:A31")
    cover.merge_cells("A32:B32")
    for column, width in {"A": 13, "B": 13, "C": 12, "D": 16, "E": 12, "F": 16, "G": 14}.items():
        cover.column_dimensions[column].width = width
    cover.print_area = "A1:G32"

    detail.merge_cells("A1:N1")
    detail["A1"] = DETAIL_SHEET_NAME
    style_cell(detail["A1"], title_font, None, center)
    headers = [
        "일련번호",
        "면",
        "리",
        "지번",
        "지목",
        "공부면적(㎡)\n(토지대장)",
        "편입면적(㎡)\n(CAD)",
        "적용면적(㎡)",
        "공시지가",
        "편입여부",
        "소유자",
        "성명",
        "주소",
        "비고",
    ]
    for col, header in enumerate(headers, 1):
        cell = detail.cell(3, col, header)
        style_cell(cell, header_font, gray_fill, center, border)
    for row in range(4, 17):
        detail.row_dimensions[row].height = 24
        for col in range(1, 15):
            cell = detail.cell(row, col)
            style_cell(cell, body_font, None, center, border)
            if col in {6, 7, 8, 9}:
                cell.alignment = right
                cell.number_format = "#,##0"
    detail.merge_cells("A17:E17")
    detail["A17"] = "총계"
    for col in range(1, 15):
        cell = detail.cell(17, col)
        style_cell(cell, header_font, total_fill, center, border)
        if col in {6, 7, 8}:
            cell.number_format = "#,##0"
    detail["F17"] = "=SUBTOTAL(109,F4:F16)"
    detail["G17"] = "=SUBTOTAL(109,G4:G16)"
    detail["H17"] = "=SUBTOTAL(109,H4:H16)"
    widths = {
        "A": 10,
        "B": 12,
        "C": 12,
        "D": 14,
        "E": 12,
        "F": 15,
        "G": 15,
        "H": 15,
        "I": 12,
        "J": 12,
        "K": 14,
        "L": 18,
        "M": 36,
        "N": 14,
    }
    for column, width in widths.items():
        detail.column_dimensions[column].width = width
    detail.sheet_view.showGridLines = False
    detail.freeze_panes = "A4"
    detail.print_area = "A1:N17"
    return wb


def load_template_workbook(template_path: Path | None):
    if Workbook is None or load_workbook is None:
        raise RuntimeError("openpyxl이 설치되어 있지 않아 엑셀 파일을 만들 수 없습니다.")

    if template_path is None:
        return create_default_workbook(), "프로그램 기본 양식"

    suffix = template_path.suffix.lower()
    if suffix in {".xlsx", ".xlsm"}:
        return load_workbook(template_path), "템플릿 직접 사용"

    if suffix == ".xls":
        with tempfile.TemporaryDirectory(prefix="cad_jijeok_") as temp_dir:
            converted = Path(temp_dir) / f"{template_path.stem}.xlsx"
            if convert_xls_to_xlsx_with_excel(template_path, converted):
                return load_workbook(converted), "Excel COM으로 .xls 변환"
        raise RuntimeError(".xls 파일을 xlsx로 변환하지 못했습니다. Excel에서 파일을 열어 .xlsx로 저장한 뒤 다시 선택해주세요.")

    raise RuntimeError("지원하지 않는 엑셀 형식입니다. .xlsx, .xlsm, .xls 파일을 선택해주세요.")


def get_or_create_review_sheet(wb):
    if REVIEW_SHEET_NAME in wb.sheetnames:
        del wb[REVIEW_SHEET_NAME]

    if DETAIL_SHEET_NAME in wb.sheetnames or LEGACY_DETAIL_SHEET_NAME in wb.sheetnames:
        sheet_name = DETAIL_SHEET_NAME if DETAIL_SHEET_NAME in wb.sheetnames else LEGACY_DETAIL_SHEET_NAME
        index = wb.sheetnames.index(sheet_name) + 1
        return wb.create_sheet(REVIEW_SHEET_NAME, index)
    return wb.create_sheet(REVIEW_SHEET_NAME)


def write_review_sheet(
    ws,
    dxf_summary: dict,
    settings: dict,
    template_note: str,
    area_result: dict | None = None,
) -> None:
    thin_gray = Side(style="thin", color="D9D9D9")
    header_fill = PatternFill("solid", fgColor="1F4E78")
    sub_fill = PatternFill("solid", fgColor="D9EAF7")
    red_fill = PatternFill("solid", fgColor="FCE4D6")
    white_font = Font(color="FFFFFF", bold=True)
    red_font = Font(color="C00000", bold=True)

    ws.sheet_view.showGridLines = False
    ws.freeze_panes = "A8"

    ws["A1"] = f"{DETAIL_SHEET_NAME} 지적 검토"
    ws["A1"].font = Font(size=16, bold=True)
    ws["A2"] = f"생성일시: {datetime.now().strftime('%Y-%m-%d %H:%M')}"
    ws["A3"] = f"DXF: {settings.get('dxf_path', '')}"
    ws["A4"] = f"서식엑셀: {settings.get('template_path', '') or '(미선택)'}"
    ws["A5"] = f"저장위치: {settings.get('output_folder', '')}"
    ws["A6"] = f"템플릿 처리: {template_note}"

    summary_rows = [
        ["검토 항목", "값"],
        ["DXF 전체 엔티티 종류 수", len(dxf_summary.get("entity_counts", []))],
        ["DXF TEXT/MTEXT 수", dxf_summary.get("text_count", 0)],
        ["SITE 후보 폴리라인 수", dxf_summary.get("site_candidate_count", 0)],
        ["해치/대상필지 후보 수", dxf_summary.get("hatch_candidate_count", 0)],
    ]
    if area_result:
        summary_rows.extend(
            [
                ["DXF 지적 폴리라인 수", area_result.get("dxf_parcel_count", 0)],
                ["지번 매칭 폴리라인 수", area_result.get("labeled_parcel_count", 0)],
                [f"{DETAIL_SHEET_NAME} 검토면적 작성 행", area_result.get("written_count", 0)],
                ["완전편입 작성 행", area_result.get("full_count", 0)],
                ["부분편입 작성 행", area_result.get("partial_count", 0)],
                ["오차 주황색 표시 행", area_result.get("orange_count", 0)],
                ["미매칭 지번 수", area_result.get("missing_count", 0)],
                ["SITE 대상지 면적", area_result.get("site_area", 0)],
                ["검토면적 합계", area_result.get("total_review_area", 0)],
                ["편입면적 합계", area_result.get("total_input_area", 0)],
                ["검토면적-SITE 차이", area_result.get("diff_review_minus_site", 0)],
                ["검토면적-편입면적 차이", area_result.get("diff_review_minus_input", 0)],
            ]
        )
    start_row = 8
    for r_index, row in enumerate(summary_rows, start_row):
        for c_index, value in enumerate(row, 1):
            cell = ws.cell(r_index, c_index, value)
            cell.border = Border(bottom=thin_gray)
            if r_index == start_row:
                cell.fill = header_fill
                cell.font = white_font
            elif c_index == 1:
                cell.fill = sub_fill
                cell.font = Font(bold=True)

    review_header_row = start_row + len(summary_rows) + 2
    headers = [
        "리",
        "지번",
        "구분",
        "공부면적",
        "편입면적",
        "검토면적",
        "차이",
        "후보수",
    ]
    for col, header in enumerate(headers, 1):
        cell = ws.cell(review_header_row, col, header)
        cell.fill = header_fill
        cell.font = white_font
        cell.alignment = Alignment(horizontal="center")
        cell.border = Border(top=thin_gray, bottom=thin_gray)

    detail_start_row = review_header_row + 1
    detail_rows = (area_result or {}).get("top_differences", [])[:30]
    if detail_rows:
        for row_index, item in enumerate(detail_rows, detail_start_row):
            values = [
                item.get("ri"),
                item.get("parcel_no"),
                item.get("mode"),
                item.get("ledger_area"),
                item.get("input_area"),
                item.get("review_area"),
                item.get("difference"),
                item.get("candidate_count"),
            ]
            for col, value in enumerate(values, 1):
                cell = ws.cell(row_index, col, value)
                cell.border = Border(bottom=thin_gray)
                if col in {4, 5, 6, 7}:
                    cell.number_format = "#,##0.##########"
                if col == 7 and value is not None and abs(value) >= 1.0:
                    cell.font = red_font
                    cell.fill = red_fill
    else:
        row_index = detail_start_row
        values = ["", "", "", "", "", "", "", "표시할 차이 항목 없음"]
        for col, value in enumerate(values, 1):
            ws.cell(row_index, col, value).border = Border(bottom=thin_gray)

    missing = (area_result or {}).get("missing", [])
    layer_row = detail_start_row + max(len(detail_rows), 1) + 3
    if missing:
        ws.cell(layer_row - 2, 1, "미매칭 지번").font = red_font
        ws.cell(layer_row - 1, 1, ", ".join(missing[:50]))
        ws.cell(layer_row - 1, 1).font = red_font

    ws.cell(layer_row, 1, "DXF 주요 레이어/엔티티").font = Font(bold=True)
    layer_headers = ["순번", "엔티티", "레이어", "개수"]
    for col, header in enumerate(layer_headers, 1):
        cell = ws.cell(layer_row + 1, col, header)
        cell.fill = sub_fill
        cell.font = Font(bold=True)
        cell.border = Border(top=thin_gray, bottom=thin_gray)

    for idx, item in enumerate(dxf_summary.get("type_layer_counts", [])[:60], layer_row + 2):
        row_no = idx - layer_row - 1
        values = [row_no, item.get("type"), item.get("layer"), item.get("count")]
        for col, value in enumerate(values, 1):
            cell = ws.cell(idx, col, value)
            cell.border = Border(bottom=thin_gray)

    widths = {
        "A": 16,
        "B": 18,
        "C": 14,
        "D": 14,
        "E": 18,
        "F": 14,
        "G": 16,
        "H": 42,
    }
    for col, width in widths.items():
        ws.column_dimensions[col].width = width

    ws.conditional_formatting.add(
        f"G{detail_start_row}:G{detail_start_row + max(len(detail_rows), 1)}",
        FormulaRule(formula=[f"ABS($G{detail_start_row})>=1"], font=red_font, fill=red_fill),
    )


def save_review_workbook(
    template_path: Path | None,
    output_folder: Path,
    output_name: str,
    settings: dict,
) -> dict:
    wb, template_note = load_template_workbook(template_path)
    area_result = populate_dobido_review_areas(wb, Path(settings["dxf_path"]))
    if REVIEW_SHEET_NAME in wb.sheetnames:
        del wb[REVIEW_SHEET_NAME]

    output_folder.mkdir(parents=True, exist_ok=True)
    output_path = output_folder / output_name
    output_path, xlsx_save_note = save_workbook_with_permission_fallback(wb, output_path)
    dxf_result = create_annotated_review_dxf(
        Path(settings["dxf_path"]), output_folder, output_path.name, "검토용"
    )
    return {
        "xlsx_path": output_path,
        "dxf": dxf_result,
        "area": area_result,
        "save_notes": [note for note in (xlsx_save_note, dxf_result.get("save_note", "")) if note],
    }


def save_new_workbook(
    template_path: Path | None,
    output_folder: Path,
    output_name: str,
    settings: dict,
) -> dict:
    wb, template_note = load_template_workbook(template_path)
    dxf_path = Path(settings["dxf_path"])
    components = settings.get("review_components")
    cuts = settings.get("review_cuts")
    land_ledger_path = Path(settings["land_ledger_path"]) if settings.get("land_ledger_path") else None
    external_land_records, ledger_summary = load_land_ledger_records(land_ledger_path)
    vworld_summary = {"source": "", "record_count": 0}
    vworld_key = (settings.get("vworld_api_key") or "").strip()
    if vworld_key:
        review_entries = settings.get("review_entries")
        if review_entries is None:
            included_entries, admin_summary = included_parcel_region_entries_from_dxf(dxf_path, components=components)
        else:
            included_entries, admin_summary = review_entries, settings["review_summary"]
        vworld_records, vworld_summary = load_vworld_land_records_from_entries(
            included_entries,
            vworld_key,
            settings.get("vworld_domain") or "",
            settings.get("admin_code_map") or {},
        )
        vworld_summary.update(admin_summary)
        if included_entries and not vworld_summary.get("record_count", 0):
            error_preview = "\n".join(vworld_summary.get("errors", [])[:5])
            raise RuntimeError(
                "V-World 공부면적 조회가 모두 실패했습니다. API 키와 행정구역명·법정동코드를 확인해주세요."
                + (f"\n\n{error_preview}" if error_preview else "")
            )
        external_land_records = merge_land_records(vworld_records, external_land_records)
        ledger_summary = vworld_summary
    new_result = populate_dobido_new_rows(
        wb,
        dxf_path,
        external_land_records,
        components=components,
    )
    if REVIEW_SHEET_NAME in wb.sheetnames:
        del wb[REVIEW_SHEET_NAME]

    output_folder.mkdir(parents=True, exist_ok=True)
    output_path = output_folder / output_name
    output_path, xlsx_save_note = save_workbook_with_permission_fallback(wb, output_path)
    dxf_result = create_annotated_review_dxf(
        dxf_path, output_folder, output_path.name, "신규작성", components=components, cuts=cuts
    )
    owner_status_dxf = create_status_map_dxf(
        dxf_path,
        output_folder,
        output_path.name,
        "owner",
        external_land_records,
        components=components,
        cuts=cuts,
    )
    land_category_status_dxf = create_status_map_dxf(
        dxf_path,
        output_folder,
        output_path.name,
        "land_category",
        external_land_records,
        components=components,
        cuts=cuts,
    )
    status_maps = {
        "owner": owner_status_dxf,
        "land_category": land_category_status_dxf,
    }
    save_notes = [
        note
        for note in (
            xlsx_save_note,
            dxf_result.get("save_note", ""),
            owner_status_dxf.get("save_note", ""),
            land_category_status_dxf.get("save_note", ""),
        )
        if note
    ]
    return {
        "xlsx_path": output_path,
        "dxf": dxf_result,
        "status_maps": status_maps,
        "land_ledger": ledger_summary,
        "vworld": vworld_summary,
        "new": new_result,
        "save_notes": save_notes,
    }
