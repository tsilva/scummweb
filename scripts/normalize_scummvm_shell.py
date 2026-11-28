#!/usr/bin/env python3

from pathlib import Path
import shutil
import sys

ini_path = Path(sys.argv[1])
games_dir = Path(sys.argv[2])
sword25_data_path = Path(sys.argv[3])

if ini_path.is_file() and sword25_data_path.is_file():
    ini_text = ini_path.read_text()
    if "[sword25]" not in ini_text:
        section = """
[sword25]
description=Broken Sword 2.5: The Return of the Templars
path=/games/sword25
engineid=sword25
gameid=sword25
guioptions=sndNoMIDI noAspect gameOption1
"""
        ini_path.write_text(ini_text.rstrip() + "\n" + section.lstrip())

allowed_engine_ids = {
    "adl",
    "cge",
    "cge2",
    "dreamweb",
    "sky",
    "queen",
    "lure",
    "drascula",
    "parallaction",
    "sword25",
}
subtitled_targets = {
    "drascula", "dreamweb-cd", "lure", "monkey-demo",
    "nippon-amiga", "queen", "sky", "sword25",
}
seen_game_ids = set()

lines = ini_path.read_text().splitlines()
sections = []
current = None

for line in lines:
    if line.startswith("[") and line.endswith("]"):
        current = {"name": line[1:-1], "lines": [line], "values": {}}
        sections.append(current)
        continue

    if current is None:
        sections.append({"name": "", "lines": [line], "values": {}})
        continue

    current["lines"].append(line)
    if "=" in line:
        key, value = line.split("=", 1)
        current["values"][key.strip()] = value.strip()


def normalize_section_lines(section_name, section_lines, game_id):
    normalized_path = f"path=/games/{game_id}"
    force_subtitles = section_name in subtitled_targets
    subtitles_line = "subtitles=true"
    normalized_lines = []
    found_path = False
    found_subtitles = False
    trailing_blank_lines = 0

    for line in section_lines:
        trailing_blank_lines = trailing_blank_lines + 1 if not line else 0
        if line.startswith("path="):
            line = normalized_path
            found_path = True
        elif force_subtitles and "=" in line and line.split("=", 1)[0].strip() == "subtitles":
            line = subtitles_line
            found_subtitles = True
        normalized_lines.append(line)

    if not found_path:
        normalized_lines.append(normalized_path)

    if trailing_blank_lines:
        normalized_lines = normalized_lines[:-trailing_blank_lines]

    if force_subtitles:
        if not found_subtitles:
            normalized_lines.append(subtitles_line)
        compacted_lines = []
        for line in normalized_lines:
            if line == subtitles_line and compacted_lines and not compacted_lines[-1]:
                compacted_lines.pop()
            compacted_lines.append(line)
        normalized_lines = compacted_lines

    normalized_lines.extend([""] * trailing_blank_lines)
    return normalized_lines


def configure_launcher(lines):
    setting = "gui_return_to_launcher_at_exit="
    for index, line in enumerate(lines):
        if line.startswith(setting):
            lines[index] = setting + "false"
            return
    lines.append(setting + "false")


pruned_paths = set()
kept_lines = []
configured_launcher = False

for section in sections:
    name = section["name"]
    values = section["values"]

    if not name or name == "scummvm":
        if name == "scummvm" and not configured_launcher:
            configure_launcher(section["lines"])
            configured_launcher = True
        kept_lines.extend(section["lines"])
        continue

    engine_id = values.get("engineid", "")
    game_path = values.get("path", "")
    game_id = values.get("gameid", "")

    is_monkey_demo = (
        engine_id == "scumm"
        and game_id == "monkey"
        and values.get("extra") == "EGA Demo"
        and values.get("language") == "en"
        and game_path == "/games/monkey"
    )
    if is_monkey_demo:
        name = "monkey-demo"
        section["lines"][0] = f"[{name}]"
        section["lines"] = [
            "description=The Secret of Monkey Island (Demo)" if line.startswith("description=") else line
            for line in section["lines"]
        ]

    if engine_id in allowed_engine_ids or is_monkey_demo:
        if not game_id:
            raise SystemExit(f"Missing gameid for kept ScummVM target: {name}")
        if game_id in seen_game_ids:
            raise SystemExit(f"Duplicate gameid '{game_id}' for kept ScummVM target: {name}")

        seen_game_ids.add(game_id)
        kept_lines.extend(normalize_section_lines(name, section["lines"], game_id))
        continue

    if game_path.startswith("/games/"):
        pruned_paths.add(game_path.removeprefix("/games/"))

ini_path.write_text("\n".join(kept_lines).rstrip() + "\n")

for relative_path in sorted(pruned_paths):
    if not relative_path:
        continue

    target = games_dir / relative_path
    if target.exists():
        shutil.rmtree(target)
