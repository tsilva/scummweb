"""Restore GNU Make outputs from a compatible ScummVM build."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import time

from write_source_info import ROOT, digest, verify_checkout


CONFIG = (
    "config.h", "config.mk", "configure.stamp", "engines/engines.mk",
    "engines/detection_table.h", "engines/plugins_table.h",
)
CORE = ("scummvm.html", "scummvm.js", "scummvm.wasm")
FLAGS = ("CC", "CXX", "CFLAGS", "CPPFLAGS", "CXXFLAGS", "LDFLAGS", "EMCC_CFLAGS", "SOURCE_DATE_EPOCH")
SECOND = 1_000_000_000


def inputs(checkout, emsdk, commit, namespace):
    index = verify_checkout(checkout, commit, sorted(ROOT.glob("patches/scummvm/*.patch")), list_inputs=True)
    sources = {}
    for entry in os.fsdecode(index).split("\0"):
        if entry:
            metadata, name = entry.split("\t", 1)
            sources[name] = metadata
    codec = checkout / "dists/emscripten/libs/build"
    upstream = emsdk / "upstream"
    tools = [upstream / "bin" / name for name in ("clang", "wasm-ld", "wasm-opt")]
    libraries = [*codec.glob("lib/*.a"), *codec.glob("flac-*-pic/lib/*.a"),
                 *(upstream / "emscripten/cache/sysroot/lib").rglob("*.a")]
    headers = [*codec.glob("include/**/*.h"), *codec.glob("flac-*-pic/include/**/*.h")]
    flags = json.dumps([os.environ.get(name) for name in FLAGS])
    return {
        "namespace": namespace,
        "checkout": str(checkout),
        "commit": commit,
        "flags": sha256(flags.encode()).hexdigest(),
        "toolchain": {str(path): digest(path) for path in [*tools, *libraries]},
        "codecHeaders": {path.relative_to(checkout).as_posix(): digest(path) for path in headers},
        "sources": sources,
        "config": {name: digest(checkout / name) for name in CONFIG},
    }


def candidates(checkout, sources):
    names = set(CORE)
    for directory in {Path(name).parent for name in sources}:
        names.update(path.relative_to(checkout).as_posix()
                     for pattern in ("*.o", "*.a", ".deps/*.d")
                     for path in (checkout / directory).glob(pattern))
    names.update(path.relative_to(checkout).as_posix() for path in (checkout / "plugins").glob("*.so"))
    return sorted(names - sources.keys())


def output_is_safe(name, sources, directories):
    path = Path(name)
    if path.is_absolute() or ".." in path.parts or path.as_posix() != name or name in sources:
        return False
    if name in CORE or path.parent == Path("plugins") and path.suffix == ".so":
        return True
    if path.suffix in {".o", ".a"}:
        return path.parent in directories
    return path.suffix == ".d" and path.parent.name == ".deps" and path.parent.parent in directories


def restore(checkout, cache, current):
    try:
        record = json.loads((cache / "manifest.json").read_text())
        previous, outputs = record["inputs"], record["outputs"]
        cache_root = cache.resolve()
        sources = current["sources"]
        for key, value in current.items():
            if key != "sources" and previous.get(key) != value:
                return f"build input {key} changed"
        if previous["sources"].keys() != sources.keys():
            return "native source paths changed"
        changed = {name for name, value in sources.items() if previous["sources"][name] != value}
        # A change to a header, rule, or generated input gets a normal clean
        # Make run with the compiler cache available for individual compiles.
        if any(not name.endswith(".cpp") or not sources[name].startswith("100644 ")
               for name in changed):
            return "native inputs changed outside C++ implementation files"
        if not all(name in outputs for name in CORE):
            return "incomplete cached core"
        directories = {Path(name).parent for name in sources}
        now = time.time_ns()
        for name, expected in outputs.items():
            source = cache / "files" / name
            target = checkout / name
            if (not output_is_safe(name, sources, directories) or source.is_symlink()
                    or not source.resolve().is_relative_to(cache_root)
                    or not source.is_file() or source.stat().st_mtime_ns // SECOND >= now // SECOND
                    or digest(source) != expected
                    or target.is_symlink() or not target.parent.resolve().is_relative_to(checkout)):
                return "invalid cached Make output"
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return "cache missing or unreadable"

    for name in outputs:
        target = checkout / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(cache / "files" / name, target)
    # Fresh checkouts and copied codec headers can look newer than the
    # restored targets. Keep that signal only for inputs whose bytes changed.
    for name in (*sources, *CONFIG, *current["codecHeaders"]):
        path = checkout / name
        if path.is_file() and not path.is_symlink():
            timestamp = now if name in changed else SECOND
            os.utime(path, ns=(timestamp, timestamp))
    print(f"Restored {len(outputs)} Make outputs. Changed C++ files: {len(changed)}.", flush=True)
    return None


def save(checkout, cache, current):
    with TemporaryDirectory(prefix=".scummvm-make-", dir=cache.parent) as stage:
        staging = Path(stage) / "new"
        outputs = {}
        for name in candidates(checkout, current["sources"]):
            source = checkout / name
            if not source.is_file() or source.is_symlink() or not source.resolve().is_relative_to(checkout):
                raise ValueError(f"Invalid Make output: {name}")
            target = staging / "files" / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
            outputs[name] = digest(target)
        (staging / "manifest.json").write_text(json.dumps({"inputs": current, "outputs": outputs}))
        if cache.exists():
            cache.rename(Path(stage) / "old")
        staging.rename(cache)
        print(f"Saved {len(outputs)} Make outputs.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("restore", "save"))
    parser.add_argument("checkout", type=Path)
    parser.add_argument("cache", type=Path)
    parser.add_argument("emsdk", type=Path)
    parser.add_argument("commit")
    parser.add_argument("namespace")
    args = parser.parse_args()
    checkout = args.checkout.resolve()
    cache = args.cache
    if cache.is_symlink():
        raise ValueError("The Make cache directory must be independent of the checkout.")
    if args.operation == "restore" and not (cache / "manifest.json").is_file():
        print("Make cache miss: cache missing.", flush=True)
        return
    current = inputs(checkout, args.emsdk, args.commit, args.namespace)
    if args.operation == "save":
        save(checkout, cache, current)
    else:
        reason = restore(checkout, cache, current)
        if reason:
            print(f"Make cache miss: {reason}.", flush=True)


if __name__ == "__main__":
    main()
