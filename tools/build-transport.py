#!/usr/bin/env python3
"""Build the map's Albers transport tiles from Geofabrik OSM PBF snapshots."""

import argparse
from collections import defaultdict
from datetime import datetime, timezone
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import sys
import tempfile

import osmium
import shapely
from shapely.geometry import LineString, MultiLineString, Polygon, box


ROOT = Path(__file__).resolve().parent.parent
ATLAS = ROOT / "data" / "atlas-data.js"
EARTH_RADIUS = 6_371_000
PARALLELS = (25, 47)
ORIGIN = (105, 35)
CONE = sum(math.sin(math.radians(p)) for p in PARALLELS) / 2
ALBERS_CONSTANT = math.cos(math.radians(PARALLELS[0])) ** 2 + 2 * CONE * math.sin(
    math.radians(PARALLELS[0])
)
ORIGIN_RADIUS = math.sqrt(ALBERS_CONSTANT - 2 * CONE * math.sin(math.radians(ORIGIN[1]))) / CONE
TILE_SIZES = (0.16, 0.04)
TOLERANCES = (500, 150, 50)
HEAD = struct.Struct("<4sHHdddII")
COUNT = struct.Struct("<H")
POINT = struct.Struct("<HH")
UINT16_MAX = (1 << 16) - 1
LAYERS = ("rail", "highway")
LIFECYCLE = ("abandoned", "disused", "proposed", "construction", "demolished", "razed")
RAIL_USAGE = {"industrial", "military", "tourism", "test"}
INACTIVE = (None, "", "no", "false", "0")


def project(lon, lat):
    angle = CONE * math.radians(lon - ORIGIN[0])
    radius = math.sqrt(ALBERS_CONSTANT - 2 * CONE * math.sin(math.radians(lat))) / CONE
    return radius * math.sin(angle), radius * math.cos(angle) - ORIGIN_RADIUS


def gcj02(lon, lat):
    """Apply the GCJ offset to WGS84 coordinates from the China extract."""
    x, y = lon - 105, lat - 35
    common = (20 * math.sin(6 * x * math.pi) + 20 * math.sin(2 * x * math.pi)) * 2 / 3
    dlat = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * math.sqrt(abs(x))
    dlat += common + (20 * math.sin(y * math.pi) + 40 * math.sin(y / 3 * math.pi)) * 2 / 3
    dlat += (160 * math.sin(y / 12 * math.pi) + 320 * math.sin(y / 30 * math.pi)) * 2 / 3
    dlon = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * math.sqrt(abs(x))
    dlon += common + (20 * math.sin(x * math.pi) + 40 * math.sin(x / 3 * math.pi)) * 2 / 3
    dlon += (150 * math.sin(x / 12 * math.pi) + 300 * math.sin(x / 30 * math.pi)) * 2 / 3
    eccentricity_squared = 0.006693421622965943
    latitude = math.radians(lat)
    factor = 1 - eccentricity_squared * math.sin(latitude) ** 2
    radius = 6_378_245 / math.sqrt(factor)
    return (
        lon + math.degrees(dlon / (radius * math.cos(latitude))),
        lat + math.degrees(dlat * factor / (radius * (1 - eccentricity_squared))),
    )


def atlas_masks():
    marker = "window.CN_ATLAS = "
    payload = ATLAS.read_text(encoding="utf-8").split(marker, 1)[1].strip().removesuffix(";")
    provinces = defaultdict(list)
    for province in json.loads(payload)["provinces"]:
        geometry = province["geometry"]
        polygons = geometry["coordinates"]
        if geometry["type"] == "Polygon":
            polygons = [polygons]
        for polygon in polygons:
            # Match the main map's Hainan cutoff, which applies to entire islands.
            if max(lat for _, lat in polygon[0]) < 18:
                continue
            shell, *holes = [[project(*point) for point in ring] for ring in polygon]
            provinces[province["id"]].append(shapely.make_valid(Polygon(shell, holes)))

    mainland = [polygon for rings in provinces.values() for polygon in rings]
    masks = {}
    for domain, polygons in (("china", mainland), ("taiwan", provinces["710000"])):
        land = shapely.union_all(polygons).simplify(50 / EARTH_RADIUS, preserve_topology=True)
        # Preserve mapped border approaches and flagged bridges/tunnels over coastal gaps.
        ordinary = land.buffer(2_000 / EARTH_RADIUS)
        crossings = land.buffer(24_000 / EARTH_RADIUS)
        shapely.prepare(ordinary)
        shapely.prepare(crossings)
        masks[domain] = ordinary, crossings
    return masks


def active(tags, key):
    return tags.get(key) not in INACTIVE


def transport_kind(tags):
    if tags.get("area") == "yes":
        return None
    railway = tags.get("railway")
    highway = tags.get("highway")
    key = "railway" if railway == "rail" else "highway"
    value = railway if key == "railway" else highway
    if any(active(tags, state) or tags.get(f"{state}:{key}") == value for state in LIFECYCLE):
        return None
    if railway == "rail" and not active(tags, "service") and tags.get("usage") not in RAIL_USAGE:
        return "rail", 0
    if highway in ("motorway", "motorway_link"):
        return "highway", int(highway == "motorway_link")
    return None


def source_metadata(source):
    names = {
        "generator": "generator",
        "snapshot": "osmosis_replication_timestamp",
        "sequence": "osmosis_replication_sequence_number",
        "replicationUrl": "osmosis_replication_base_url",
    }
    with osmium.io.Reader(source, osmium.osm.NOTHING) as reader:
        header = reader.header()
        return {"file": source.name, **{label: value for label, key in names.items()
                                       if (value := header.get(key))}}


def select_ways(source, selected):
    ways = osmium.FileProcessor(source, osmium.osm.WAY).with_filter(
        osmium.filter.TagFilter(
            ("railway", "rail"), ("highway", "motorway"), ("highway", "motorway_link")
        )
    )
    with osmium.BackReferenceWriter(selected, source) as writer:
        for way in ways:
            if transport_kind(way.tags) is not None:
                writer.add(way)


def project_way(way, crs):
    points = []
    for node in way.nodes:
        location = node.location
        if not location.valid():
            if len(points) > 1:
                yield LineString(points)
            points = []
            continue
        lon, lat = location.lon, location.lat
        if crs == "gcj02":
            lon, lat = gcj02(lon, lat)
        point = project(lon, lat)
        if not points or points[-1] != point:
            points.append(point)
    if len(points) > 1:
        yield LineString(points)


def line_parts(geometry):
    if geometry.is_empty:
        return
    if geometry.geom_type == "LineString":
        yield geometry
    elif geometry.geom_type in ("MultiLineString", "GeometryCollection"):
        for part in geometry.geoms:
            yield from line_parts(part)


def collect_lines(selected, crs, masks, lines, seen):
    ways = (
        osmium.FileProcessor(selected, osmium.osm.NODE | osmium.osm.WAY)
        .with_locations("sparse_mem_array")
        .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
    )
    ordinary, crossings = masks
    seen_before = len(seen)
    for way in ways:
        if way.id in seen:
            continue
        kind = transport_kind(way.tags)
        if kind is None:
            continue
        mask = crossings if active(way.tags, "bridge") or active(way.tags, "tunnel") else ordinary
        for line in project_way(way, crs):
            clipped = line if shapely.covers(mask, line) else mask.intersection(line)
            for part in line_parts(clipped):
                lines[kind].append(part)
                seen.add(way.id)
    return len(seen) - seen_before


def quantized_lines(lines, x0, y0, scale):
    for line in lines:
        points = []
        for x, y in line.coords:
            point = (
                min(UINT16_MAX, max(0, round((x - x0) / scale))),
                min(UINT16_MAX, max(0, round((y - y0) / scale))),
            )
            if not points or points[-1] != point:
                points.append(point)
        # Keep the common endpoint on both sides when splitting unusually long lines.
        for start in range(0, len(points) - 1, UINT16_MAX - 1):
            chunk = points[start:start + UINT16_MAX]
            yield COUNT.pack(len(chunk)) + b"".join(POINT.pack(*point) for point in chunk)


def encode_tile(main, links, x0, y0, scale):
    main = list(dict.fromkeys(quantized_lines(main, x0, y0, scale)))
    links = list(dict.fromkeys(quantized_lines(links, x0, y0, scale)))
    header = HEAD.pack(b"CNTR", 1, 0, x0, y0, scale, len(main), len(links))
    return gzip.compress(b"".join((header, *main, *links)), mtime=0), len(main) + len(links)


def grid_index(point, size):
    index = math.floor(point / size)
    # Measurements exactly on a boundary can round down during division.
    if point >= (index + 1) * size:
        return index + 1
    if point < index * size:
        return index - 1
    return index


def tile_lines(lines, size):
    for line in lines:
        min_x, min_y, max_x, max_y = line.bounds
        for x in range(grid_index(min_x, size), grid_index(max_x, size) + 1):
            left, right = x * size, (x + 1) * size
            for y in range(grid_index(min_y, size), grid_index(max_y, size) + 1):
                top, bottom = y * size, (y + 1) * size
                if min_x >= left and min_y >= top and max_x <= right and max_y <= bottom:
                    parts = (line,)
                else:
                    # Rectangle intersection retains lines that run exactly along its edges.
                    parts = line_parts(line.intersection(box(left, top, right, bottom)))
                for part in parts:
                    x0, y0, x1, y1 = part.bounds
                    if x0 == x1 == right or y0 == y1 == bottom:
                        continue
                    yield (x, y), part


def simplify(geometry, meters):
    return list(line_parts(geometry.simplify(meters / EARTH_RADIUS, preserve_topology=False)))


def overview_bounds(lines):
    if not lines:
        return 0, 0, 1 / UINT16_MAX
    x, y, right, bottom = shapely.total_bounds(lines)
    return float(x), float(y), float(max(right - x, bottom - y)) / UINT16_MAX


def write_layers(directory, lines):
    files = {}
    layers = {}

    def write(relative, data):
        path = directory / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        files[relative] = hashlib.sha256(data).digest()

    for layer in LAYERS:
        main = shapely.line_merge(MultiLineString(lines.pop((layer, 0), ())))
        links = shapely.line_merge(MultiLineString(lines.pop((layer, 1), ())))
        overview = simplify(main, TOLERANCES[0])
        relative = f"{layer}/overview.bin.gz"
        packed, _ = encode_tile(overview, (), *overview_bounds(overview))
        write(relative, packed)
        info = {"overview": {"file": relative, "bytes": len(packed)}}
        layers[layer] = info
        for level, size in enumerate(TILE_SIZES, 1):
            tiles = defaultdict(lambda: ([], []))
            for index, part in tile_lines(simplify(main, TOLERANCES[level]), size):
                tiles[index][0].append(part)
            if level == 2:
                for index, part in tile_lines(simplify(links, TOLERANCES[level]), size):
                    tiles[index][1].append(part)
            ids = []
            for x, y in sorted(tiles):
                packed, count = encode_tile(*tiles[(x, y)], x * size, y * size, size / UINT16_MAX)
                if count:
                    tile_id = f"{x}_{y}"
                    write(f"{layer}/z{level}/{tile_id}.bin.gz", packed)
                    ids.append(tile_id)
            info[f"z{level}"] = {
                "tileSize": size,
                "origin": [0, 0],
                "pattern": f"{layer}/z{level}/{{x}}_{{y}}.bin.gz",
                "tiles": ids,
            }

    digest = hashlib.sha256()
    for path, checksum in sorted(files.items()):
        digest.update(path.encode("utf-8") + b"\0" + checksum)
    dataset = f"v1-{digest.hexdigest()[:24]}"
    for layer in layers.values():
        layer["overview"]["file"] = f"{dataset}/{layer['overview']['file']}"
        for level in ("z1", "z2"):
            layer[level]["pattern"] = f"{dataset}/{layer[level]['pattern']}"
    return dataset, layers, files


def publish(output, stage, assets, manifest, dataset, files):
    target = output / dataset
    try:
        assets.rename(target)
    except OSError:
        # A concurrent build may already have published this same dataset.
        if not target.is_dir():
            raise
        for path, checksum in files.items():
            if hashlib.sha256((target / path).read_bytes()).digest() != checksum:
                raise ValueError(f"Published dataset {dataset} differs at {path}")

    manifest_path = stage / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(manifest_path, output / "manifest.json")


def build(inputs, output):
    masks = atlas_masks()
    lines = defaultdict(list)
    seen = set()
    metadata = {}
    crs_by_domain = {}
    for domain, source, crs in inputs:
        crs_by_domain[domain] = crs
        metadata[domain] = source_metadata(source)
        with tempfile.TemporaryDirectory(prefix=f"cn-transport-{domain}-") as temporary:
            selected = Path(temporary) / "transport.osm.pbf"
            print(f"Selecting transport ways from {source.name}", flush=True)
            select_ways(source, selected)
            count = collect_lines(selected, crs, masks[domain], lines, seen)
        metadata[domain]["retainedWays"] = count
        print(f"Retained {count:,} ways from {source.name}", flush=True)

    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".transport-", dir=output) as temporary:
        stage = Path(temporary)
        assets = stage / "assets"
        dataset, layers, files = write_layers(assets, lines)
        manifest = {
            "version": 1,
            "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
            "attribution": "© OpenStreetMap contributors",
            "attributionUrl": "https://www.openstreetmap.org/copyright",
            "license": "ODbL-1.0",
            "licenseUrl": "https://opendatacommons.org/licenses/odbl/1-0/",
            "projection": {
                "type": "albers-cn-unit",
                "parallels": PARALLELS,
                "origin": ORIGIN,
                "yAxis": "south-positive",
            },
            "thresholds": {"coarse": 2.5, "fine": 8},
            "crsByDomain": crs_by_domain,
            "sources": metadata,
            "layers": layers,
        }
        publish(output, stage, assets, manifest, dataset, files)
    print(f"Published {len(files)} files in {output / dataset}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--china", type=Path, help="China OSM PBF, including Hong Kong and Macao")
    parser.add_argument("--taiwan", type=Path, help="Taiwan OSM PBF")
    parser.add_argument("--china-crs", choices=("gcj02", "wgs84"), default="gcj02")
    parser.add_argument("--taiwan-crs", choices=("gcj02", "wgs84"), default="wgs84")
    parser.add_argument("--output", type=Path, default=ROOT / "data" / "transport")
    args = parser.parse_args()
    # Taiwan wins overlapping way IDs when it supplies a usable segment.
    inputs = [
        (domain, source, crs)
        for domain, source, crs in (
            ("taiwan", args.taiwan, args.taiwan_crs),
            ("china", args.china, args.china_crs),
        )
        if source is not None
    ]
    if not inputs:
        parser.error("provide --china, --taiwan, or both")
    try:
        build(inputs, args.output)
    except (OSError, RuntimeError, ValueError, shapely.GEOSException) as error:
        print(f"Transport build failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
