"""Run the selected, plan-bound ScummWEB signer on a private Unix socket."""

import json
import os
from pathlib import Path
import runpy
import signal
import socket
from socketserver import ThreadingUnixStreamServer
import stat
import sys


SCRIPTS = Path(__file__).resolve().parent


class PrivateServer(ThreadingUnixStreamServer):
    daemon_threads = True

    def handle_error(self, *_):
        pass


def identity(path):
    info = path.lstat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Expected an owner-only signer socket")
    return info.st_dev, info.st_ino


def prepare_socket(path):
    parent = path.parent
    info = parent.stat()
    if (path.suffix != ".sock" or not path.is_absolute() or parent.resolve() != parent
            or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077):
        raise ValueError("Expected an owner-only signer socket directory")
    try:
        previous = identity(path)
    except FileNotFoundError:
        return
    with socket.socket(socket.AF_UNIX) as probe:
        probe.settimeout(1)
        try:
            probe.connect(str(path))
        except ConnectionRefusedError:
            if identity(path) == previous:
                path.unlink()
                return
    raise ValueError("The signer socket already has an owner")


def load_signer(mode, args):
    if mode == "artwork" and len(args) == 4:
        policy_path, manifest, active, logical = args
        module = runpy.run_path(str(SCRIPTS / "artwork/artwork_relay.py"))
        policy = module["policy_from"](policy_path)
        plan = None if manifest == "/dev/null" else module["load_plan"](
            manifest, active, None if logical == "/dev/null" else logical
        )
    elif mode == "games" and len(args) == 2:
        policy_path, manifest = args
        module = runpy.run_path(str(SCRIPTS / "game-publishing/relay.py"))
        policy = module["policy_from"](policy_path)
        plan = None if manifest == "/dev/null" else module["load"](module["ROOT"], Path(manifest))
    else:
        raise ValueError("Expected the approved signer arguments")
    return module["server"], module["Bridge"](policy, plan), policy["listen_port"]


def stop(*_):
    raise SystemExit(0)


def main():
    mode, raw_socket, *args = sys.argv[1:]
    path = Path(raw_socket)
    server, bridge, port = load_signer(mode, args)
    os.umask(0o077)
    prepare_socket(path)
    signal.signal(signal.SIGTERM, stop)
    with server(bridge, port, unix_server=lambda handler: PrivateServer(str(path), handler)) as relay:
        bound = identity(path)
        try:
            print(json.dumps({"ready": True, "service": f"scummweb-{mode}"}), flush=True)
            relay.serve_forever()
        finally:
            if identity(path) == bound:
                path.unlink()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        raise SystemExit("ScummWEB signer unavailable; details withheld") from None
