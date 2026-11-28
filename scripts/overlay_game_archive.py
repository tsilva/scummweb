#!/usr/bin/env python3

from pathlib import Path
import sys

from normalize_game_archive import install_archive_tree


if __name__ == "__main__":
    install_archive_tree(Path(sys.argv[1]), Path(sys.argv[2]), overlay_subdir=sys.argv[3].strip())
