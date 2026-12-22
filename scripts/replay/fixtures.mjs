import { readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../scummvm-shell/", import.meta.url));
const read = name => readFileSync(join(root, name));
const json = name => JSON.parse(read(name));
const games = json("games.json").games;
const bundles = json("../data/bundled-game-files.json").games;
const data = json("data/index.json");
const digest = value => createHash("sha256").update(value).digest("hex");

export function runtime() {
  const wasm = read("scummvm.wasm");
  const js = read("scummvm.js");
  if (!js.includes("scummwebInputPoll")) throw Error("Rebuild ScummVM with the input hook");
  const files = [];
  for (const [name, size] of Object.entries(data)) {
    if (typeof size === "number" && !["gui-icons.dat", "fonts-imgui.dat", "helpdialog.zip"].includes(name))
      files.push(["/data/" + name, read("data/" + name)]);
  }
  for (const name of Object.keys(data.shaders).sort()) {
    if (/\.(vertex|fragment)$/.test(name)) files.push(["/data/shaders/" + name, read("data/shaders/" + name)]);
  }
  const version = [js, wasm].map(digest);
  return { js, wasm, files, version };
}

// Only named, catalogued files enter MEMFS. Never mount a profile or save directory.
export function fixture(base, directory, target) {
  const game = games.find(g => g.target === target);
  if (!game || !Object.hasOwn(bundles, target)) throw Error("Unknown bundled target");
  const dir = realpathSync(directory);
  const files = [...base.files];
  const plugin = "data/plugins/lib" + game.engineId + ".so";
  files.push(["/" + plugin, read(plugin)]);
  const ini = read("scummvm.ini").toString().replace("[scummvm]", "[scummvm]\nrandom_seed=12345");
  files.push(["/home/web_user/scummvm.ini", Buffer.from(ini)]);
  const skip = game.skipIntro;
  const args = ["--config=/home/web_user/scummvm.ini", "--no-fullscreen"];
  if (skip?.strategy === "save-slot") {
    args.push("--save-slot=" + skip.slot);
    for (const file of skip.saveFiles)
      files.push(["/home/web_user/.local/share/scummvm/saves/" + file, read("launcher/skip-intro/" + target + "/" + file)]);
  } else if (skip?.strategy === "boot-param") args.push("--boot-param=" + skip.bootParam);
  args.push(target);
  for (const [name, size, crc] of bundles[target].files) {
    const path = realpathSync(join(dir, target, name));
    if (!path.startsWith(dir + sep) || name.split("/").includes("..")) throw Error("Unsafe game path");
    const bytes = readFileSync(path);
    if (bytes.length !== size || crc32(bytes) !== crc) throw Error("Wrong game edition for " + target);
    files.push([game.path + "/" + name, bytes]);
  }
  const index = files.map(([name, bytes]) => [name, bytes.length, digest(bytes)]);
  const host = ["../scripts/replay/session.mjs", "../web-shell/engine-input.mjs"].map(name => digest(read(name)));
  const identity = digest(JSON.stringify([base.version, host, args, index]));
  return { target, args, identity, index, files };
}
