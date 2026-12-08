#!/usr/bin/env python3
"""Pack or restore the transport tiles carried forward with each Pages deployment."""

import argparse
import hashlib
import json
import re
from pathlib import Path
from zipfile import ZIP_STORED, BadZipFile, ZipFile

MANIFEST = "manifest.json"


def dataset_files(manifest_data):
    manifest = json.loads(manifest_data)
    layers = manifest["layers"]
    root = re.fullmatch(r"(v1-[0-9a-f]{24})/rail/overview\.bin\.gz", layers["rail"]["overview"]["file"])
    if manifest["version"] != 1 or root is None:
        raise ValueError("Unsupported transport dataset")
    dataset = root[1]
    paths = []
    for layer_name in ("rail", "highway"):
        layer = layers[layer_name]
        prefix = f"{dataset}/{layer_name}"
        overview = f"{prefix}/overview.bin.gz"
        if layer["overview"]["file"] != overview:
            raise ValueError(f"Unexpected overview path for {layer_name}")
        paths.append(overview)
        for level in ("z1", "z2"):
            grid = layer[level]
            if grid["pattern"] != f"{prefix}/{level}/{{x}}_{{y}}.bin.gz" or not isinstance(grid["tiles"], list):
                raise ValueError(f"Unexpected tile grid for {layer_name}/{level}")
            for tile in grid["tiles"]:
                if re.fullmatch(r"-?[0-9]+_-?[0-9]+", tile) is None:
                    raise ValueError(f"Invalid tile ID in {layer_name}/{level}")
                paths.append(f"{prefix}/{level}/{tile}.bin.gz")
    if len(set(paths)) != len(paths):
        raise ValueError("Duplicate tile ID in transport manifest")
    return dataset, paths


def verify_dataset(dataset, files):
    # The builder names each dataset from the paths and hashes of its compressed tiles.
    digest = hashlib.sha256()
    for name, data in sorted(files.items()):
        relative_path = name.removeprefix(f"{dataset}/").encode("utf-8")
        digest.update(relative_path + b"\0" + hashlib.sha256(data).digest())
    if dataset != f"v1-{digest.hexdigest()[:24]}":
        raise ValueError("Tile contents do not match the transport dataset ID")


def pack(directory, archive):
    manifest_data = (directory / MANIFEST).read_bytes()
    dataset, paths = dataset_files(manifest_data)
    files = {name: (directory / name).read_bytes() for name in paths}
    verify_dataset(dataset, files)
    with ZipFile(archive, "w") as snapshot:
        snapshot.writestr(MANIFEST, manifest_data)
        for name, data in files.items():
            snapshot.writestr(name, data)


def restore(directory, archive):
    with ZipFile(archive) as snapshot:
        members = snapshot.infolist()
        if any(member.compress_type != ZIP_STORED for member in members):
            raise ValueError("Snapshot must store the already compressed tiles as-is")
        manifest_data = snapshot.read(MANIFEST)
        dataset, paths = dataset_files(manifest_data)
        if len(members) != len(paths) + 1 or set(snapshot.namelist()) != {MANIFEST, *paths}:
            raise ValueError("Snapshot files do not match the transport manifest")
        files = {name: snapshot.read(name) for name in paths}
    verify_dataset(dataset, files)
    for name, data in files.items():
        target = directory / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    (directory / MANIFEST).write_bytes(manifest_data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("pack", "restore"))
    parser.add_argument("directory", type=Path)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    try:
        operation = pack if args.operation == "pack" else restore
        operation(args.directory, args.archive)
    except (OSError, BadZipFile, KeyError, TypeError, ValueError, RuntimeError) as error:
        parser.exit(1, f"Transport snapshot {args.operation} failed: {error}\n")


if __name__ == "__main__":
    main()
