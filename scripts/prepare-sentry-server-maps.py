"""Copy native Debug-ID assets for the shared handoff without changing the build."""

import hashlib
import re
import shutil
import sys
from pathlib import Path
from urllib.parse import unquote

REFERENCE = re.compile(rb"^//[#@] sourceMappingURL=([^/\\\s]+\.map)[ \t]*$", re.M)
SAFE_NAME = re.compile(r"[A-Za-z0-9_@.-]+\.map")


def copy_pairs(server, destination):
    destination.mkdir()
    for script in sorted(server.rglob("*.js")):
        if not script.is_file() or script.resolve() != script:
            continue
        with script.open("rb") as source:
            source.seek(max(0, script.stat().st_size - 8192))
            matches = REFERENCE.findall(source.read(8192))
        copied_name = re.sub(r"[^A-Za-z0-9_@.-]", "_", script.name)
        sidecar = script.with_suffix(".js.map")
        output_map_name = copied_name + ".map"
        if matches:
            reference = matches[-1].decode("ascii")
            decoded = unquote(reference)
            if "/" not in decoded and "\\" not in decoded:
                referenced = script.with_name(decoded)
                if referenced.is_file():
                    sidecar = referenced
            if SAFE_NAME.fullmatch(reference):
                output_map_name = reference
        if not sidecar.is_file() or sidecar.resolve() != sidecar:
            continue
        # Turbopack allows brackets in chunk names. Use safe names without
        # modifying the Debug IDs or the JavaScript bytes Vercel deploys.
        key = hashlib.sha256(script.relative_to(server).as_posix().encode()).hexdigest()
        pair = destination / key
        pair.mkdir()
        shutil.copyfile(script, pair / copied_name)
        shutil.copyfile(sidecar, pair / output_map_name)


if __name__ == "__main__":
    copy_pairs(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]))
