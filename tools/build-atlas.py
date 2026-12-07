#!/usr/bin/env python3
"""Pack the local regional GeoJSON and a DataV province FeatureCollection.

Example:
    curl -fsSL https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json \
        | python3 tools/build-atlas.py -
"""

import argparse
import json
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


def build_provinces(features):
    provinces = {}
    for feature in features:
        properties = feature["properties"]
        if properties["adcode"] == SEA_ID:
            continue

        code, name, center, geometry = named_feature(feature)
        if code not in PROVINCE_GROUPS or code in provinces:
            raise ValueError(f"未知或重复的省级行政区 {code}")
        provinces[code] = {
            "id": code,
            "name": name,
            "short": short_name(code, name),
            "group": PROVINCE_GROUPS[code],
            "center": center,
            "geometry": geometry,
        }

    missing = sorted(PROVINCE_GROUPS.keys() - provinces.keys())
    if missing:
        raise ValueError(f"缺少省级行政区：{', '.join(missing)}")
    return provinces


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
    return regions, sea


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("provinces", help="DataV 省级 GeoJSON 文件路径，或用 - 从标准输入读取")
    parser.add_argument(
        "--regions", type=Path, default=ROOT / "中华人民共和国.geojson",
        help="本地地区 GeoJSON 文件路径",
    )
    parser.add_argument(
        "--output", type=Path, default=ROOT / "data" / "atlas-data.js",
        help="输出传统 JavaScript 数据文件的路径",
    )
    args = parser.parse_args()

    try:
        inputs = {args.regions.resolve()}
        if args.provinces != "-":
            inputs.add(Path(args.provinces).resolve())
        if args.output.resolve() in inputs:
            raise ValueError("输出路径与输入 GeoJSON 重合")

        provinces = build_provinces(load_features(args.provinces))
        regions, sea = build_regions(load_features(args.regions), provinces)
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
