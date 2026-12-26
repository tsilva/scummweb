import { addGameRoutes } from "../../lib/catalog.mjs";
import { readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../scummvm-shell/", import.meta.url));
const read = name => readFileSync(join(root, name));
const json = name => JSON.parse(read(name));
const games = addGameRoutes(json("games.json").games);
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
  let ini = read("scummvm.ini").toString().replace("[scummvm]", "[scummvm]\nrandom_seed=12345");
  // The headless image is the raw game plane. Disable letterboxing for
  // native aspect ratios that do not match the SDL window.
  if (['hires1','myst-demo','phantasmagoria-demo','zork1','zork2','zork3'].includes(target))
    ini = ini.replace('[' + target + ']', '[' + target + ']\nstretch_mode=stretch');
  files.push(["/home/web_user/scummvm.ini", Buffer.from(ini)]);
  const args = ["--config=/home/web_user/scummvm.ini", "--no-fullscreen"];
  // Headless sessions need a rendered software surface, not GPU draw calls.
  if (['grim', 'freescape'].includes(game.engineId)) args.push('--renderer=software');
  // The EMI demo checkpoint requires a save section absent on a cold
  // software-renderer start. Start that edition from its original intro.
  const skip = target === 'monkey4-demo' ? undefined : game.skipIntro;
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
  return { ...identify(base, target, args, files), slug: game.slug };
}

// Keep the browser replay server restricted to bundled fixtures. Only the
// local headless worker may resolve an operator-indexed archive.
export async function headlessFixture(base, directory, target) {
  if (!/^local-[a-f0-9]{64}$/.test(target)) return fixture(base, directory, target);
  const { openLibraryGame } = await import("../../agent-backbone/src/headless-library.js");
  const { files: archive, engine, slug } = await openLibraryGame(directory, target);
  const files = [...base.files];
  const plugins = Object.keys(json("data/plugins/index.json")).sort();
  const selected = engine ? ["lib" + engine + ".so"] : plugins;
  for (const name of selected) {
    if (!plugins.includes(name) || !/^lib[a-z0-9_-]+\.so$/.test(name)) throw Error("Unavailable game engine");
    files.push(["/data/plugins/" + name, read("data/plugins/" + name)]);
  }
  const ini = "[scummvm]\nsavepath=/home/web_user/.local/share/scummvm/saves\nrandom_seed=12345\nsubtitles=true\ngui_return_to_launcher_at_exit=false\n";
  files.push(["/home/web_user/scummvm.ini", Buffer.from(ini)], ...archive);
  const args = ["--config=/home/web_user/scummvm.ini", "--no-fullscreen"];
  if (["grim", "freescape"].includes(engine)) args.push("--renderer=software");
  args.push("--path=/local-game", "--recursive", "--auto-detect");
  return { ...identify(base, target, args, files), slug };
}

function identify(base, target, args, files) {
  const index = files.map(([name, bytes]) => [name, bytes.length, digest(bytes)]);
  const host = ["../scripts/replay/session.mjs", "../scripts/replay/headless-trace.mjs", "../web-shell/engine-input.mjs"].map(name => digest(read(name)));
  const identity = digest(JSON.stringify([base.version, host, args, index]));
  return { target, args, identity, index, files, host };
}
