from __future__ import annotations

from collections import Counter
from dataclasses import replace
import math
from pathlib import Path

from shapely.geometry import Point

import cadastral_core as core
from drawing_edits import polygon_rings, rename_dxf_layer, split_parcels


def layer_catalog(path: Path) -> list[dict]:
    lines = core.read_text_lines(path)
    layers = {
        name: {"name": name, "polylines": 0, "texts": 0}
        for name in core.existing_dxf_layer_names(lines)
    }
    for _, _, kind, entity in core.iter_dxf_entities(lines):
        name = core.entity_layer(entity)
        if not name:
            continue
        layer = layers.setdefault(name, {"name": name, "polylines": 0, "texts": 0})
        if kind in {"POLYLINE", "LWPOLYLINE"}:
            layer["polylines"] += 1
        elif kind in {"TEXT", "MTEXT"}:
            layer["texts"] += 1
    return sorted(layers.values(), key=lambda layer: layer["name"].casefold())


def site_extents(sites):
    min_x = min(site["bbox"][0] for site in sites)
    min_y = min(site["bbox"][1] for site in sites)
    max_x = max(site["bbox"][2] for site in sites)
    max_y = max(site["bbox"][3] for site in sites)
    return min_x, min_y, max_x, max_y


def preview_geometry(path, components, entries, label_layer):
    sites, parcels, _ = components
    min_x, min_y, max_x, max_y = site_extents(sites)
    span = max(max_x - min_x, max_y - min_y)
    if not math.isfinite(span) or span <= 0:
        return None
    pad = span * 0.25
    area = (min_x - pad, min_y - pad, max_x + pad, max_y + pad)
    included = {entry["parcel_index"] for entry in entries}

    def coordinates(vertices):
        step = max(1, math.ceil(len(vertices) / 320))
        return [
            [round((x - min_x) / span, 6), round((max_y - y) / span, 6)]
            for x, y in vertices[::step]
            if math.isfinite(x) and math.isfinite(y)
        ]

    nearby = [
        (index, parcel)
        for index, parcel in enumerate(parcels)
        if index in included or core.bbox_overlap(parcel.bbox, area)
    ]
    nearby.sort(key=lambda item: item[0] not in included)
    visible_parcels = nearby[:700]
    matched_labels = {
        (parcel.raw_label, parcel.label_point)
        for _, parcel in visible_parcels if parcel.raw_label and parcel.label_point
    }
    extra_labels = []
    labels_limited = False
    for _, _, kind, entity in core.iter_dxf_entities(core.read_text_lines(path)):
        if kind not in {"TEXT", "MTEXT"} or core.entity_layer(entity) != label_layer:
            continue
        point = core.dxf_text_point(entity)
        if not point or not (area[0] <= point[0] <= area[2] and area[1] <= point[1] <= area[3]):
            continue
        label = core.dxf_text_content(entity, kind)
        if not label or (label, point) in matched_labels:
            continue
        if len(extra_labels) == 1200:
            labels_limited = True
            break
        extra_labels.append({"text": label[:80], "point": coordinates([point])[0]})
    return {
        "width": (max_x - min_x) / span,
        "height": (max_y - min_y) / span,
        "sites": [coordinates(site["vertices"]) for site in sites[:300]],
        "parcels": [
            {
                "id": index,
                "points": coordinates(parcel.vertices),
                "included": index in included,
                "label": (parcel.raw_label or parcel.label or "")[:80],
                "labelPoint": next(iter(coordinates([parcel.label_point])), None) if parcel.label_point else None,
                "area": parcel.area if math.isfinite(parcel.area) else 0,
            }
            for index, parcel in visible_parcels
        ],
        "extraLabels": extra_labels,
        "limited": len(nearby) > 700 or len(sites) > 300 or labels_limited,
    }


class DrawingReview:
    def __init__(self, path: Path):
        self.path = path
        self.layers = layer_catalog(path)
        self.roles = self.default_roles()
        self.boundary_aliases: set[str] = set()
        self.components = None
        self.base_entries = []
        self.initial_summary = {}
        self.excluded: set[int] = set()
        self.admin_overrides: dict[int, str] = {}
        self.cuts: dict[int, dict] = {}
        self.analysis_error = ""

    def default_roles(self):
        return {
            "boundary": "",
            "parcels": "연속지적도",
            "labels": "연속지적도",
            "admin": core.ADMIN_REGION_LAYER,
        }

    def analyze(self, role_updates):
        roles = self.default_roles() | role_updates
        available = {layer["name"]: layer for layer in self.layers}
        allowed = {"boundary": "polylines", "parcels": "polylines", "labels": "texts", "admin": None}
        for name, number_key in allowed.items():
            if name not in role_updates:
                continue
            value = roles[name]
            if value == "" and name in {"boundary", "admin"}:
                continue
            if value == self.default_roles()[name]:
                continue
            if not isinstance(value, str) or value not in available or (number_key and not available[value][number_key]):
                raise ValueError("레이어와 인식 역할을 확인해주세요.")
        if roles["boundary"] and roles["boundary"] in (roles["parcels"], roles["labels"]):
            raise ValueError("구역계는 지적 경계나 지번 문자와 다른 레이어를 선택해주세요.")
        if self.components is not None and self.roles == roles:
            return

        self.roles = roles
        self.components = None
        self.base_entries = []
        self.initial_summary = {}
        self.excluded.clear()
        self.admin_overrides.clear()
        self.cuts.clear()
        self.analysis_error = ""
        try:
            self.components = core.read_dxf_cadastral_components(
                self.path, boundary_layer=roles["boundary"],
                boundary_aliases=self.boundary_aliases,
                parcel_layer=roles["parcels"], label_layer=roles["labels"],
            )
            self.base_entries, self.initial_summary = core.included_parcel_region_entries_from_dxf(
                self.path, components=self.components, admin_layer=roles["admin"],
            )
        except RuntimeError as error:
            self.analysis_error = str(error)

    def rename_layer(self, destination, old, new):
        names = {layer["name"].casefold(): layer["name"] for layer in self.layers}
        if not old or old.casefold() not in names or old == new:
            raise ValueError("변경할 레이어와 새 이름을 확인해주세요.")
        if new.casefold() in names and old.casefold() != new.casefold():
            raise ValueError("도면에 같은 이름의 레이어가 이미 있습니다.")
        old = names[old.casefold()]
        rename_dxf_layer(self.path, destination, old, new)
        updated = DrawingReview(destination)
        roles = {role: new if value == old else value for role, value in self.roles.items()}
        updated.boundary_aliases = {new if name == old else name for name in self.boundary_aliases}
        if not roles["boundary"] and core.is_site_boundary_layer(old):
            updated.boundary_aliases.add(new)
        updated.analyze(roles)
        if not self.components or not updated.components:
            return updated
        old_sites, old_parcels, _ = self.components
        new_sites, new_parcels, _ = updated.components
        candidates = {entry["parcel_index"] for entry in updated.base_entries}

        def same_parcel(index):
            return index < len(new_parcels) and (
                old_parcels[index].label == new_parcels[index].label
                and core.polygon_identity(old_parcels[index].vertices) == core.polygon_identity(new_parcels[index].vertices)
            )

        updated.excluded = {index for index in self.excluded & candidates if same_parcel(index)}
        updated.admin_overrides = {
            index: name for index, name in self.admin_overrides.items() if index in candidates and same_parcel(index)
        }
        unchanged_sites = [core.polygon_identity(site["vertices"]) for site in old_sites] == [
            core.polygon_identity(site["vertices"]) for site in new_sites
        ]
        if unchanged_sites:
            updated.cuts = {index: cut for index, cut in self.cuts.items() if same_parcel(index)}
        return updated

    def revised_cuts(self, action, selected):
        if not self.components:
            raise ValueError("도면을 먼저 분석해주세요.")
        sites, parcels, _ = self.components
        if not isinstance(selected, list) or not selected or any(
            type(index) is not int or not 0 <= index < len(parcels) for index in selected
        ):
            raise ValueError("미리보기에서 자를 필지를 선택해주세요.")
        if action == "cut":
            return self.cuts | split_parcels(sites, parcels, set(selected))
        if action == "uncut":
            return {index: cut for index, cut in self.cuts.items() if index not in set(selected)}
        raise ValueError("필지 자르기 작업을 확인해주세요.")

    def cut_preview(self):
        if not self.cuts:
            return []
        min_x, min_y, max_x, max_y = site_extents(self.components[0])
        span = max(max_x - min_x, max_y - min_y)

        def points(ring):
            vertices = list(ring.coords)[:-1]
            step = max(1, math.ceil(len(vertices) / 500))
            return [[round((x - min_x) / span, 6), round((max_y - y) / span, 6)] for x, y in vertices[::step]]

        return [
            {
                "id": index,
                "insideArea": sum(part.area for part in cut["inside"]),
                "outsideArea": sum(part.area for part in cut["outside"]),
                **{
                    side: [[points(part.exterior), *map(points, part.interiors)] for part in cut[side]]
                    for side in ("inside", "outside")
                },
            }
            for index, cut in self.cuts.items()
        ]

    def current_entries(self):
        return [
            dict(entry, admin_name=self.admin_overrides.get(entry["parcel_index"], entry["admin_name"]))
            for entry in self.base_entries if entry["parcel_index"] not in self.excluded
        ]

    def summary(self, entries):
        return dict(
            self.initial_summary,
            site_count=self.initial_summary.get("site_count", len(self.components[0]) if self.components else 0),
            included_count=len(entries),
            excluded_count=len(self.excluded),
            missing_admin_count=sum(not entry["admin_name"] for entry in entries),
            admin_names=sorted({entry["admin_name"] for entry in entries if entry["admin_name"]}),
        )

    def update(self, action, selected, admin_name):
        candidates = {entry["parcel_index"] for entry in self.base_entries}
        if not isinstance(selected, list) or any(type(index) is not int or index not in candidates for index in selected):
            raise ValueError("도면에서 편입 필지를 선택해주세요.")
        selected_ids = set(selected)
        if action == "exclude" and selected_ids - self.excluded:
            self.excluded.update(selected_ids)
            return
        if action == "restore" and selected_ids & self.excluded:
            self.excluded.difference_update(selected_ids)
            return
        if action == "assign-selected":
            targets = selected_ids - self.excluded
        elif action == "assign-unassigned":
            targets = {entry["parcel_index"] for entry in self.current_entries() if not entry["admin_name"]}
        elif action == "assign-all":
            targets = candidates - self.excluded
        elif action == "restore-admin" and selected_ids:
            for index in selected_ids:
                self.admin_overrides.pop(index, None)
            return
        else:
            raise ValueError("변경할 편입 필지를 선택해주세요.")
        if not targets:
            raise ValueError("행정구역을 적용할 편입 필지가 없습니다.")
        words = admin_name.split()
        if len(words) < 2 or not any(word.endswith(("시", "군", "구")) for word in words[:-1]) or core.looks_like_incomplete_admin_name(admin_name):
            raise ValueError("시·도, 시·군·구와 동·리까지 포함한 행정구역명을 입력해주세요.")
        self.admin_overrides.update(dict.fromkeys(targets, " ".join(words)))

    def output_components(self):
        sites, parcels, labels = self.components
        if not self.excluded:
            return self.components
        return (
            sites,
            [replace(parcel, label=None) if index in self.excluded else parcel for index, parcel in enumerate(parcels)],
            {name: [index for index in indices if index not in self.excluded] for name, indices in labels.items()},
        )

    def output_cuts(self):
        cuts = {}
        for index, cut in self.cuts.items():
            if index in self.excluded:
                continue
            pieces = cut["inside"]
            label_point = self.components[1][index].label_point
            if not label_point or not any(piece.covers(Point(label_point)) for piece in pieces):
                inside_point = max(pieces, key=lambda piece: piece.area).representative_point()
                label_point = (inside_point.x, inside_point.y)
            cuts[index] = {
                "parts": [polygon_rings(piece) for piece in pieces],
                "area": sum(piece.area for piece in pieces),
                "label_point": label_point,
            }
        return cuts

    def response(self, saved_codes, include_drawing):
        entries = self.current_entries()
        summary = self.summary(entries)
        counts = Counter(entry["admin_name"] for entry in entries)
        result = {
            "summary": summary,
            "regions": [
                {"name": name, "count": counts[name], "code": saved_codes.get(name, "")}
                for name in summary["admin_names"]
            ],
            "excluded": sorted(self.excluded),
            "cuts": self.cut_preview(),
            "analysisError": self.analysis_error,
        }
        if include_drawing:
            result.update(
                layers=self.layers,
                roles=self.roles,
                preview=preview_geometry(self.path, self.components, self.base_entries, self.roles["labels"])
                if self.components else None,
            )
        return result
