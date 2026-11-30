import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

test("source verification applies dependent patches in order and rejects unpublished edits", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "scummweb-source-series-"));
  const git = (...args) => execFileSync("git", ["-C", directory, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    git("init", "--quiet");
    writeFileSync(path.join(directory, "pinned.txt"), "pinned\n");
    git("add", "pinned.txt");
    // Synthetic repository only: no workspace identity, signing or branches change.
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Pinned fixture");
    const commit = git("rev-parse", "HEAD");
    const first = path.join(directory, "01-create.patch"), second = path.join(directory, "02-update.patch");
    writeFileSync(first, "--- /dev/null\n+++ b/new.h\n@@ -0,0 +1 @@\n+before\n");
    writeFileSync(second, "--- a/new.h\n+++ b/new.h\n@@ -1 +1 @@\n-before\n+after\n");
    writeFileSync(path.join(directory, "new.h"), "after\n");
    const program = `import importlib.util,sys\nspec=importlib.util.spec_from_file_location('source_info',sys.argv[1])\nm=importlib.util.module_from_spec(spec)\nspec.loader.exec_module(m)\nm.verify_checkout(sys.argv[2],sys.argv[3],sys.argv[4:])\n`;
    const verify = () => execFileSync("python3", ["-c", program, path.resolve("scripts/write_source_info.py"), directory, commit, first, second], { stdio: ["ignore", "pipe", "pipe"] });
    assert.doesNotThrow(verify);
    writeFileSync(path.join(directory, "pinned.txt"), "unpublished\n");
    assert.throws(verify, /Command failed/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("saved Make outputs reuse the unchanged core and rebuild changed C++ dependencies", () => {
  execFileSync("python3", ["-B", "-c", String.raw`
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

sys.path.insert(0, "scripts")
from scummvm_make_cache import CONFIG, CORE, restore, save

with TemporaryDirectory() as directory:
    root = Path(directory).resolve()
    checkout, cache = root / "scummvm", root / "cache"
    made, shared, header = "engines/made/movie.cpp", "engines/engine.cpp", "engines/engine.h"
    codec_header = "dists/emscripten/libs/build/include/mad.h"
    def write(name, contents):
        path = checkout / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(contents)

    sources = {name: "100644 baseline 0" for name in (made, shared, header, "Makefile")}
    for name in (*sources, *CONFIG, codec_header):
        write(name, "original")
    write("Makefile", """
.PHONY: all
all: scummvm.html plugins/libmade.so
scummvm.html: engines/engine.cpp engines/engine.h dists/emscripten/libs/build/include/mad.h
	cp $< $@
	cp $@ scummvm.js
	cp $@ scummvm.wasm
plugins/libmade.so: engines/made/movie.cpp
	mkdir -p plugins
	cp $< $@
""")
    def build():
        subprocess.run(["make", "all"], cwd=checkout, check=True, capture_output=True)

    original = {"sources": sources, "config": {"config.mk": "same"}, "commit": "pin",
                "codecHeaders": {codec_header: "same bytes"}}
    build()
    previous_second = int(time.time()) - 2
    for name in (*CORE, "plugins/libmade.so"):
        os.utime(checkout / name, (previous_second, previous_second))
    save(checkout, cache, original)
    core_time = (checkout / "scummvm.wasm").stat().st_mtime_ns

    def fresh_outputs():
        for name in CORE:
            (checkout / name).unlink()
        shutil.rmtree(checkout / "plugins")

    fresh_outputs()
    write(made, "new plugin")
    write(codec_header, "original")
    plugin_edit = {**original, "sources": {**sources, made: "100644 changed 0"}}
    assert restore(checkout, cache, plugin_edit) is None
    build()
    assert (checkout / "scummvm.wasm").stat().st_mtime_ns == core_time
    assert (checkout / "plugins/libmade.so").read_text() == "new plugin"

    fresh_outputs()
    write(made, "original")
    write(shared, "new core")
    core_edit = {**original, "sources": {**sources, shared: "100644 changed 0"}}
    assert restore(checkout, cache, core_edit) is None
    build()
    assert (checkout / "scummvm.wasm").read_text() == "new core"

    fresh_outputs()
    header_edit = {**original, "sources": {**sources, header: "100644 changed 0"}}
    assert restore(checkout, cache, header_edit) == "native inputs changed outside C++ implementation files"
    assert restore(checkout, cache, {**original, "config": {}}) == "build input config changed"
    assert restore(checkout, cache, {**original, "codecHeaders": {codec_header: "changed"}}) == "build input codecHeaders changed"
    (cache / "files/scummvm.wasm").write_text("corrupted")
    assert restore(checkout, cache, original) == "invalid cached Make output"
    assert not (checkout / "scummvm.html").exists()
`], { stdio: "pipe" });
});
