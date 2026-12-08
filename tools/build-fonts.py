#!/usr/bin/env python3
"""Build the site's WOFF2 subsets from pinned upstream Noto SC fonts.

Use Python 3.10+ with fonttools==4.69.1 and brotli==1.2.1.
Run python3 tools/build-fonts.py from any directory. For an offline rebuild,
pass --source-dir with serif.ttf, sans.ttf, OFL-serif.txt and OFL-sans.txt.
"""

import argparse
import hashlib
from io import BytesIO
import json
from pathlib import Path
from urllib.parse import quote
from urllib.request import urlopen

from fontTools import subset
from fontTools.ttLib import TTFont


ROOT = Path(__file__).resolve().parent.parent
REVISION = "1179807583d55291a13604e30b6affd988d08bb4"
UPSTREAM = f"https://raw.githubusercontent.com/google/fonts/{REVISION}/ofl"
SOURCES = {
    "serif": (
        "NotoSerifSC[wght].ttf",
        "050080d9255a86808f2945bffac582b31ef32bc36411ce29563b4961670c66f9",
        "5e0da210fb04058a8c0087985d2d456b931c2579811a49655721d3cf0c36b6d6",
    ),
    "sans": (
        "NotoSansSC[wght].ttf",
        "a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da",
        "1c05c68c34f9708415aada51f17e1b0092d2cea709bf4a94cd38114f9e73d7d9",
    ),
}
SITE_FILES = ("index.html", "styles.css", "app.js", "map.js", "io.js", "transport.js")
ASCII = set(range(0x20, 0x7F))


def source_bytes(source_dir, local_name, upstream_dir, upstream_name, expected_hash):
    if source_dir:
        data = (source_dir / local_name).read_bytes()
    else:
        with urlopen(f"{upstream_dir}/{quote(upstream_name)}", timeout=60) as response:
            data = response.read()
    if hashlib.sha256(data).hexdigest() != expected_hash:
        raise ValueError(f"{local_name} does not match the pinned upstream file")
    return data


def atlas_points():
    text = (ROOT / "data/atlas-data.js").read_text(encoding="utf-8").strip()
    _, assignment, payload = text.partition("window.CN_ATLAS =")
    if not assignment:
        raise ValueError("Atlas data is missing the CN_ATLAS assignment")
    atlas = json.loads(payload.removesuffix(";"))
    names = [province[key] for province in atlas["provinces"] for key in ("name", "short")]
    names.extend(region["name"] for region in atlas["regions"])
    names.append("南海诸岛")
    return {ord(character) for name in names for character in name}


def decoded_points(encoding, leads, trails):
    points = set()
    for lead in leads:
        for trail in trails:
            try:
                points.add(ord(bytes((lead, trail)).decode(encoding)))
            except UnicodeDecodeError:
                pass
    return points


def common_han_points():
    # GB2312 level 1 (B0A1–D7FE) and Big5 level 1 (A440–C67E).
    gb2312 = decoded_points("gb2312", range(0xB0, 0xD8), range(0xA1, 0xFF))
    big5_trails = (*range(0x40, 0x7F), *range(0xA1, 0xFF))
    big5 = decoded_points("big5", range(0xA4, 0xC6), big5_trails)
    return gb2312 | big5 | decoded_points("big5", (0xC6,), range(0x40, 0x7F))


def serif_points():
    # Scan non-ASCII text in the UI sources. ASCII covers its markup and literals.
    return common_han_points() | {
        ord(character)
        for name in SITE_FILES
        for character in (ROOT / name).read_text(encoding="utf-8")
        if character.isprintable() and not character.isascii()
    }


def require_coverage(style, cmap, points):
    missing = sorted(points - cmap.keys())
    if missing:
        labels = ", ".join(f"{chr(point)} (U+{point:04X})" for point in missing)
        raise ValueError(f"{style} is missing {labels}")


def build_subset(style, data, points):
    with TTFont(BytesIO(data), recalcTimestamp=False) as font:
        cmap = font.getBestCmap()
        require_coverage(style, cmap, points)
        if style == "serif":
            # Include the upstream glyphs for accented Latin and common punctuation.
            extra_ranges = ((0xA0, 0x250), (0x2000, 0x2070), (0x20A0, 0x20C0),
                            (0x3000, 0x3040), (0xFF01, 0xFF61))
            points |= {point for start, end in extra_ranges for point in range(start, end)
                       if point in cmap}

        options = subset.Options()
        options.layout_features = ["*"]
        options.name_IDs = ["*"]
        options.name_languages = ["*"]
        options.name_legacy = True
        subsetter = subset.Subsetter(options=options)
        subsetter.populate(unicodes=points)
        subsetter.subset(font)
        font.flavor = "woff2"
        output = BytesIO()
        font.save(output)

    with TTFont(output) as font:
        cmap = font.getBestCmap()
        require_coverage(style, cmap, points)
        weight = next(axis for axis in font["fvar"].axes if axis.axisTag == "wght")
        print(f"{style}: {len(cmap)} characters, {len(font.getGlyphOrder())} glyphs, "
              f"weight {weight.minValue:g}–{weight.maxValue:g}, {output.getbuffer().nbytes:,} bytes")
        return output.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, help="Directory containing pinned upstream files")
    args = parser.parse_args()

    atlas = atlas_points()
    required_points = {"serif": ASCII | atlas | serif_points(), "sans": ASCII | atlas}
    assets = {}
    for style, (filename, font_hash, license_hash) in SOURCES.items():
        upstream_dir = f"{UPSTREAM}/noto{style}sc"
        license_name = f"OFL-{style}.txt"
        data = source_bytes(args.source_dir, f"{style}.ttf", upstream_dir, filename, font_hash)
        license_text = source_bytes(args.source_dir, license_name, upstream_dir, "OFL.txt", license_hash)
        if style == "serif":
            # The serif binary carries an Adobe notice in addition to the Google OFL notice.
            with TTFont(BytesIO(data), lazy=True) as font:
                copyright_line = font["name"].getDebugName(0).encode("utf-8")
            license_text = copyright_line + b"\n" + license_text
        assets[license_name] = license_text
        assets[f"footprint-{style}.woff2"] = build_subset(style, data, required_points[style])

    directory = ROOT / "fonts"
    directory.mkdir(exist_ok=True)
    for name, data in assets.items():
        (directory / name).write_bytes(data)


if __name__ == "__main__":
    main()
