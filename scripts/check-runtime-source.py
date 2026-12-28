"""Bind the compiled loader and engines to their source offer on cache restores and builds."""

import json
import sys
from pathlib import Path
from zipfile import ZipFile

from write_source_info import ROOT, build_sources, digest


def verify(bundle):
    info = json.loads((bundle / "source-info.json").read_text())
    offer = info["corresponding_source"]
    pins = dict(line.split("=", 1) for line in (ROOT / "scripts/scummvm-version.sh").read_text().splitlines()
                if line.startswith("SCUMMVM_COMMIT="))
    if info["scummvm"]["commit"] != pins["SCUMMVM_COMMIT"]:
        raise ValueError("Unexpected ScummVM commit")
    source = bundle / "doc/scummvm-source.zip"
    if digest(source) != offer["archive_sha256"]:
        raise ValueError("Invalid source archive")
    with ZipFile(source) as archive:
        hashes = json.loads(archive.read("runtime-sha256.json"))
        if hashes != offer["runtime_sha256"] or hashes["scummvm.js"] != digest(bundle / "scummvm.js"):
            raise ValueError("Compiled runtime differs from the source offer")
        for path in build_sources():
            name = path.relative_to(ROOT).as_posix()
            if archive.read(name) != path.read_bytes():
                raise ValueError(f"Stale ScummVM source input: {name}")


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
