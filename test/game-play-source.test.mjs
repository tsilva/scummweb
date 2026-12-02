import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import swc from "next/dist/build/swc/index.js";
import { BlobWriter, Uint8ArrayReader, ZipWriter } from "@zip.js/zip.js";
import library from "../scummvm-shell/games.json" with { type: "json" };
import { getBundledGameLibrary } from "../lib/catalog.mjs";
import { getRecognizedGames } from "../app/recognized-games.mjs";
import * as telemetry from "../app/game-player/telemetry.mjs";
import * as browserPlayback from "../app/game-player/browser-playback.mjs";
import * as playSources from "../app/game-play-source.mjs";
import * as versions from "../app/game-versions.mjs";
import { checkGameSource } from "../app/game-sources.mjs";

const catalog = getBundledGameLibrary(library).games;
const recognizedGames = getRecognizedGames(catalog);
const tentacle = recognizedGames.find(({ slug }) => slug === "day-of-the-tentacle");
const sky = recognizedGames.find(({ target }) => target === "sky");
const imported = { id: "my-dott", name: "Day of the Tentacle (DOS) (English).zip" };

function source(permission = "granted") {
  return { ...imported, handle: {
    queryPermission: async () => permission,
    getFile: async () => new File(["data"], imported.name),
    requestPermission: () => assert.fail("Restoring a route must never request permission without a click"),
  } };
}

test("recognized imports, hosted copies and bundled games share canonical play URLs", () => {
  for (const game of recognizedGames) assert.equal(playSources.getGamePlayHref(game), `${game.href}/play`);
  const local = playSources.getSourceGamePresentation(imported, catalog, recognizedGames);
  const remote = playSources.getSourceGamePresentation({ ...imported, url: "https://example.test/dott.zip" }, catalog, recognizedGames);
  for (const game of [local, remote]) {
    assert.equal(game.playHref, tentacle.playHref);
    assert.equal(game.saveVersionId, imported.id);
  }
  assert.equal(playSources.getGamePlayHref(null), "/local/play");
  assert.equal(playSources.getGamePlayHref({ displayTitle: "Unidentified" }), "/local/play");
});

test("restored routes match game families and keep demos separate", () => {
  const demo = recognizedGames.find(({ slug }) => slug === "the-secret-of-monkey-island-demo");
  const full = recognizedGames.find(({ slug }) => slug === "the-secret-of-monkey-island");
  const sources = [imported, { id: "full", name: "The Secret of Monkey Island.zip" },
    { id: "demo", name: "The Secret of Monkey Island (Demo).zip" }, { id: "other", name: "Unknown.zip" }];
  assert.deepEqual(playSources.getMatchingGameSources(tentacle, sources, catalog).map(({ id }) => id), [imported.id]);
  assert.deepEqual(playSources.getMatchingGameSources(full, sources, catalog).map(({ id }) => id), ["full"]);
  assert.deepEqual(playSources.getMatchingGameSources(demo, sources, catalog).map(({ id }) => id), ["demo"]);
  assert.equal(playSources.getSourceGamePresentation(sources[1], catalog, recognizedGames).summary, full.summary);
  assert.equal(playSources.getSourceGamePresentation(sources[2], catalog, recognizedGames).summary, demo.summary);
  assert.notEqual(full.summary, demo.summary);
});

test("imported Sky copies use the canonical description when launched or reopened", () => {
  const name = "Beneath a Steel Sky (CD DOS v0.0368).zip";
  for (const url of [undefined, "https://example.test/sky.zip"]) {
    const game = playSources.getSourceGamePresentation({ id: "older-cd", name, url }, catalog, recognizedGames);
    assert.equal(game.summary, sky.summary);
    assert.equal(game.mobileSummary, sky.mobileSummary);
    assert.equal(game.saveVersionId, "older-cd");
  }
});

test("full GrimE imports use their own play routes and leave the bundled demos available", () => {
  for (const [name, slug] of [
    ["Grim Fandango", "grim-fandango"],
    ["Escape from Monkey Island", "escape-from-monkey-island"],
  ]) {
    const full = recognizedGames.find(game => game.slug === slug);
    const demo = recognizedGames.find(game => game.slug === `${slug}-demo`);
    assert.equal(full?.importRequired, true);
    assert.equal(demo?.importRequired, false);
    const imported = playSources.getSourceGamePresentation({ id: slug, name: `${name} (CD Windows).zip` }, catalog, recognizedGames);
    assert.equal(imported.playHref, full.playHref);
    assert.equal(imported.engineId, "grim");
  }
});

test("reopened copies retain their save namespace and legacy saves remain explicit", async () => {
  const game = playSources.getSourceGamePresentation(imported, catalog, recognizedGames);
  const first = await playSources.prepareGameSourcePlayer(source(), game);
  const refreshed = await playSources.prepareGameSourcePlayer(source(), game);
  assert.match(first.game.saveNamespace, /^version-[a-f0-9]{64}$/);
  assert.equal(refreshed.game.saveNamespace, first.game.saveNamespace);
  assert.equal(first.game.saveVersionId, imported.id);
  assert.equal(first.game.recentGameId, `source:${imported.id}`);
  assert.equal(first.game.skipIntro, null);
  const legacy = await playSources.prepareGameSourcePlayer(source(), game, { legacySaves: true });
  assert.equal(legacy.game.saveNamespace, undefined);
  assert.equal(legacy.game.saveVersionId, undefined);
  await assert.rejects((await playSources.prepareGameSourcePlayer(source("prompt"), game))
    .loadArchive(new AbortController().signal), /Allow file access/);
});

test("an invalidated File snapshot is refreshed once before unpacking the import", async () => {
  const writer = new ZipWriter(new BlobWriter());
  await writer.add("game.dat", new Uint8ArrayReader(Uint8Array.of(1, 2, 3)));
  const archive = await writer.close();
  const stale = new File([archive], imported.name);
  stale.slice = () => { throw new DOMException("The file changed on disk.", "NotReadableError"); };
  const current = new File([archive], imported.name);
  let fileReads = 0;
  const local = source();
  local.handle.getFile = async () => { fileReads++; return current; };
  const game = playSources.getSourceGamePresentation(local, catalog, recognizedGames);
  const { loadArchive } = await playSources.prepareGameSourcePlayer(local, game, { validatedFile: stale });
  const { signal } = new AbortController();
  assert.deepEqual(await loadArchive(signal), [{ path: "game.dat", data: Uint8Array.of(1, 2, 3) }]);
  assert.deepEqual(await loadArchive(signal), [{ path: "game.dat", data: Uint8Array.of(1, 2, 3) }]);
  assert.equal(fileReads, 1);
});

await swc.loadBindings();
async function player({ game = tentacle, sources = [], remembered = null, pending = null, readError = false, delayRead = false,
  search = "", hash = "", playback = "supported" } = {}) {
  const url = new URL("../app/game-play-frame.js", import.meta.url);
  const { code } = await swc.transform(await readFile(url, "utf8"), {
    filename: url.pathname, swcrc: false, configFile: false, module: { type: "commonjs" },
    jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
  });
  const module = { exports: {} }, states = [], effects = [];
  let cursor = 0, reads = 0, catalogLoads = 0;
  const catalogUrl = "/catalog/test.json";
  const settled = Promise.withResolvers(), sourceRead = Promise.withResolvers();
  const window = { location: new URL(`https://example.test${game.playHref}${search}${hash}`),
    history: { replaceState(data, title, href) { window.location = new URL(href, window.location); } } };
  const document = { documentElement: { getAttribute: () => playback } };
  function Archive() {}
  function Remote() {}
  function Library() {}
  function BootOverlay() {}
  const loadPending = () => {};
  runInNewContext(code, { module, exports: module.exports, window, document, URLSearchParams, AbortController,
    require(name) {
      if (name === "react/jsx-runtime") return createRequire(url)(name);
      if (name === "react") return {
        useState(initial) {
          const index = cursor++;
          if (!(index in states)) states[index] = initial;
          return [states[index], (value) => { states[index] = value; settled.resolve(); }];
        }, useEffect: (effect) => effects.push(effect), useMemo: (fn) => fn(),
        useSyncExternalStore: (_subscribe, read) => read(),
      };
      if (name === "next/dynamic") return () => Library;
      if (name === "./archive-play-frame") return { ArchivePlayer: Archive, RemoteArchivePlayer: Remote };
      if (name === "./game-player/GameBootOverlay") return BootOverlay;
      if (name === "./game-player/browser-playback.mjs") return browserPlayback;
      if (name === "./game-play-source.mjs") return playSources;
      if (name === "./game-player/telemetry.mjs") return telemetry;
      if (name === "./recognized-games.mjs") return { getRecognizedGames };
      if (name === "./home-shell/shared-catalog.mjs") return { loadSharedCatalog: async (url) => {
        assert.equal(url, catalogUrl);
        catalogLoads++;
        return { playerCatalog: catalog };
      } };
      if (name === "../lib/artwork-storage.mjs") return { loadArtworkStorage: async () => {} };
      if (name === "./game-versions.mjs") return { ...versions, readChosenVersion: () => remembered };
      if (name === "./game-sources.mjs") return { checkGameSource, readGameSources: async () => {
        reads++;
        if (delayRead) await sourceRead.promise;
        if (readError) throw new Error("Storage unavailable");
        return sources;
      } };
      if (name === "./local-game-archive.mjs") return {
        getSelectedGamePresentation: () => pending, createSelectedGameArchiveLoader: () => loadPending,
      };
      throw new Error(`Unexpected import ${name}`);
    },
  });
  function render() {
    cursor = 0;
    return module.exports.default({ game, catalogUrl, officialUrl: "https://example.test/games", children: "bundled" });
  }
  render();
  const cleanup = effects.shift()();
  if (!delayRead && playback === "supported") await settled.promise;
  return { render, cleanup, releaseRead: sourceRead.resolve, Archive, Remote, Library, BootOverlay, window, loadPending,
    reads: () => reads, catalogLoads: () => catalogLoads,
    changeHash(value) {
      window.location.hash = value;
      render();
      effects.at(-1)();
      return render();
    },
  };
}

test("refreshing an imported game restores the remembered accessible copy", async () => {
  const second = { ...source(), id: "dott-second-copy" };
  const getFile = second.handle.getFile;
  let fileReads = 0;
  second.handle.getFile = () => {
    fileReads++;
    return getFile();
  };
  const app = await player({ sources: [source(), second], remembered: `source:${second.id}` });
  assert.equal(app.catalogLoads(), 1);
  const view = app.render();
  assert.equal(view.type, app.Archive);
  assert.equal(view.props.game.saveVersionId, second.id);
  assert.equal(view.props.game.playHref, tentacle.playHref);
  assert.equal(view.props.game.platform, "DOS");
  assert.equal(view.props.game.language, "English");
  await assert.rejects(view.props.loadArchive(new AbortController().signal), /not a readable ZIP/);
  assert.equal(fileReads, 1, "the player uses the same file verified during restoration");
  app.cleanup();
});

test("opening an imported game without a preference uses the highest-quality edition", async () => {
  const floppy = { ...source(), id: "floppy", name: "Day of the Tentacle (DOS English Floppy v2).zip" };
  const cd = { ...source(), id: "cd", name: "Day of the Tentacle (DOS English CD v1).zip" };
  const app = await player({ sources: [floppy, cd] });
  const view = app.render();
  assert.equal(view.type, app.Archive);
  assert.equal(view.props.game.saveVersionId, cd.id);
  app.cleanup();
});

test("missing, denied and unavailable library storage show the import and reconnect controls", async () => {
  for (const options of [{}, { sources: [source("prompt")] }, { readError: true }]) {
    const app = await player(options);
    const library = app.render().props.children.find((child) => child.type === app.Library);
    assert.equal(library.props.featuredGame, tentacle);
    assert.equal(library.props.playerRoute, true);
    const selectedGame = { ...tentacle, saveVersionId: imported.id, saveNamespace: "version-" + "a".repeat(64) };
    assert.equal(library.props.onPlayArchive(selectedGame, true), true);
    assert.equal(app.window.location.pathname, tentacle.playHref);
    assert.equal(app.window.location.hash, "#continue");
    assert.equal(app.render().props.game, selectedGame);
    assert.equal(library.props.onPlayArchive(sky, false), false);
    app.cleanup();
  }
});

test("bundled games and in-memory handoffs preserve explicit launch selection", async () => {
  const bundled = await player({ game: sky });
  assert.equal(bundled.render(), "bundled");
  assert.equal(bundled.reads(), 0);
  assert.equal(bundled.catalogLoads(), 0);
  bundled.cleanup();
  const pending = { ...tentacle, saveVersionId: imported.id };
  const handoff = await player({ pending });
  assert.equal(handoff.render().props.game, pending);
  assert.equal(handoff.render().props.loadArchive, handoff.loadPending);
  assert.equal(handoff.reads(), 0);
  assert.equal(handoff.catalogLoads(), 0);
  handoff.cleanup();
  const wrong = await player({ pending: sky });
  assert.notEqual(wrong.render().type, wrong.Archive, "a different game's handoff is never consumed");
  wrong.cleanup();
});

test("the included-edition recovery link bypasses a pending import and a remembered copy", async () => {
  const search = "?edition=included";
  const app = await player({ game: sky, search, hash: "#continue", pending: { ...sky, saveVersionId: "own-copy" },
    remembered: "source:own-copy", delayRead: true });
  assert.equal(app.render(), "bundled");
  assert.equal(app.reads(), 0);
  assert.equal(app.catalogLoads(), 0);
  assert.equal(app.window.location.hash, "#continue");
  app.cleanup();

  const importOnly = await player({ game: tentacle, search, sources: [source()] });
  assert.equal(importOnly.render().type, importOnly.Archive);
  assert.equal(importOnly.reads(), 1);
  importOnly.cleanup();
});

test("direct ZIP fragments take precedence over bundled defaults and resolve again when removed", async () => {
  const app = await player({ game: sky, hash: "#zip=https%3A%2F%2Fexample.test%2Fgame.zip" });
  assert.equal(app.render().type, app.Remote);
  assert.equal(app.render().props.zip, "https://example.test/game.zip");
  assert.equal(app.reads(), 0);
  assert.equal(app.catalogLoads(), 1);
  assert.equal(app.changeHash(""), "bundled");
  app.cleanup();
  const handoff = await player({ game: sky, hash: "#zip=https%3A%2F%2Fexample.test%2Fgame.zip", pending: sky });
  assert.equal(handoff.render().type, handoff.Archive, "a prepared direct-link archive is reused after navigation");
  handoff.cleanup();
});

test("leaving a route cancels pending source restoration", async () => {
  const app = await player({ sources: [source()], delayRead: true });
  app.cleanup();
  app.releaseRead();
  await new Promise(setImmediate);
  const [pending] = app.render().props.children;
  assert.equal(pending.props.role, "status");
  assert.equal(pending.props.children.type, app.BootOverlay, "an abandoned route never mounts a player");
  assert.equal(pending.props.children.props.game, tentacle);
  assert.equal(pending.props.children.props.bootStatusText, "Loading game…");
  assert.equal(pending.props.children.props.showBootOverlay, true);
});

test("an unsupported browser can return from a direct play link without starting the player", async () => {
  const app = await player({ playback: "unsupported", sources: [source()] });
  const [, fallback] = app.render().props.children;
  const [warning, link] = fallback.props.children;
  assert.match(fallback.props.className, /playback-unsupported/);
  assert.equal(warning.props.children, "Browser not supported.");
  assert.equal(link.props.href, tentacle.href);
  assert.equal(app.catalogLoads(), 0);
  assert.equal(app.reads(), 0);
  assert.equal(app.cleanup, undefined);
});

async function remotePlayer(pathname, identifiedGame, search = "") {
  const url = new URL("../app/archive-play-frame.js", import.meta.url);
  const { code } = await swc.transform(await readFile(url, "utf8"), {
    filename: url.pathname, swcrc: false, configFile: false, module: { type: "commonjs" },
    jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
  });
  const module = { exports: {} }, effects = [], states = [], redirects = [], selections = [];
  const hash = "#zip=https%3A%2F%2Fexample.test%2Fgame.zip";
  const loadArchive = () => {};
  let cursor = 0, preparations = 0;
  runInNewContext(code, { module, exports: module.exports, AbortController, window: { location: new URL(`https://example.test${pathname}${search}${hash}`) },
    require(name) {
      if (name === "react/jsx-runtime") return createRequire(url)(name);
      if (name === "react") return {
        useState(initial) {
          const index = cursor++;
          if (!(index in states)) states[index] = initial;
          return [states[index], (value) => { states[index] = value; }];
        }, useEffect: (effect) => effects.push(effect),
      };
      if (name === "next/navigation") return { useRouter: () => ({ replace: (href) => redirects.push(href) }) };
      if (name === "./remote-game-archive.mjs") return { prepareRemoteGameArchive: async () => {
        preparations++;
        return { game: identifiedGame, loadArchive };
      } };
      if (name === "./game-play-source.mjs") return playSources;
      if (name === "./game-player/telemetry.mjs") return telemetry;
      if (name === "./local-game-archive.mjs") return { selectGameArchive: (...args) => selections.push(args) };
      if (name === "./recognized-games.mjs") return { getRecognizedGames };
      if (name === "../lib/artwork-storage.mjs") return { loadArtworkStorage: async () => {} };
      return {};
    },
  });
  function render() {
    cursor = 0;
    return module.exports.RemoteArchivePlayer({ zip: "https://example.test/game.zip", catalog });
  }
  render();
  const cleanup = effects.shift()();
  await new Promise(setImmediate);
  return { render, redirects, selections, loadArchive, hash, cleanup, preparations: () => preparations };
}

test("recognized direct ZIP links preserve their fragment and prepared loader when moving to the game route", async () => {
  for (const pathname of ["/local/play", tentacle.playHref]) {
    const app = await remotePlayer(pathname, { target: "monkey-demo", engineId: "scumm", gameId: "monkey",
      displayTitle: "The Secret of Monkey Island (Demo)" });
    assert.deepEqual(app.redirects, [`/the-secret-of-monkey-island-demo/play${app.hash}`]);
    assert.equal(app.selections[0][0], app.loadArchive, "navigation reuses the prepared archive");
    assert.equal(app.selections[0][1].slug, "the-secret-of-monkey-island-demo");
    assert.equal(app.selections[0][1].skipIntro, null);
    assert.equal(app.preparations(), 1);
    app.cleanup();
  }
});

test("a direct ZIP keeps telemetry enabled across the game route redirect", async () => {
  const app = await remotePlayer("/local/play", { target: "monkey-demo", engineId: "scumm", gameId: "monkey",
    displayTitle: "The Secret of Monkey Island (Demo)" }, "?telemetry=1");
  assert.deepEqual(app.redirects, [`/the-secret-of-monkey-island-demo/play?telemetry=1${app.hash}`]);
  app.cleanup();
});

test("canonical direct links keep their game presentation and unidentified ZIPs retain the generic player", async () => {
  for (const [pathname, game] of [[tentacle.playHref, { ...tentacle, slug: undefined, playHref: undefined }], ["/local/play", null]]) {
    const app = await remotePlayer(pathname, game);
    assert.equal(app.redirects.length, 0);
    assert.equal(app.render().props.game?.slug, game ? tentacle.slug : undefined);
    assert.equal(app.render().props.loadArchive, app.loadArchive);
    app.cleanup();
  }
});

test("unidentified ZIPs leave an unrelated game's canonical route", async () => {
  const app = await remotePlayer(tentacle.playHref, null);
  assert.deepEqual(app.redirects, [`/local/play${app.hash}`]);
  assert.equal(app.selections.length, 0);
  app.cleanup();
});
