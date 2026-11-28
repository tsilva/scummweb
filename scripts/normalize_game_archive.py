#!/usr/bin/env python3

from pathlib import Path
import shutil
import sys

def replace_entry(source: Path, destination: Path) -> None:
    if destination.exists():
        if destination.is_dir():
            shutil.rmtree(destination)
        else:
            destination.unlink()
    shutil.move(str(source), destination)


def install_archive_tree(source_dir: Path, target_dir: Path, *, overlay_subdir=None) -> None:
    target_dir.mkdir(parents=True, exist_ok=True)
    entries = [path for path in sorted(source_dir.iterdir()) if path.name != "__MACOSX"]
    root = entries[0] if len(entries) == 1 and entries[0].is_dir() else source_dir
    if overlay_subdir:
        root /= overlay_subdir
        if not root.exists():
            raise SystemExit(f"Overlay subdirectory '{overlay_subdir}' not found in {source_dir}")

    def install(source: Path, destination: Path) -> None:
        if source.name == "__MACOSX":
            return
        if overlay_subdir is not None and source.is_dir():
            destination.mkdir(parents=True, exist_ok=True)
            for child in sorted(source.iterdir()):
                install(child, destination / child.name)
        else:
            replace_entry(source, destination)

    for child in sorted(root.iterdir()):
        install(child, target_dir / child.name)


if __name__ == "__main__":
    install_archive_tree(Path(sys.argv[1]), Path(sys.argv[2]))
