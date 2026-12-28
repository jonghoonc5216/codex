from __future__ import annotations

from pathlib import Path
from uuid import uuid4

import ezdxf
from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.lldxf.validator import is_valid_layer_name
from shapely import union_all
from shapely.errors import GEOSException
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient


def rename_dxf_layer(source: Path, destination: Path, old: str, new: str) -> None:
    if old.casefold() in {"0", "defpoints"} or new.casefold() in {"0", "defpoints"}:
        raise ValueError("DXF 기본 레이어 0과 DEFPOINTS는 이름 변경에 사용할 수 없습니다.")
    if not new or not is_valid_layer_name(new) or any(ord(char) < 32 for char in new):
        raise ValueError("새 레이어 이름에 사용할 수 없는 문자가 있습니다.")
    try:
        document = ezdxf.readfile(source)
        layers = {decode_dxf_unicode(layer.dxf.name).casefold(): layer for layer in document.layers}
        if new.casefold() in layers and old.casefold() != new.casefold():
            raise ValueError("도면에 같은 이름의 레이어가 이미 있습니다.")
        layer = layers.get(old.casefold())
        if layer is None:
            original_name = next((
                entity.dxf.layer for entity in document.entitydb.values()
                if entity.dxf.hasattr("layer") and decode_dxf_unicode(entity.dxf.layer).casefold() == old.casefold()
            ), old)
            layer = document.layers.new(original_name)
        if layer.dxf.name.casefold() == new.casefold():
            layer.rename(f"L-Jijeok-{uuid4().hex}")
        layer.rename(new)
        if document.dxfversion < ezdxf.const.DXF2007:
            try:
                new.encode(document.encoding)
            except UnicodeEncodeError:
                try:
                    new.encode("cp949")
                except UnicodeEncodeError:
                    pass  # Keep standard DXF Unicode escapes for this name.
                else:
                    document.encoding = "cp949"
        document.saveas(destination)
    except ezdxf.DXFError as error:
        raise ValueError("이 DXF의 레이어 이름을 변경할 수 없습니다.") from error


def polygon_parts(geometry):
    if geometry.is_empty:
        return
    if geometry.geom_type == "Polygon":
        yield orient(geometry, sign=1.0)
    elif hasattr(geometry, "geoms"):
        for part in geometry.geoms:
            yield from polygon_parts(part)


def polygon(vertices, label):
    geometry = Polygon(vertices)
    if geometry.is_empty or not geometry.is_valid or geometry.area <= 0:
        raise ValueError(f"{label} 경계가 겹치거나 면을 만들 수 없습니다. CAD에서 경계를 확인해주세요.")
    return geometry


def split_parcels(sites, parcels, selected):
    try:
        mask = union_all([polygon(site["vertices"], "구역계") for site in sites])
        results = {}
        for index in sorted(selected):
            parcel = parcels[index]
            label = parcel.label or f"필지 {index + 1}"
            original = polygon(parcel.vertices, label)
            inside = list(polygon_parts(original.intersection(mask)))
            if not inside:
                raise ValueError(f"{label}은 구역계와 겹치는 면이 없습니다.")
            outside = list(polygon_parts(original.difference(mask)))
            results[index] = {"label": label, "inside": inside, "outside": outside}
        return results
    except GEOSException as error:
        raise ValueError("구역계 또는 필지 경계가 복잡해 자를 수 없습니다. CAD에서 경계를 확인해주세요.") from error


def polygon_rings(part):
    return list(part.exterior.coords)[:-1], [list(hole.coords)[:-1] for hole in part.interiors]


def export_cut_dxf(source: Path, destination: Path, cuts) -> None:
    try:
        source_document = ezdxf.readfile(source)
        document = ezdxf.new("R2010")
        document.units = source_document.units
        document.header["$INSBASE"] = source_document.header.get("$INSBASE", (0, 0, 0))
        document.appids.new("L_JIJEOK")
        model = document.modelspace()
        for side, layer, color in [
            ("inside", "구역계안_필지", 3),
            ("outside", "구역계밖_필지", 8),
        ]:
            document.layers.new(layer, dxfattribs={"color": color})
            hole_layer = layer + "_내부공제"
            for cut in cuts.values():
                for part in cut[side]:
                    vertices, holes = polygon_rings(part)
                    exterior = model.add_lwpolyline(vertices, close=True, dxfattribs={"layer": layer})
                    exterior.set_xdata("L_JIJEOK", [(1000, cut["label"][:80])])
                    for hole in holes:
                        if not document.layers.has_entry(hole_layer):
                            document.layers.new(hole_layer, dxfattribs={"color": color})
                        interior = model.add_lwpolyline(hole, close=True, dxfattribs={"layer": hole_layer})
                        interior.set_xdata("L_JIJEOK", [(1000, cut["label"][:80])])
        document.saveas(destination)
    except ezdxf.DXFError as error:
        raise ValueError("절단 경계를 DXF로 저장할 수 없습니다.") from error
