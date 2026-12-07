#!/usr/bin/env python3
"""Pack the local regional GeoJSON and derive provincial boundaries from it.

Provincial boundaries are dissolved directly from each province's constituent
regions so thick provincial borders align exactly with thin regional borders.

Examples:
    curl -fsSL https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json \\
        | python3 tools/build-atlas.py - --regions ./regions.geojson

    python3 tools/build-atlas.py --from-atlas data/atlas-data.js
"""

import argparse
from collections import Counter, defaultdict
import json
import math
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parent.parent
SEA_ID = "100000_JD"
TAIWAN_ID = "710000"
GROUPS = {
    "华北": ("110000", "120000", "130000", "140000", "150000"),
    "东北": ("210000", "220000", "230000"),
    "华东": ("310000", "320000", "330000", "340000", "350000", "360000", "370000", "710000"),
    "华中": ("410000", "420000", "430000"),
    "华南": ("440000", "450000", "460000", "810000", "820000"),
    "西南": ("500000", "510000", "520000", "530000", "540000"),
    "西北": ("610000", "620000", "630000", "640000", "650000"),
}
PROVINCE_GROUPS = {code: group for group, codes in GROUPS.items() for code in codes}
SHORT_NAMES = {
    "150000": "内蒙古",
    "450000": "广西",
    "540000": "西藏",
    "640000": "宁夏",
    "650000": "新疆",
    "810000": "香港",
    "820000": "澳门",
}


def load_features(path):
    if path == "-":
        source = json.load(sys.stdin)
    else:
        with Path(path).open(encoding="utf-8") as stream:
            source = json.load(stream)

    if source.get("type") != "FeatureCollection" or not isinstance(source.get("features"), list):
        raise ValueError(f"{path} 不是有效的 GeoJSON FeatureCollection")
    return source["features"]


def short_name(code, name):
    if code in SHORT_NAMES:
        return SHORT_NAMES[code]
    return name[:-1] if name.endswith(("省", "市")) else name


def province_id(properties, code):
    if code == TAIWAN_ID:
        return TAIWAN_ID
    for ancestor in properties.get("acroutes", []):
        candidate = str(ancestor)
        if candidate in PROVINCE_GROUPS:
            return candidate
    return str(properties.get("parent", {}).get("adcode", ""))


def named_feature(feature):
    properties = feature["properties"]
    code = str(properties["adcode"])
    name = properties["name"]
    center = properties.get("centroid") or properties.get("center")
    geometry = feature["geometry"]
    if not name or not isinstance(center, list) or len(center) != 2:
        raise ValueError(f"行政区 {code} 缺少名称或中心坐标")
    if geometry["type"] not in ("Polygon", "MultiPolygon") or not geometry["coordinates"]:
        raise ValueError(f"行政区 {code} 缺少 Polygon 或 MultiPolygon 坐标")
    return code, name, center, geometry


def iter_rings(geometry):
    polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
    for polygon in polygons:
        for index, ring in enumerate(polygon):
            yield index == 0, ring


def signed_area(ring):
    total = 0.0
    for index in range(len(ring) - 1):
        x0, y0 = ring[index]
        x1, y1 = ring[index + 1]
        total += x0 * y1 - x1 * y0
    return total / 2.0


def ring_bbox(ring):
    xs = [point[0] for point in ring]
    ys = [point[1] for point in ring]
    return (min(xs), min(ys), max(xs), max(ys))


def point_in_ring(point, ring, bbox=None):
    x, y = point
    if bbox is not None and (x < bbox[0] or x > bbox[2] or y < bbox[1] or y > bbox[3]):
        return False
    inside = False
    for index in range(len(ring) - 1):
        x0, y0 = ring[index]
        x1, y1 = ring[index + 1]
        if (y0 > y) != (y1 > y) and x < x0 + (x1 - x0) * (y - y0) / (y1 - y0):
            inside = not inside
    return inside


def interior_point(ring):
    ys = sorted({point[1] for point in ring})
    if len(ys) < 2:
        raise ValueError("退化多边形环缺少有效高度")
    gap_index = max(range(len(ys) - 1), key=lambda i: ys[i + 1] - ys[i])
    y = (ys[gap_index] + ys[gap_index + 1]) / 2.0
    xs = []
    for index in range(len(ring) - 1):
        x0, y0 = ring[index]
        x1, y1 = ring[index + 1]
        if (y0 > y) != (y1 > y):
            xs.append(x0 + (x1 - x0) * (y - y0) / (y1 - y0))
    xs.sort()
    if len(xs) < 2 or len(xs) % 2 != 0:
        raise ValueError("无法定位多边形环的内部点")
    span_index = max(range(0, len(xs), 2), key=lambda i: xs[i + 1] - xs[i])
    point = ((xs[span_index] + xs[span_index + 1]) / 2.0, y)
    if not point_in_ring(point, ring):
        raise ValueError("扫描线内部点校验失败")
    return point


def canonical_cycle(ring):
    vertices = ring[:-1]
    start = min(range(len(vertices)), key=lambda index: vertices[index])
    return tuple(vertices[start:] + vertices[:start])


def dissolve_province_geometry(province_regions, province_code):
    """Merge a province's region geometries into exact provincial boundary rings."""
    net_edges = Counter()
    for region in province_regions:
        for is_outer, ring in iter_rings(region["geometry"]):
            points = []
            for coord in ring:
                point = (coord[0], coord[1])
                if not points or points[-1] != point:
                    points.append(point)
            if len(points) >= 2 and points[0] != points[-1]:
                points.append(points[0])
            if len(points) < 4:
                continue

            area = signed_area(points)
            if area == 0:
                continue
            if (is_outer and area < 0) or (not is_outer and area > 0):
                points.reverse()

            for index in range(len(points) - 1):
                u, v = points[index], points[index + 1]
                if u == v:
                    continue
                if net_edges[(v, u)] > 0:
                    net_edges[(v, u)] -= 1
                    if net_edges[(v, u)] == 0:
                        del net_edges[(v, u)]
                else:
                    net_edges[(u, v)] += 1

    in_degree = Counter()
    out_degree = Counter()
    outgoing = defaultdict(list)
    for (u, v), count in sorted(net_edges.items()):
        out_degree[u] += count
        in_degree[v] += count
        for _ in range(count):
            outgoing[u].append(v)

    for vertex in set(in_degree) | set(out_degree):
        if in_degree[vertex] != out_degree[vertex]:
            raise ValueError(
                f"省级行政区 {province_code} 合并边界失败：顶点 {vertex} 出入度不平衡"
            )

    def pick_next(prev, curr):
        candidates = outgoing[curr]
        if len(candidates) == 1:
            return candidates.pop()
        in_angle = math.atan2(prev[1] - curr[1], prev[0] - curr[0])
        best_index = 0
        best_turn = math.inf
        for index, nxt in enumerate(candidates):
            out_angle = math.atan2(nxt[1] - curr[1], nxt[0] - curr[0])
            turn = (in_angle - out_angle) % (2.0 * math.pi)
            if turn == 0.0:
                turn = 2.0 * math.pi
            if turn < best_turn:
                best_turn = turn
                best_index = index
        return candidates.pop(best_index)

    raw_cycles = []
    while True:
        start = next((vertex for vertex, targets in outgoing.items() if targets), None)
        if start is None:
            break
        first = outgoing[start].pop()
        path = [start, first]
        positions = {start: 0, first: 1}
        while path[-1] != start:
            curr = path[-1]
            prev = path[-2]
            nxt = pick_next(prev, curr)
            if nxt == start:
                path.append(start)
                break
            if nxt in positions:
                index = positions[nxt]
                raw_cycles.append(path[index:] + [nxt])
                for removed in path[index + 1:]:
                    del positions[removed]
                path = path[:index + 1]
            else:
                positions[nxt] = len(path)
                path.append(nxt)
        raw_cycles.append(path)

    grouped = {}
    for cycle in raw_cycles:
        area = signed_area(cycle)
        if area == 0:
            continue
        key = canonical_cycle(cycle)
        if key in grouped:
            grouped[key]["mult"] += 1
        else:
            grouped[key] = {
                "ring": cycle,
                "area": area,
                "sign": 1 if area > 0 else -1,
                "bbox": ring_bbox(cycle),
                "point": interior_point(cycle),
                "mult": 1,
            }

    cycles = list(grouped.values())
    outers = []
    holes = []
    for index, item in enumerate(cycles):
        other_winding = 0
        for other_index, other in enumerate(cycles):
            if index == other_index:
                continue
            if point_in_ring(item["point"], other["ring"], other["bbox"]):
                other_winding += other["mult"] * other["sign"]
        winding_out = other_winding
        winding_in = other_winding + item["mult"] * item["sign"]
        if (winding_out == 0) != (winding_in == 0):
            if item["sign"] > 0:
                outers.append(item)
            else:
                holes.append(item)

    if not outers:
        raise ValueError(f"省级行政区 {province_code} 未能合并出有效外边界")

    outers.sort(key=lambda item: -item["area"])
    polygons = [[outer["ring"]] for outer in outers]
    for hole in holes:
        containers = [
            index for index, outer in enumerate(outers)
            if point_in_ring(hole["point"], outer["ring"], outer["bbox"])
        ]
        if not containers:
            raise ValueError(f"省级行政区 {province_code} 存在无所属外环的内洞")
        best_index = min(containers, key=lambda index: outers[index]["area"])
        polygons[best_index].append(hole["ring"])

    coordinates = [[[[point[0], point[1]] for point in ring] for ring in polygon] for polygon in polygons]
    if len(coordinates) == 1:
        return {"type": "Polygon", "coordinates": coordinates[0]}
    return {"type": "MultiPolygon", "coordinates": coordinates}


def build_provinces(features):
    provinces = {}
    for feature in features:
        properties = feature["properties"]
        if properties["adcode"] == SEA_ID:
            continue

        code, name, center, _ = named_feature(feature)
        if code not in PROVINCE_GROUPS or code in provinces:
            raise ValueError(f"未知或重复的省级行政区 {code}")
        provinces[code] = {
            "id": code,
            "name": name,
            "short": short_name(code, name),
            "group": PROVINCE_GROUPS[code],
            "center": center,
        }

    missing = sorted(PROVINCE_GROUPS.keys() - provinces.keys())
    if missing:
        raise ValueError(f"缺少省级行政区：{', '.join(missing)}")
    return provinces


def validate_regions(regions, provinces, sea):
    if not sea or not sea.get("coordinates"):
        raise ValueError(f"缺少南海要素 {SEA_ID}")
    if len(regions) != 476:
        raise ValueError(f"预期 476 个地区，实际读取 {len(regions)} 个")
    represented = {region["province"] for region in regions.values()}
    missing = sorted(provinces.keys() - represented)
    if missing:
        raise ValueError(f"下列省级行政区缺少可评分地区：{', '.join(missing)}")
    taiwan = [region["id"] for region in regions.values() if region["province"] == TAIWAN_ID]
    if taiwan != [TAIWAN_ID]:
        raise ValueError("台湾省应对应唯一可评分地区 710000")


def build_regions(features, provinces):
    regions = {}
    sea = None
    for feature in features:
        properties = feature["properties"]
        if properties["adcode"] == SEA_ID:
            if sea is not None:
                raise ValueError(f"重复的南海要素 {SEA_ID}")
            sea = feature["geometry"]
            continue

        code, name, center, geometry = named_feature(feature)
        parent = province_id(properties, code)
        if code in regions:
            raise ValueError(f"重复的行政区 {code}")
        if parent not in provinces:
            raise ValueError(f"行政区 {code} 的所属省级行政区无效：{parent}")
        regions[code] = {
            "id": code,
            "name": name,
            "province": parent,
            "center": center,
            "geometry": geometry,
        }

    validate_regions(regions, provinces, sea)
    return regions, sea


def load_atlas_script(path):
    text = Path(path).read_text(encoding="utf-8")
    marker = "window.CN_ATLAS = "
    start = text.find(marker)
    if start < 0:
        raise ValueError(f"{path} 中未找到 {marker.strip()}")
    payload = text[start + len(marker):].strip()
    if payload.endswith(";"):
        payload = payload[:-1].strip()
    source = json.loads(payload)

    provinces = {}
    for record in source["provinces"]:
        code = str(record["id"])
        if code not in PROVINCE_GROUPS or code in provinces:
            raise ValueError(f"未知或重复的省级行政区 {code}")
        provinces[code] = {
            "id": code,
            "name": record["name"],
            "short": record.get("short") or short_name(code, record["name"]),
            "group": PROVINCE_GROUPS[code],
            "center": record["center"],
        }
    missing = sorted(PROVINCE_GROUPS.keys() - provinces.keys())
    if missing:
        raise ValueError(f"缺少省级行政区：{', '.join(missing)}")

    regions = {}
    for record in source["regions"]:
        code = str(record["id"])
        parent = str(record["province"])
        if code in regions:
            raise ValueError(f"重复的行政区 {code}")
        if parent not in provinces:
            raise ValueError(f"行政区 {code} 的所属省级行政区无效：{parent}")
        regions[code] = {
            "id": code,
            "name": record["name"],
            "province": parent,
            "center": record["center"],
            "geometry": record["geometry"],
        }

    sea = source.get("sea")
    validate_regions(regions, provinces, sea)
    return provinces, regions, sea


def attach_province_geometries(provinces, regions):
    by_province = defaultdict(list)
    for region in regions.values():
        by_province[region["province"]].append(region)
    for code, province in provinces.items():
        province["geometry"] = dissolve_province_geometry(by_province[code], code)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "provinces", nargs="?",
        help="DataV 省级 GeoJSON 文件路径（仅读取名称与中心坐标），或用 - 从标准输入读取",
    )
    parser.add_argument(
        "--regions", type=Path, default=ROOT / "中华人民共和国.geojson",
        help="本地地区 GeoJSON 文件路径（同时用于合并生成省级边界）",
    )
    parser.add_argument(
        "--from-atlas", type=Path,
        help="从现有 atlas-data.js 读取地区数据并重新合并省级边界",
    )
    parser.add_argument(
        "--output", type=Path, default=ROOT / "data" / "atlas-data.js",
        help="输出传统 JavaScript 数据文件的路径",
    )
    args = parser.parse_args()

    try:
        if args.from_atlas and args.provinces:
            raise ValueError("--from-atlas 与 provinces 参数不能同时使用")
        if not args.from_atlas and not args.provinces:
            raise ValueError("请提供 provinces 参数或使用 --from-atlas 指定现有 atlas-data.js")

        if args.from_atlas:
            provinces, regions, sea = load_atlas_script(args.from_atlas)
        else:
            inputs = {args.regions.resolve()}
            if args.provinces != "-":
                inputs.add(Path(args.provinces).resolve())
            if args.output.resolve() in inputs:
                raise ValueError("输出路径与输入 GeoJSON 重合")

            provinces = build_provinces(load_features(args.provinces))
            regions, sea = build_regions(load_features(args.regions), provinces)

        attach_province_geometries(provinces, regions)
        atlas = {
            "provinces": [provinces[code] for code in sorted(provinces)],
            "regions": [regions[code] for code in sorted(regions)],
            "sea": sea,
        }
        script = (
            "// Generated by tools/build-atlas.py.\n"
            "window.CN_ATLAS = "
            + json.dumps(atlas, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            + ";\n"
        )
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_bytes(script.encode("utf-8"))
    except (OSError, KeyError, TypeError, ValueError) as error:
        parser.exit(1, f"地图数据打包失败：{error}\n")


if __name__ == "__main__":
    main()
