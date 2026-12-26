import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import swc from "next/dist/build/swc/index.js";
import * as skipIntroConfig from "../app/skip-intro-config.mjs";
import * as telemetry from "../app/game-player/telemetry.mjs";
import { getStoryProgressRevision } from "../app/game-player/story-progress.mjs";
import * as startupDiagnostics from "../app/game-player/startup-diagnostics.mjs";
import * as gameMenu from "../app/game-player/game-menu.mjs";
import * as mobileControls from "../app/game-player/mobile-controls.mjs";
import * as voiceCommands from "../app/game-player/voice-command.mjs";
import * as controllerDevice from "../app/controller-device.mjs";
import { GAME_LOADING_STATUS, SAVE_LOADING_STATUS, gameLoadingStatus } from "../app/game-loading-status.mjs";
import { encodeAutosave, installRotatingAutosaves } from "../web-shell/rotating-autosaves.mjs";

const componentUrl = new URL("../app/game-route-frame.js", import.meta.url);
const nativeRequire = createRequire(componentUrl);
await swc.loadBindings();
const navigator = { userAgent: "Desktop" };
const { code } = await swc.transform(await readFile(componentUrl, "utf8"), {
  filename: componentUrl.pathname, swcrc: false, configFile: false,
  module: { type: "commonjs" },
  jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
});
const bootUrl = new URL("../app/game-player/useBootState.js", import.meta.url);
const { code: bootCode } = await swc.transform(await readFile(bootUrl, "utf8"), {
  filename: bootUrl.pathname, swcrc: false, configFile: false, module: { type: "commonjs" },
});
const archiveStartupUrl = new URL("../app/game-player/archive-startup.mjs", import.meta.url);
const { code: archiveStartupCode } = await swc.transform(await readFile(archiveStartupUrl, "utf8"), {
  filename: archiveStartupUrl.pathname, swcrc: false, configFile: false, module: { type: "commonjs" },
});

function loadArchiveStartup(window, sendZipGameFiles) {
  const module = { exports: {} };
  runInNewContext(archiveStartupCode, {
    module, exports: module.exports, window, require: () => ({ sendZipGameFiles }),
  });
  return module.exports;
}

for (const [message, mobile, installed] of [
  ["This ZIP link returned HTTP 404.", false, false],
  ["Couldn't download the game. Try again in a moment.", true, false],
  ["This ZIP link returned HTTP 404.", false, true],
]) {
  test(`Exit remains usable after an intro-enabled game's archive fails in ${installed ? "installed" : mobile ? "mobile" : "desktop browser"} mode`, async () => {
    const states = [];
    const effects = [];
    const navigations = [];
    let stateIndex = 0;
    let downloads = 0;
    function Controls() {}
    function Overlay() {}
    const compiled = { exports: {} };
    const window = { setTimeout, clearTimeout, matchMedia: (query) => ({ matches: installed && query.includes("display-mode: standalone") }), location: {
      href: "https://example.test/beneath-a-steel-sky/play", origin: "https://example.test",
      hash: "", search: "", replace: (href) => navigations.push(href),
    } };
    runInNewContext(code, {
      module: compiled, exports: compiled.exports, URL, URLSearchParams, AbortController, navigator, window,
      require(name) {
        if (name.endsWith("/archive-startup.mjs")) return loadArchiveStartup(window);
        if (name === "./dropbox/bridge.mjs") return { dropboxEnabled: () => false, hasDropboxLaunchState: () => false, reportDropboxSave() {} };
        if (name === "react") return {
          useState(initial) {
            const index = stateIndex++;
            if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
            return [states[index], (value) => { states[index] = value; }];
          },
          useRef: (current) => ({ current }), useCallback: (callback) => callback,
          useEffect: (effect) => effects.push(effect), useLayoutEffect() {},
        };
        if (name === "react/jsx-runtime") return nativeRequire(name);
        if (name === "react-dom") return { flushSync: (callback) => callback() };
        if (name.endsWith("/mobile-controls.mjs")) return mobileControls;
        if (name.endsWith("/voice-command.mjs")) return voiceCommands;
        if (name === "./skip-intro-config.mjs") return skipIntroConfig;
        if (name === "./controller-device.mjs") return controllerDevice;
        if (name.endsWith("/game-menu.mjs")) return gameMenu;
        if (name.endsWith("/telemetry.mjs")) return telemetry;
        if (name.endsWith("/story-progress.mjs")) return { getStoryProgressRevision };
        if (name.endsWith("/game-progress/index.json")) return { games: {} };
        if (name === "next/navigation") return { useRouter: () => ({ replace: (href) => navigations.push(`route ${href}`) }) };
        if (name === "./game-loading-status.mjs") return { gameLoadingStatus };
        if (name === "./game-bucket.mjs") return { catalogGameCacheUrl: url => url, readCatalogGameArchive: async () => {
          downloads++;
          throw new Error(message);
        } };
        if (name.endsWith("/GamePlayerControls")) return Controls;
        if (name.endsWith("/GameBootOverlay")) return Overlay;
        if (name.endsWith("/useBootState")) return { useBootState: () => ({
          hasBootCompleted: false, hasBootFailed: false, showSkipIntroButton: false,
        }) };
        if (name.endsWith("/immersive-mode.mjs")) return { isTouchMobileClient: () => mobile };
        if (name.endsWith("/useImmersiveMode")) return { useImmersiveMode: () => ({
          exitImmersiveMode() { navigations.push("exit immersive mode"); },
        }) };
        if (name.endsWith("/useTouchClickMode")) return { useTouchClickActions: () => ({ touchControlsUnlocked: false }) };
        if (name.endsWith("/useTouchCursorPad")) return { useTouchCursorPad: () => ({}) };
        if (name.endsWith("/game-launch-analytics.mjs")) return { createGameLaunchAnalytics: () => ({ start() {}, fail() {} }) };
        if (name === "./recent-games") return { recordRecentGameTarget() {} };
        if (name === "./recent-game-storage.mjs") return { recordRecentGameStorage: async () => {} };
        if (name === "./game-zip-cache.mjs") return { trimCachedGameDownloads: async () => {} };
        if (name.endsWith("/startup-diagnostics.mjs")) return { observeStartupDiagnostics() {} };
        return {};
      },
    });
    function render() {
      stateIndex = 0;
      return compiled.exports.default({
        game: { target: "sky", slug: "beneath-a-steel-sky" }, target: "sky",
        src: "/scummvm.html?exitTo=%2F%23library#sky", skipIntro: { slot: 0 },
        catalogArchiveUrl: "https://example.test/sky.zip",
      }).props.children.filter(Boolean);
    }
    render();
    for (const effect of effects.splice(0)) effect();
    await new Promise(setImmediate);

    const children = render();
    assert.equal(downloads, 1);
    const overlay = children.find(({ type }) => type === Overlay);
    assert.equal(overlay.props.hasBootFailed, true);
    assert.equal(overlay.props.bootStatusText, message);
    const controls = children.find(({ type }) => type === Controls);
    assert.equal(controls.props.showExitControl, true);
    await controls.props.onExit();
    const exitOverlay = render().find(({ type }) => type === Overlay);
    assert.equal(exitOverlay.props.bootStatusText, "Returning to the launcher…");
    assert.equal(exitOverlay.props.hasBootFailed, false);
    assert.deepEqual(navigations, mobile ? ["/#library"] : ["exit immersive mode", "/#library"]);
  });
}

function pendingArchivePlayer({ stalledNavigation = false, queryTelemetry = false, catalog = true, launchHash = "", exitTo,
  fetchShell = async () => ({ ok: true, text: async () => "<html><head></head><body></body></html>" }),
  agentSaveScope, storyMaps = {}, diagnosticsEnabled = true, exitImmersiveMode = () => {}, flushPlayHistory,
  skipIntro, touchMobile = false, visualViewport, virtualKeyboard, shellBottom = visualViewport?.height,
  realBoot = false, game = { target: "sky", slug: "sky", engineId: "sky" }, loadArchive, transferFiles = files => files,
  prepareDropboxLaunch, downloadDetails = { downloading: true, loaded: 12_400_000, total: 85_200_000 } } = {}) {
  const archive = Promise.withResolvers();
  const hooks = [];
  const messages = new Set();
  const timers = new Map();
  const deliveries = [];
  const navigations = [];
  const archiveOptions = [];
  const reports = [];
  const storyObservers = [];
  const playObservers = [];
  let cursor = 0;
  let dirty = false;
  let children = [];
  let layouts = [];
  let effects = [];
  let loadCount = 0;
  let confirmations = 0;
  let bootCompleted = false;
  let eventProcessor;
  function createFrameWindow() {
    return { focus() {}, postMessage() {}, location: { replace(href) {
      navigations.push(href);
      if (!stalledNavigation) frame.contentDocument.URL = href;
    } } };
  }
  const frame = {
    contentDocument: { URL: "about:blank", getElementById: () => null },
    contentWindow: createFrameWindow(),
    addEventListener() {}, removeEventListener() {}, focus() {},
  };
  const shellProperties = new Map();
  const shell = {
    querySelector() { return null; },
    getBoundingClientRect: () => ({ bottom: shellBottom }),
    style: {
      setProperty: (name, value) => shellProperties.set(name, value),
      removeProperty: (name) => shellProperties.delete(name),
    },
  };
  const window = {
    visualViewport,
    requestAnimationFrame(callback) { callback(); },
    innerHeight: visualViewport?.height,
    location: new URL(`https://example.test/sky/play${queryTelemetry ? "?telemetry=1" : ""}`),
    setTimeout(callback, delay) { const id = Symbol(); timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(name, handler) { if (name === "message") messages.add(handler); },
    removeEventListener(name, handler) { if (name === "message") messages.delete(handler); },
  };
  const exits = [];
  window.location.replace = href => exits.push(href);
  window.location.hash = launchHash;
  if (exitTo) window.location.searchParams.set("exitTo", exitTo);
  if (agentSaveScope) window.location.searchParams.set("agentSaveScope", agentSaveScope);
  function memo(factory, deps) {
    const index = cursor++;
    if (!hooks[index] || deps.some((dep, n) => !Object.is(dep, hooks[index].deps[n]))) {
      hooks[index] = { deps, value: factory() };
    }
    return hooks[index].value;
  }
  function effect(callback, deps, queue) {
    const index = cursor++;
    const previous = hooks[index];
    if (!previous || !deps || deps.some((dep, n) => !Object.is(dep, previous.deps[n]))) {
      const entry = { deps };
      hooks[index] = entry;
      queue.push(() => { previous?.cleanup?.(); entry.cleanup = callback(); });
    }
  }
  function Controls() {}
  function Overlay() {}
  const module = { exports: {} };
  const bootModule = { exports: {} };
  const archiveStartup = loadArchiveStartup(window, (receiver, files) => deliveries.push({ receiver, files: transferFiles(files) }));
  runInNewContext(code, {
    module, exports: module.exports, window, URL, URLSearchParams, AbortController,
    navigator: { virtualKeyboard }, HTMLElement: class {},
    fetch: fetchShell,
    require: function require(name) {
      if (name.endsWith("/archive-startup.mjs")) return archiveStartup;
      if (name === "./dropbox/bridge.mjs") return { dropboxEnabled: () => false, hasDropboxLaunchState: () => Boolean(prepareDropboxLaunch),
        prepareDropboxLaunch, reportDropboxSave() {} };
      if (name === "react") return {
        useState(initial) {
          const index = cursor++;
          hooks[index] ??= { value: typeof initial === "function" ? initial() : initial };
          return [hooks[index].value, (update) => {
            const value = typeof update === "function" ? update(hooks[index].value) : update;
            if (!Object.is(value, hooks[index].value)) { hooks[index].value = value; dirty = true; }
          }];
        },
        useRef: (current) => memo(() => ({ current }), []),
        useCallback: (callback, deps) => memo(() => callback, deps),
        useEffect: (callback, deps) => effect(callback, deps, effects),
        useLayoutEffect: (callback, deps) => effect(callback, deps, layouts),
      };
      if (name === "react/jsx-runtime") return nativeRequire(name);
      if (name === "react-dom") return { flushSync(callback) { callback(); render(); } };
      if (name.endsWith("/mobile-controls.mjs")) return mobileControls;
      if (name.endsWith("/voice-command.mjs")) return voiceCommands;
      if (name === "../lib/browser-sentry.mjs") return {
        withBrowserSentry: (callback) => diagnosticsEnabled && callback(require("@sentry/nextjs")),
      };
      if (name === "@sentry/nextjs") return {
        withScope(callback) {
          try { callback({ addEventProcessor: (processor) => { eventProcessor = processor; } }); }
          finally { eventProcessor = undefined; }
        },
        captureMessage(message, context) {
          const event = { message, request: { url: "https://example.test/play#zip=private" }, breadcrumbs: [{}], transaction: "/play", ...context };
          reports.push({ message, context: eventProcessor ? eventProcessor(event) : event });
        },
      };
      if (name === "./skip-intro-config.mjs") return skipIntroConfig;
      if (name === "./controller-device.mjs") return controllerDevice;
      if (name.endsWith("/immersive-mode.mjs")) return { isTouchMobileClient: () => touchMobile };
      if (name.endsWith("/game-menu.mjs")) return gameMenu;
      if (name.endsWith("/telemetry.mjs")) return telemetry;
      if (name.endsWith("/story-progress.mjs")) return { getStoryProgressRevision, observeStoryProgress: (_scope, frame, game) => {
        const observer = { frame, game, stopped: false };
        storyObservers.push(observer);
        return () => { observer.stopped = true; };
      } };
      if (name.endsWith("/play-history.mjs")) return { observePlayHistory: (_scope, version) => {
        const observer = { version, stopped: false };
        playObservers.push(observer);
        return () => { observer.stopped = true; return flushPlayHistory?.(); };
      } };
      if (name.endsWith("/game-progress/index.json")) return { games: storyMaps };
      if (name === "next/navigation") return { useRouter: () => ({ replace: href => exits.push(href) }) };
      if (name === "./game-loading-status.mjs") return { gameLoadingStatus, SAVE_LOADING_STATUS };
      if (name === "../game-loading-status.mjs") return { GAME_LOADING_STATUS };
      if (name === "./game-bucket.mjs") return { catalogGameCacheUrl: url => url, readCatalogGameArchive: (_url, options) => {
        archiveOptions.push(options);
        const { onProgress } = options;
        loadCount++;
        onProgress(13, downloadDetails);
        return loadArchive ? loadArchive(options.signal) : archive.promise;
      } };
      if (name.endsWith("/GamePlayerControls")) return Controls;
      if (name.endsWith("/GameBootOverlay")) return Overlay;
      if (name.endsWith("/useBootState")) {
        if (!realBoot) return { useBootState: ({ skipIntro }) => ({
          bootStatusText: GAME_LOADING_STATUS, hasBootCompleted: bootCompleted, hasBootFailed: false,
          showSkipIntroButton: Boolean(skipIntro),
        }) };
        runInNewContext(bootCode, { module: bootModule, exports: bootModule.exports, require, window });
        return bootModule.exports;
      }
      if (name.endsWith("/useImmersiveMode")) return { useImmersiveMode: () => ({
        isMobileViewport: touchMobile || Boolean(visualViewport), isTouchMobile: touchMobile, isLandscapeViewport: true,
        exitImmersiveMode,
      }) };
      if (name.endsWith("/useTouchClickMode")) return { useTouchClickActions: () => ({ unlockTouchControls() {} }) };
      if (name.endsWith("/useTouchCursorPad")) return { useTouchCursorPad: () => ({}) };
      if (name.endsWith("/game-launch-analytics.mjs")) return { createGameLaunchAnalytics: () => ({
        start() {}, fail() {}, confirm() { confirmations++; }, watchPlayTime() {},
      }) };
      if (name.endsWith("/startup-diagnostics.mjs")) return startupDiagnostics;
      if (name === "./recent-games") return { recordRecentGameTarget() {} };
        if (name === "./recent-game-storage.mjs") return { recordRecentGameStorage: async () => {} };
        if (name === "./game-zip-cache.mjs") return { trimCachedGameDownloads: async () => {} };
      return {};
    },
  });
  const props = {
    game, target: game.target, src: `/scummvm.html?localGame=1#${game.target}`,
    skipIntro,
    ...(catalog ? { catalogArchiveUrl: "https://example.test/sky.zip" } : { loadArchive: loadArchive ?? (() => archive.promise) }),
  };
  function render(beforeEffects) {
    let attempts = 0;
    do {
      assert.ok(attempts++ < 20, "component should settle");
      dirty = false;
      cursor = 0;
      const player = module.exports.default(props);
      player.props.ref.current = shell;
      children = player.props.children.filter(Boolean);
      const iframe = children.find(({ type }) => type === "iframe");
      if (iframe) iframe.props.ref.current = frame;
      if (attempts === 1) beforeEffects?.();
      for (const run of layouts.splice(0)) run();
      for (const run of effects.splice(0)) run();
    } while (dirty);
  }
  return {
    archive, archiveOptions, frame, deliveries, navigations, reports, timers, render, shellProperties, storyObservers, playObservers, exits,
    get children() { return children; },
    get loadCount() { return loadCount; },
    get confirmations() { return confirmations; },
    get controls() { return children.find(({ type }) => type === Controls).props; },
    get overlay() { return children.find(({ type }) => type === Overlay).props; },
    replaceFrameWindow() {
      frame.contentDocument.URL = "about:blank";
      frame.contentWindow = createFrameWindow();
    },
    setBootCompleted() { bootCompleted = true; render(); },
    ready(origin = window.location.origin, source = frame.contentWindow) {
      for (const handler of [...messages]) handler({ origin, source, data: { type: "scummweb:local-game-ready" } });
    },
    gameReady(href, filesystem) {
      for (const handler of [...messages]) handler({ origin: window.location.origin, source: frame.contentWindow,
        data: { type: "scummvm-ready", source: "scummweb", target: game.target, href, reason: "rendered-frame-detected", filesystem } });
    },
    gameplayStarted({ origin = window.location.origin, source = frame.contentWindow,
      href = frame.contentDocument.URL, target = "sky" } = {}) {
      for (const handler of [...messages]) handler({ origin, source,
        data: { type: "scummvm-gameplay-started", source: "scummweb", target, href } });
      render();
    },
    nativeIntro(available, { origin = window.location.origin, source = frame.contentWindow,
      href = frame.contentDocument.URL } = {}) {
      for (const handler of [...messages]) handler({ origin, source,
        data: { type: "scummvm-intro-availability", source: "scummweb", href, available } });
      render();
    },
    requestMenu(page, { origin = window.location.origin, source = frame.contentWindow } = {}) {
      for (const handler of [...messages]) handler({ origin, source,
        data: { type: "scummvm-open-game-menu", page } });
      render();
    },
    compatibilityWarning(message, { origin = window.location.origin, source = frame.contentWindow, href = frame.contentDocument.URL } = {}) {
      for (const handler of [...messages]) handler({ origin, source,
        data: { type: "scummweb:compatibility-warning", href, message } });
    },
    bootError({ origin = window.location.origin, source = frame.contentWindow, ...data } = {}) {
      for (const handler of [...messages]) handler({ origin, source, data: {
        type: "scummvm-boot-error", href: frame.contentDocument.URL, stage: "script-error",
        name: "SyntaxError", message: "Unexpected token", ...data,
      } });
    },
    saveSessionBusy(origin = window.location.origin, source = frame.contentWindow, reason = "edition") {
      for (const handler of [...messages]) handler({ origin, source, data: { type: "scummweb:save-session-busy", reason } });
    },
    genericError() {
      for (const handler of [...messages]) handler({ origin: window.location.origin, source: frame.contentWindow,
        data: { type: "scummweb:local-game-status", status: "error" } });
    },
    unmount() { for (const hook of hooks) hook?.cleanup?.(); },
  };
}

test("catalog and imported launches retain their Continue, Skip intro and explicit slot options", () => {
  const saveIntro = { strategy: "save-slot", slot: 3, saveFiles: ["SKY-VM.003"] };
  const bootIntro = { strategy: "boot-param", bootParam: 1 };
  for (const [catalog, launchHash, skipIntro, options, hash] of [
    [true, "#continue", saveIntro, "&continue=1&exitTo=%2F%23library", "#sky"],
    [false, "#continue", null, "&continue=1", "#sky"],
    [true, "#skip-intro", saveIntro, "&skipIntroTarget=sky&exitTo=%2F%23library", "#-x%203%20sky"],
    [true, "#skip-intro", bootIntro, "&exitTo=%2F%23library", "#-b%201%20sky"],
    [true, "#seed=3", saveIntro, "&skipIntroTarget=sky&exitTo=%2F%23library", "#-x%203%20sky"],
    [true, "#seed=4", saveIntro, "&exitTo=%2F%23library", "#sky"],
    [true, "#slot=0", saveIntro, "&exitTo=%2F%23library", "#-x%200%20sky"],
  ]) {
    const player = pendingArchivePlayer({ catalog, launchHash, skipIntro, exitTo: "/#library" });
    player.render();
    assert.equal(player.frame.contentDocument.URL,
      `https://example.test/scummvm.html?localGame=1${options}&catalogSaveTarget=sky&hostCompatibilityWarning=1&hostPlayer=1&dropbox=true${hash}`,
      `${catalog ? "catalog" : "imported"} ${launchHash}`);
    player.unmount();
  }
});

for (const catalog of [true, false]) {
  test(`Continue reopens the ${catalog ? "catalog" : "imported"} archive and restores an older autosave`, async () => {
    const resume = Promise.withResolvers();
    const originalFiles = [{ path: "sky.dnr", data: Uint8Array.of(10, 20) }];
    let loads = 0;
    const player = pendingArchivePlayer({ catalog, launchHash: "#continue", realBoot: true,
      loadArchive: () => ++loads === 1 ? Promise.resolve(originalFiles) : resume.promise,
      transferFiles: files => structuredClone(files, { transfer: files.map(({ data }) => data.buffer) }),
    });
    const identity = { target: "sky", engineId: "sky", gameId: "sky", extra: "", supported: true };
    const validSave = new Uint8Array(await readFile(new URL("../scummvm-shell/launcher/skip-intro/sky/SKY-VM.000", import.meta.url)));
    const checkpoints = new Map([1, 2].map(slot => [`/saves/.scummweb-autosave.${slot}`, encodeAutosave({
      ...identity, slot, savedAt: slot,
      files: [{ name: `SKY-VM.00${slot}`, data: slot === 1 ? validSave : Uint8Array.of(0) }],
    })]));
    const fs = { mkdir() {}, readFile: path => checkpoints.get(path),
      writeFile: (path, data) => checkpoints.set(path, data), unlink: path => checkpoints.delete(path) };
    function restoreCheckpoint() {
      const { searchParams } = new URL(player.frame.contentDocument.URL);
      return installRotatingAutosaves(player.frame.contentWindow, fs, "/saves", searchParams).startup(identity);
    }

    player.render(); player.ready();
    await new Promise(setImmediate); player.render();
    const firstWindow = player.frame.contentWindow;
    assert.equal(player.deliveries[0].receiver, firstWindow);
    assert.equal(originalFiles[0].data.byteLength, 0, "the first handoff detaches the original file bytes");
    assert.equal(restoreCheckpoint(), 2);
    assert.equal(checkpoints.get("/tmp/scummweb-intro/SKY-VM.002")[0], 0, "the newer save has invalid native bytes");
    assert.equal(firstWindow.__scummwebStartupAutosave, ".scummweb-autosave.2");
    player.bootError({ stage: "runtime-abort" });
    player.gameReady(player.frame.contentDocument.URL);
    assert.equal(player.confirmations, 0, "the rejected frame's late ready message is ignored");

    player.replaceFrameWindow(); player.render();
    const retryUrl = new URL(player.frame.contentDocument.URL);
    assert.equal(retryUrl.searchParams.get("continue"), "1");
    assert.equal(retryUrl.searchParams.get("excludeAutosaves"), ".scummweb-autosave.2");
    player.ready(undefined, firstWindow);
    player.ready();
    resume.resolve([{ path: "sky.dnr", data: Uint8Array.of(10, 20) }]);
    await new Promise(setImmediate); player.render();
    assert.equal(player.deliveries.length, 2);
    assert.equal(loads, 2);
    assert.equal(player.deliveries[1].receiver, player.frame.contentWindow);
    assert.deepEqual(player.deliveries[1].files, [{ path: "sky.dnr", data: Uint8Array.of(10, 20) }]);
    assert.equal(restoreCheckpoint(), 1);
    assert.deepEqual(checkpoints.get("/tmp/scummweb-intro/SKY-VM.001"), validSave);
    player.gameReady(retryUrl.href); player.render();
    assert.equal(player.overlay.showBootOverlay, false);
    player.unmount();
  });
}

test("graphics loss during startup stops the watchdog and offers a fresh launch", async () => {
  const player = pendingArchivePlayer({ realBoot: true });
  player.render();
  player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
  await new Promise(setImmediate);
  player.render();
  assert.ok([...player.timers.values()].some(({ delay }) => delay === 120_000));

  const loseGraphics = (data = {}) => player.bootError({ type: "scummvm-graphics-lost", ...data });
  loseGraphics({ origin: "https://other.test" });
  loseGraphics({ source: {} });
  loseGraphics({ href: "/scummvm.html#another-game" });
  player.render();
  assert.equal(player.overlay.graphicsRecovery, null);

  loseGraphics();
  loseGraphics();
  player.gameReady(player.frame.contentDocument.URL);
  player.render();
  assert.equal(player.overlay.graphicsRecovery, "lost");
  assert.equal(player.overlay.hasBootFailed, true);
  assert.equal(player.confirmations, 0);
  assert.equal(player.reports.length, 1);
  assert.equal(player.reports[0].context.tags.startup_stage, "webgl-context-lost");
  assert.equal([...player.timers.values()].some(({ delay }) => delay === 120_000), false);

  const flush = Promise.withResolvers();
  player.frame.contentWindow.__scummwebFlushSaveStorage = () => flush.promise;
  const restart = player.overlay.onRestart();
  player.render();
  assert.equal(player.overlay.graphicsRecovery, "restarting");
  assert.equal(player.loadCount, 1);
  flush.resolve();
  await restart;
  assert.equal(player.overlay.graphicsRecovery, null);
  assert.equal(player.loadCount, 2);
  player.unmount();
});

test("graphics loss during play reopens the recovery overlay without a startup error", () => {
  const player = pendingArchivePlayer({ realBoot: true });
  player.render();
  player.gameReady(player.frame.contentDocument.URL);
  player.render();
  assert.equal(player.overlay.showBootOverlay, false);

  player.bootError({ type: "scummvm-graphics-lost" });
  player.render();
  assert.equal(player.overlay.graphicsRecovery, "lost");
  assert.equal(player.overlay.showBootOverlay, true);
  assert.equal(player.children.find(({ type }) => type === "iframe").props.inert, true);
  assert.equal(player.reports.length, 0);
  player.unmount();
});

test("personal play history starts after a confirmed frame and pauses for the shared menu", async () => {
  const player = pendingArchivePlayer();
  player.render();
  assert.equal(player.playObservers.length, 0);
  player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
  await new Promise(setImmediate);
  player.render();
  assert.equal(player.playObservers.length, 0);
  player.gameReady(player.frame.contentDocument.URL);
  player.setBootCompleted();
  assert.equal(player.playObservers.length, 1);
  assert.equal(player.playObservers[0].version, "catalog:sky");
  player.controls.onOpenMenu(); player.render();
  assert.equal(player.playObservers[0].stopped, true);
  player.controls.onCloseMenu(); player.render();
  assert.equal(player.playObservers.length, 2);
  player.unmount();
  assert.equal(player.playObservers[1].stopped, true);
});

test("isolated agent saves never change personal play history", async () => {
  const player = pendingArchivePlayer({ agentSaveScope: "qa" });
  player.render();
  player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
  await new Promise(setImmediate);
  player.render();
  player.gameReady(player.frame.contentDocument.URL);
  player.setBootCompleted();
  assert.equal(player.playObservers.length, 0);
  player.unmount();
});

test("mobile mouse play tracks the visible height and releases it during zoom", () => {
  const viewport = Object.assign(new EventTarget(), { height: 390, scale: 1 });
  const player = pendingArchivePlayer({ visualViewport: viewport });
  const visibleHeight = () => player.shellProperties.get("--game-visible-height");
  player.render();
  assert.equal(visibleHeight(), "390px");

  viewport.height = 320;
  viewport.dispatchEvent(new Event("resize"));
  assert.equal(visibleHeight(), "320px");

  viewport.scale = 2;
  viewport.dispatchEvent(new Event("resize"));
  assert.equal(visibleHeight(), undefined);

  viewport.scale = 1;
  viewport.dispatchEvent(new Event("resize"));
  assert.equal(visibleHeight(), "320px");
  player.unmount();
  viewport.dispatchEvent(new Event("resize"));
  assert.equal(visibleHeight(), undefined);
});

test("Zork overlays its command field without resizing the game and follows native keyboard dismissal", () => {
  const viewport = Object.assign(new EventTarget(), { height: 390, offsetTop: 0, scale: 1 });
  const game = { engineId: "glk", gameId: "zork1", target: "zork1" };
  const player = pendingArchivePlayer({ game, visualViewport: viewport, shellBottom: 420 });
  const form = () => player.children.find(({ type }) => type === "form");
  const inset = () => player.shellProperties.get("--game-command-inset");
  player.render();
  player.setBootCompleted();
  let blurred = false;
  form().props.children.props.ref.current = { focus() {}, blur() { blurred = true; } };
  keyboardAction(player).props.onClick();
  assert.equal(form().props.hidden, false);
  assert.equal(inset(), "30px");

  viewport.height = 185;
  viewport.dispatchEvent(new Event("resize"));
  assert.equal(inset(), "235px");
  assert.equal(player.shellProperties.has("--game-visible-height"), false);

  viewport.offsetTop = 25;
  viewport.dispatchEvent(new Event("scroll"));
  assert.equal(inset(), "210px");

  Object.assign(viewport, { height: 390, offsetTop: 0 });
  viewport.dispatchEvent(new Event("resize"));
  player.render();
  assert.equal(blurred, true);
  assert.equal(form().props.hidden, true);
  assert.equal(inset(), undefined);
  assert.ok(player.controls.touchActions);
  player.unmount();
});

test("a fullscreen command field follows keyboard geometry without switching viewport modes during dismissal", () => {
  const viewport = Object.assign(new EventTarget(), { height: 390, offsetTop: 0, scale: 1 });
  const keyboard = Object.assign(new EventTarget(), { overlaysContent: false, boundingRect: { top: 0, height: 0 } });
  const game = { engineId: "glk", gameId: "zork1", target: "zork1" };
  const player = pendingArchivePlayer({ game, visualViewport: viewport, virtualKeyboard: keyboard });
  const form = () => player.children.find(({ type }) => type === "form");
  const showKeyboard = () => {
    keyboard.boundingRect = { top: 145, height: 245 };
    keyboard.dispatchEvent(new Event("geometrychange"));
  };
  const hideKeyboard = () => {
    keyboard.boundingRect = { top: 0, height: 0 };
    keyboard.dispatchEvent(new Event("geometrychange"));
  };
  player.render();
  assert.equal(keyboard.overlaysContent, true);
  player.setBootCompleted();
  keyboardAction(player).props.onClick();

  showKeyboard();
  assert.equal(player.shellProperties.get("--game-command-inset"), "245px");

  hideKeyboard();
  player.render();
  assert.equal(form().props.hidden, true);
  assert.equal(keyboard.overlaysContent, true);
  assert.equal(player.shellProperties.has("--game-command-inset"), false);

  keyboardAction(player).props.onClick();
  showKeyboard();
  // Submitting a command can blur the field before Android hides the keyboard.
  form().props.children.props.onBlur();
  player.render();
  assert.equal(form().props.hidden, true);
  assert.equal(keyboard.overlaysContent, true);
  hideKeyboard();
  assert.equal(player.shellProperties.has("--game-command-inset"), false);
  player.unmount();
  assert.equal(keyboard.overlaysContent, false);
});

test("Skip intro stays available through the intro and ends on the active game's native signal", () => {
  const player = pendingArchivePlayer({
    skipIntro: { strategy: "boot-param", bootParam: 1, durationMinutes: 0.5 },
    visualViewport: Object.assign(new EventTarget(), { height: 390, scale: 1 }),
  });
  player.render();
  assert.equal(player.controls.showSkipIntroAction, false);
  player.setBootCompleted();
  assert.equal(player.controls.showSkipIntroAction, true);
  assert.equal(player.controls.showTouchClickButtons, false);
  assert.equal([...player.timers.values()].some(({ delay }) => delay === 30_000), false);
  player.gameplayStarted({ source: {} });
  player.gameplayStarted({ origin: "https://elsewhere.test" });
  player.gameplayStarted({ target: "other" });
  player.gameplayStarted({ href: "/scummvm.html?old=1#sky" });
  assert.equal(player.controls.showSkipIntroAction, true);
  player.gameplayStarted();
  assert.equal(player.controls.showSkipIntroAction, false);
  assert.equal(player.controls.showTouchClickButtons, true);
  player.unmount();
});

for (const catalog of [false, true]) test(`${catalog ? "Unseeded catalog" : "Imported"} games skip in place only while the active native frame offers the action`, () => {
  const player = pendingArchivePlayer({ catalog });
  player.render();
  player.nativeIntro(true);
  assert.equal(player.controls.showSkipIntroAction, false);
  player.setBootCompleted();
  assert.equal(player.controls.showSkipIntroAction, true);

  const href = player.frame.contentDocument.URL;
  let requests = 0;
  player.frame.contentWindow.__scummwebRequestIntroSkip = () => { requests++; return true; };
  player.controls.onSkipIntro();
  player.render();
  assert.equal(requests, 1);
  assert.equal(player.frame.contentDocument.URL, href);

  player.nativeIntro(false, { source: {} });
  player.nativeIntro(false, { origin: "https://elsewhere.test" });
  player.nativeIntro(false, { href: "/scummvm.html?old=1#sky" });
  assert.equal(player.controls.showSkipIntroAction, true);
  player.nativeIntro(false);
  assert.equal(player.controls.showSkipIntroAction, false);
  player.unmount();
});

test("Skip intro hides gameplay controls in the first render of the restart", async () => {
  const player = pendingArchivePlayer({
    realBoot: true,
    visualViewport: Object.assign(new EventTarget(), { height: 390, scale: 1 }),
    skipIntro: { strategy: "boot-param", bootParam: 1, durationMinutes: 0.5 },
  });
  player.render();
  player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
  await new Promise(setImmediate);
  player.render();
  const firstFrame = player.frame.contentDocument.URL;
  player.gameReady(firstFrame);
  player.render();
  assert.equal(player.overlay.showBootOverlay, false);
  assert.equal(player.controls.showSkipIntroAction, true);
  assert.equal(player.controls.showTouchClickButtons, false);

  player.controls.onSkipIntro();
  player.render(() => {
    assert.equal(player.overlay.showBootOverlay, true);
    assert.equal(player.controls.showTouchClickButtons, false);
  });
  player.gameReady(firstFrame);
  player.render();
  assert.equal(player.controls.showTouchClickButtons, false);
  player.unmount();
});

test("shell startup polling preserves errors and waits for acknowledged readiness before revealing controls", async () => {
  const player = pendingArchivePlayer({
    realBoot: true,
    skipIntro: { strategy: "boot-param", bootParam: 1 },
  });
  const poll = (delay) => {
    const entry = [...player.timers].find(([, timer]) => timer.delay === delay);
    assert.ok(entry, `expected a pending ${delay} ms timer`);
    const [id, timer] = entry;
    player.timers.delete(id);
    timer.callback();
    player.render();
  };
  player.render();
  player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
  await new Promise(setImmediate);
  player.render();

  player.frame.contentWindow.__scummwebReadyState = { state: "launch-detected" };
  poll(120);
  assert.equal(player.overlay.showBootOverlay, true);
  assert.equal(player.controls.showSkipIntroAction, false);
  assert.equal(player.controls.showGameMenuButton, false);

  const status = { textContent: "Exception thrown ⚡️", classList: { contains: () => false } };
  player.frame.contentDocument.getElementById = (id) => id === "status" ? status : null;
  poll(120);
  assert.equal(player.overlay.hasBootFailed, true);
  assert.equal(player.overlay.bootStatusText, "Exception thrown");

  player.gameReady(player.frame.contentDocument.URL);
  player.render();
  assert.equal(player.overlay.showBootOverlay, false);
  assert.equal(player.controls.showSkipIntroAction, true);
  assert.equal(player.controls.showGameMenuButton, false);
  assert.equal([...player.timers.values()].some(({ delay }) => delay === 120), false);
  poll(2500);
  assert.equal(player.controls.showGameMenuButton, true);
  player.unmount();
});

test("Nippon Safes keeps L/R available for its native intro choice", async () => {
  const library = JSON.parse(await readFile(new URL("../scummvm-shell/games.json", import.meta.url), "utf8"));
  const overrides = JSON.parse(await readFile(new URL("../launcher-game-overrides.json", import.meta.url), "utf8"));
  const game = library.games.find(({ target }) => target === "nippon-amiga");
  assert.equal(game.skipIntro, undefined);
  assert.equal(overrides.byTarget[game.target]?.skipIntro, undefined, "rebuilds preserve the native intro choice");

  const player = pendingArchivePlayer({
    game,
    skipIntro: skipIntroConfig.normalizeSkipIntroConfig(game.skipIntro),
    visualViewport: Object.assign(new EventTarget(), { height: 390, scale: 1 }),
  });
  player.render();
  assert.equal(player.controls.showTouchClickButtons, false, "controls wait for startup");
  player.setBootCompleted();
  assert.equal(player.controls.showSkipIntroAction, false);
  assert.equal(player.controls.showTouchClickButtons, true, "both intro choices are usable before gameplay starts");
  player.unmount();
});

test("native Load Game opens the load drawer only from the ready active frame", async () => {
  const player = pendingArchivePlayer();
  player.render();
  player.requestMenu("load");
  assert.equal(player.controls.gameMenuOpen, false);
  player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
  await new Promise(setImmediate);
  player.render();
  player.gameReady(player.frame.contentDocument.URL);
  player.setBootCompleted();
  player.requestMenu("load", { source: {} });
  player.requestMenu("load", { origin: "https://untrusted.test" });
  assert.equal(player.controls.gameMenuOpen, false);
  player.requestMenu("load");
  assert.equal(player.controls.gameMenuOpen, true);
  assert.equal(player.controls.gameMenuPage, "load");
  player.controls.onOpenMenu();
  player.render();
  assert.equal(player.controls.gameMenuPage, "menu", "the toolbar still opens the normal menu");
  player.unmount();
});

test("checkpoint-only Curse demo offers only an advertised native skip", async () => {
  const library = JSON.parse(await readFile(new URL("../scummvm-shell/games.json", import.meta.url), "utf8"));
  const game = library.games.find(({ target }) => target === "comi-demo");
  const skipIntro = skipIntroConfig.normalizeSkipIntroConfig(game.skipIntro);
  assert.equal(skipIntro.strategy, "save-slot", "the explicit seed remains available");

  const player = pendingArchivePlayer({ skipIntro, catalog: true });
  player.render();
  player.setBootCompleted();
  assert.equal(player.controls.showSkipIntroAction, false, "checkpoint alone does not offer a skip");
  player.nativeIntro(true);
  assert.equal(player.controls.showSkipIntroAction, true, "native availability exposes the action");
  const href = player.frame.contentDocument.URL;
  let requests = 0;
  player.frame.contentWindow.__scummwebRequestIntroSkip = () => { requests++; return true; };
  player.controls.onSkipIntro();
  player.render();
  assert.equal(requests, 1);
  assert.equal(player.frame.contentDocument.URL, href, "native skip does not load the checkpoint");
  player.nativeIntro(false);
  assert.equal(player.controls.showSkipIntroAction, false);
  player.unmount();
});

test("only reports the first recognized startup error from the current player frame", () => {
  const player = pendingArchivePlayer();
  player.render();
  player.bootError({ origin: "https://untrusted.test" });
  player.bootError({ source: {} });
  player.bootError({ href: "/scummvm.html?old=1#sky" });
  player.bootError({ stage: "unknown" });
  assert.equal(player.reports.length, 0);
  player.bootError({ message: "Failed to load https://example.test/scummvm.js?token=secret" });
  player.bootError({ stage: "runtime-abort" });
  assert.equal(player.reports.length, 1);
  const [{ message, context }] = player.reports;
  assert.match(message, /Player JavaScript error/);
  assert.equal(context.tags.startup_stage, "script-error");
  assert.equal(context.tags.game_slug, "sky");
  assert.equal(context.contexts.scummvm.error_name, "SyntaxError");
  assert.equal(context.contexts.scummvm.detail, "Failed to load [url]");
  player.unmount();
});

test("an imported game's startup report omits its identity and error text", () => {
  const player = pendingArchivePlayer({ catalog: false });
  player.render();
  player.bootError({ message: "Failed to open private-file.zip" });
  const [{ context }] = player.reports;
  assert.equal(context.tags.game_source, "local");
  assert.equal(context.tags.game_slug, undefined);
  assert.equal(context.contexts.scummvm.engine, undefined);
  assert.equal(context.contexts.scummvm.detail, undefined);
  assert.equal(context.request, undefined);
  assert.equal(context.breadcrumbs, undefined);
  assert.equal(context.transaction, undefined);
  player.unmount();
});

test("filesystem failure reports separate save storage, retry, and archive progress", () => {
  const player = pendingArchivePlayer();
  player.render();
  player.archiveOptions[0].onProgress(100, { loaded: 1024 });
  player.bootError({ stage: "filesystem", name: "UnknownError", filesystem: {
    step: "save-open",
    openAttempts: [
      { durationMs: 8, errorName: "UnknownError", path: "private-file" },
      { durationMs: 12, errorName: "private-file.zip" },
      { durationMs: 40 },
    ],
    rawUrl: "https://private.example",
  } });
  const { filesystem_startup: filesystem } = player.reports[0].context.contexts;
  assert.deepEqual(JSON.parse(JSON.stringify(filesystem)), {
    step: "save-open",
    open_attempts: 2, first_open_ms: 8, first_open_error_name: "UnknownError",
    retry_open_ms: 12, retry_open_error_name: "OtherError",
    archive_delivery: "downloaded", archive_prepared: false, archive_transferred: false,
  });
  player.unmount();
});

test("a database open recovery reports once after the first frame when browser diagnostics are enabled", async () => {
  const filesystem = {
    step: "save-open", openAttempts: [{ durationMs: 8, errorName: "UnknownError" }, { durationMs: 12 }],
  };
  for (const diagnosticsEnabled of [false, true]) {
    const player = pendingArchivePlayer({ diagnosticsEnabled });
    player.render();
    player.ready();
    player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
    await new Promise(setImmediate);
    player.render();
    assert.equal(player.reports.length, 0);
    player.gameReady(player.frame.contentDocument.URL, filesystem);
    player.gameReady(player.frame.contentDocument.URL, filesystem);
    if (diagnosticsEnabled) {
      assert.equal(player.reports.length, 1);
      const { context } = player.reports[0];
      assert.equal(context.level, "info");
      assert.equal(context.tags.startup_stage, "save-open-recovered");
      assert.equal(context.contexts.filesystem_startup.archive_prepared, true);
      assert.equal(context.contexts.filesystem_startup.archive_transferred, true);
    } else {
      assert.equal(player.reports.length, 0);
    }
    player.unmount();
  }
});

test("a runtime failure after the first game frame is not a startup error", () => {
  const player = pendingArchivePlayer();
  player.render();
  player.gameReady(player.frame.contentDocument.URL);
  player.bootError();
  assert.equal(player.reports.length, 0);
  player.unmount();
});

test("the play route forwards telemetry only for the opted-in game frame", () => {
  for (const telemetry of [false, true]) {
    const player = pendingArchivePlayer({ queryTelemetry: telemetry });
    player.render();
    const frame = new URL(player.frame.contentDocument.URL);
    assert.equal(frame.searchParams.get("telemetry"), telemetry ? "1" : null);
    assert.equal(frame.searchParams.get("localGame"), "1");
    assert.equal(frame.hash, "#sky");
    player.unmount();
  }
});

test("ordinary mapped games record story progress after readiness, separately from agent play", () => {
  for (const [catalog, agentSaveScope] of [[true], [false], [true, "a".repeat(64)]]) {
    const player = pendingArchivePlayer({
      catalog, agentSaveScope,
      game: { target: "sky", slug: "sky", recentGameId: "source:copy" },
      storyMaps: { sky: { revision: "map-revision", edition_specific: true } },
    });
    player.render();
    const frame = new URL(player.frame.contentDocument.URL);
    assert.equal(frame.searchParams.get("telemetry"), agentSaveScope ? null : "1");
    assert.equal(player.storyObservers.length, 0);
    player.gameReady(frame.href);
    player.render();
    if (agentSaveScope) assert.equal(player.storyObservers.length, 0);
    else {
      assert.equal(player.storyObservers.length, 1);
      assert.equal(player.storyObservers[0].frame, player.frame);
      assert.equal(player.storyObservers[0].game.version, catalog ? "catalog:sky" : "source:copy");
    }
    player.unmount();
    if (!agentSaveScope) assert.equal(player.storyObservers[0].stopped, true);
  }
});

test("catalog and imported launches retain distinct compatibility warnings from the active frame", () => {
  for (const catalog of [true, false]) {
    const player = pendingArchivePlayer({ catalog });
    player.render();
    assert.equal(new URL(player.frame.contentDocument.URL).searchParams.get("hostCompatibilityWarning"), "1");
    assert.equal(new URL(player.frame.contentDocument.URL).searchParams.get("dropbox"), "true",
      "a plain player route enables the shell's rotating save checkpoints");
    assert.equal(player.controls.compatibilityWarnings.length, 0);
    player.compatibilityWarning("Other origin", { origin: "https://untrusted.test" });
    player.compatibilityWarning("Other frame", { source: {} });
    player.compatibilityWarning("Previous launch", { href: "/scummvm.html#old" });
    player.compatibilityWarning(" ");
    player.compatibilityWarning("Testing edition");
    player.compatibilityWarning("Testing edition");
    player.compatibilityWarning("Experimental add-on");
    player.render();
    assert.deepEqual([...player.controls.compatibilityWarnings], ["Testing edition", "Experimental add-on"]);
    assert.equal(player.overlay.hasBootFailed, false);
    assert.equal(player.reports.length, 0);
    player.unmount();
  }
});

test("save-lock contention returns to the launcher only for the active player frame", async () => {
  const player = pendingArchivePlayer();
  player.render();
  player.saveSessionBusy("https://untrusted.test");
  player.saveSessionBusy("https://example.test", {});
  player.render();
  assert.equal(player.overlay.hasBootFailed, false);
  assert.deepEqual(player.exits, []);
  player.saveSessionBusy();
  await new Promise(setImmediate);
  player.render();
  assert.equal(player.overlay.bootStatusText, "Returning to the launcher…");
  assert.equal(player.overlay.hasBootFailed, false);
  assert.deepEqual(player.exits, ["/"]);
  player.unmount();
});

async function checkDreamWebExit(touchMobile) {
  const player = pendingArchivePlayer({ touchMobile, game: { target: "dreamweb-cd", slug: "dreamweb", engineId: "dreamweb" } });
  player.render();
  player.setBootCompleted();
  const checkpoint = Promise.withResolvers();
  const flush = Promise.withResolvers();
  const saves = [];
  player.frame.contentWindow.scummwebPlayerControls = {
    setSettings(settings) {
      assert.equal(settings.volume, 0);
      assert.notEqual(player.overlay.bootStatusText, "Exiting game…");
      saves.push("mute");
    },
    saveOnExit() {
      assert.equal(player.overlay.bootStatusText, "Exiting game…");
      saves.push("autosave");
      return checkpoint.promise;
    },
  };
  player.frame.contentWindow.__scummwebFlushSaveStorage = () => {
    saves.push("flush");
    return flush.promise;
  };
  const exit = player.controls.onExit();
  await new Promise(setImmediate);
  assert.ok(player.children.some(({ type }) => type === "iframe"));
  assert.equal(player.overlay.showBootOverlay, true);
  assert.equal(player.overlay.bootStatusText, "Exiting game…");
  assert.equal(player.overlay.archiveBytes, undefined);
  assert.deepEqual(player.exits, []);
  assert.deepEqual(saves, ["mute", "autosave"]);
  checkpoint.resolve(true);
  await new Promise(setImmediate);
  assert.deepEqual(saves, ["mute", "autosave", "flush"]);
  assert.deepEqual(player.exits, []);
  flush.resolve();
  await exit;
  player.render();
  assert.ok(player.children.some(({ type }) => type === "iframe"), "only the document navigation should unload the frame");
  assert.equal(player.overlay.showBootOverlay, true);
  assert.equal(player.overlay.bootStatusText, "Returning to the launcher…");
  assert.deepEqual(player.exits, ["/"]);
  player.unmount();
}

for (const touchMobile of [false, true]) {
  test(`DreamWeb exit captures and flushes a checkpoint on ${touchMobile ? "mobile" : "desktop"}`,
    () => checkDreamWebExit(touchMobile));
}

test("exiting during startup skips the checkpoint", async () => {
  const player = pendingArchivePlayer();
  player.render();
  let captures = 0;
  player.frame.contentWindow.scummwebPlayerControls = { saveOnExit() { captures++; } };
  await player.controls.onExit();
  assert.equal(captures, 0);
  assert.deepEqual(player.exits, ["/"]);
  player.unmount();
});

test("an imported game's client-side exit releases its frame before returning to the launcher", async () => {
  const player = pendingArchivePlayer({ catalog: false });
  player.render();
  assert.ok(player.children.some(({ type }) => type === "iframe"));
  await player.controls.onExit();
  assert.equal(player.children.some(({ type }) => type === "iframe"), false);
  assert.deepEqual(player.exits, ["/"]);
  assert.equal(player.overlay.bootStatusText, "Returning to the launcher…");
  player.unmount();
});

test("a stalled fullscreen transition and play-history flush cannot trap the player on the exit screen", async () => {
  const pending = new Promise(() => {});
  const player = pendingArchivePlayer({ exitImmersiveMode: () => pending, flushPlayHistory: () => pending });
  player.render();
  player.setBootCompleted();
  player.gameReady(player.frame.contentDocument.URL);
  player.render();
  assert.equal(player.playObservers.length, 1);
  const save = [];
  player.frame.contentWindow.__scummwebFlushSaveStorage = async () => { save.push("flush"); };
  const exit = player.controls.onExit();
  assert.deepEqual(save, []);
  [...player.timers.values()].find(({ delay }) => delay === 1500).callback();
  await new Promise(setImmediate);
  assert.deepEqual(save, ["flush"]);
  assert.deepEqual(player.exits, []);
  [...player.timers.values()].find(({ delay }) => delay === 1500).callback();
  await exit;
  assert.deepEqual(player.exits, ["/"]);
  player.render();
  assert.equal(player.overlay.bootStatusText, "Returning to the launcher…");
  player.unmount();
});

for (const [step, failure, operation, timeout] of [
  ["checkpoint", "stalls", () => new Promise(() => {}), 6000],
  ["checkpoint", "reports failure", async () => false],
  ["save flush", "stalls", () => new Promise(() => {}), 5000],
  ["save flush", "rejects", async () => { throw new Error("Storage unavailable"); }],
]) {
  test(`exit returns to the launcher when the ${step} ${failure}`, async () => {
    const player = pendingArchivePlayer();
    player.render();
    player.setBootCompleted();
    let flushes = 0;
    if (step === "checkpoint") player.frame.contentWindow.scummwebPlayerControls = { saveOnExit: operation };
    player.frame.contentWindow.__scummwebFlushSaveStorage = () => {
      flushes++;
      return step === "save flush" ? operation() : Promise.resolve();
    };
    const exit = player.controls.onExit();
    if (timeout) {
      await new Promise(setImmediate);
      assert.deepEqual(player.exits, []);
      [...player.timers.values()].find(({ delay }) => delay === timeout).callback();
    }
    await exit;
    player.render();
    assert.equal(flushes, 1);
    assert.deepEqual(player.exits, ["/"]);
    assert.equal(player.overlay.bootStatusText, "Returning to the launcher…");
    assert.equal(player.children.some(({ type }) => type === "dialog"), false);
    player.unmount();
  });
}

test("a slow archive keeps the fallback frame identity through the first-frame message", async () => {
  const player = pendingArchivePlayer({ stalledNavigation: true });
  player.render();
  await [...player.timers.values()].find(({ delay }) => delay === 8000).callback();
  player.render();
  player.ready();
  player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
  await new Promise(setImmediate);
  player.render();
  assert.equal(player.deliveries.length, 1);
  player.gameReady("/scummvm.html?localGame=1&catalogSaveTarget=sky&hostCompatibilityWarning=1&hostPlayer=1&dropbox=true&launchRetry=inline#sky");
  assert.equal(player.confirmations, 1, "the parent accepts the actual fallback frame's ready message");
  player.unmount();
});

test("finishing archive preparation cannot interrupt an in-flight shell recovery", async () => {
  const shell = Promise.withResolvers();
  let fallbackSignal;
  const player = pendingArchivePlayer({ stalledNavigation: true, fetchShell: (_url, { signal }) => {
    fallbackSignal = signal;
    return shell.promise;
  } });
  player.render();
  const recovery = [...player.timers.values()].find(({ delay }) => delay === 8000).callback();
  player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
  await new Promise(setImmediate);
  player.render();

  assert.equal(fallbackSignal.aborted, false);
  assert.equal(player.navigations.length, 1);
  shell.resolve({ ok: true, text: async () => "<html><head></head><body></body></html>" });
  await recovery;
  player.render();
  assert.match(player.children.find(({ type }) => type === "iframe").props.srcDoc, /launchRetry=inline/);
  player.ready();
  assert.equal(player.deliveries.length, 1);
  player.gameReady("/scummvm.html?localGame=1&catalogSaveTarget=sky&hostCompatibilityWarning=1&hostPlayer=1&dropbox=true&launchRetry=inline#sky");
  assert.equal(player.confirmations, 1);
  player.unmount();
});

test("a late Sword25 first frame recovers the startup timeout without hiding other failures", async () => {
  for (const failure of ["timeout", "runtime"]) {
    const player = pendingArchivePlayer({ realBoot: true,
      game: { target: "sword25", slug: "broken-sword-2-5-the-return-of-the-templars", engineId: "sword25" },
    });
    player.render(); player.ready();
    player.archive.resolve([{ path: "data.b25c", data: Uint8Array.of(1) }]);
    await new Promise(setImmediate); player.render();
    if (failure === "timeout") [...player.timers.values()].find(({ delay }) => delay === 120_000).callback();
    else player.genericError();
    player.render();
    assert.equal(player.overlay.hasBootFailed, true);
    assert.equal(player.children.some(({ type }) => type === "iframe"), failure === "timeout",
      "only a recoverable watchdog error keeps the actual runtime frame mounted");
    player.gameReady("/wrong-frame"); player.render();
    assert.equal(player.overlay.hasBootFailed, true, "unrelated readiness cannot clear a failure");
    player.gameReady(player.frame.contentDocument.URL); player.render();
    assert.equal(player.overlay.hasBootFailed, failure !== "timeout");
    if (failure === "timeout") assert.equal(player.overlay.showBootOverlay, false, "the actual game is usable after slow startup");
    player.unmount();
  }
});

test("a queued startup watchdog cannot fail a game after its accepted first frame", async () => {
  const player = pendingArchivePlayer({ realBoot: true });
  player.render(); player.ready();
  player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
  await new Promise(setImmediate); player.render();
  const watchdog = [...player.timers.values()].find(({ delay }) => delay === 120_000).callback;
  player.gameReady(player.frame.contentDocument.URL); player.render();
  watchdog(); player.render();
  assert.equal(player.overlay.hasBootFailed, false);
  assert.equal(player.overlay.showBootOverlay, false);
  player.unmount();
});

test("a startup timeout keeps prepared files available for a late runtime receiver", async () => {
  const player = pendingArchivePlayer();
  player.render();
  player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
  await new Promise(setImmediate); player.render();
  player.frame.contentWindow.performance = { getEntriesByName: (name) => name === "scummweb:wasm-ready" ? [{}] : [] };
  [...player.timers.values()].find(({ delay }) => delay === 120_000).callback();
  assert.equal(player.reports[0].context.tags.startup_waiting_for, "filesystem-before-handoff");
  player.render(); player.ready(); player.render();
  assert.equal(player.deliveries.length, 1, "late startup must not lose the selected game files");
  player.ready();
  assert.equal(player.deliveries.length, 1, "recovery preserves one handoff");
  player.unmount();
});

test("direct Continue downloads the game while saves sync and starts ScummVM afterwards", async () => {
  const saves = Promise.withResolvers();
  const player = pendingArchivePlayer({ launchHash: "#continue", prepareDropboxLaunch: () => saves.promise });
  player.render();
  assert.equal(player.overlay.bootStatusText, "Syncing saves…");
  assert.equal(player.loadCount, 1, "the download starts during the save check");
  assert.equal(player.children.some(({ type }) => type === "iframe"), false, "ScummVM waits for the saves");
  saves.resolve();
  await new Promise(setImmediate); player.render();
  assert.ok(player.children.some(({ type }) => type === "iframe"));
  assert.equal(player.overlay.bootStatusText, "Downloading game… 12.4 of 85.2 MB");
  assert.equal(player.loadCount, 1);
  player.unmount();
});

for (const runtimeFirst of [true, false]) {
  test(`parallel launch hands off exactly once when ${runtimeFirst ? "runtime" : "archive"} is ready first`, async () => {
    const player = pendingArchivePlayer();
    player.render();
    assert.ok(player.children.some(({ type }) => type === "iframe"), "runtime starts before the ZIP finishes");
    assert.equal(player.overlay.bootStatusText, "Downloading game… 12.4 of 85.2 MB");
    assert.equal([...player.timers.values()].some(({ delay }) => delay === 120_000), false, "slow downloads do not trip the runtime timeout");
    player.ready("https://untrusted.test");
    player.ready("https://example.test", {});
    if (runtimeFirst) player.ready();
    assert.equal(player.deliveries.length, 0);
    const files = [{ path: "sky.dnr", data: Uint8Array.of(1, 2, 3) }];
    player.archive.resolve(files);
    await new Promise(setImmediate);
    player.render();
    assert.equal(player.overlay.bootStatusText, "Loading game…");
    if (!runtimeFirst) { assert.equal(player.deliveries.length, 0); player.ready(); }
    assert.equal(player.deliveries.length, 1);
    assert.equal(player.deliveries[0].receiver, player.frame.contentWindow);
    assert.equal(player.deliveries[0].files, files);
    player.ready();
    assert.equal(player.deliveries.length, 1);
    assert.equal(player.loadCount, 1);
    player.unmount();
    assert.equal(player.timers.size, 0);
  });
}

for (const [downloadDetails, label] of [
  [{ downloading: true, loaded: 12_000_000, total: null }, "Downloading game… 12.0 MB"],
  [{ downloading: true, loaded: 0, total: 85_000_000 }, "Downloading game… 0.0 of 85.0 MB"],
  [{ downloading: true, loaded: 0, total: null }, "Downloading game…"],
  [{ cached: true }, "Loading game…"],
  [{ loaded: 12_000_000, total: 85_000_000 }, "Loading game…"],
  [{}, "Loading game…"],
]) {
  test(`archive loading status: ${label}`, () => {
    const player = pendingArchivePlayer({ downloadDetails });
    player.render();
    assert.equal(player.overlay.bootStatusText, label);
    player.unmount();
  });
}

test("leaving a pending launch cancels its handoff", async () => {
  const player = pendingArchivePlayer();
  player.render();
  player.ready();
  player.unmount();
  player.archive.resolve([{ path: "sky.dnr", data: Uint8Array.of(1) }]);
  await new Promise(setImmediate);
  assert.equal(player.deliveries.length, 0);
});

function keyboardAction(player) {
  const action = player.controls.touchActions;
  return action.props.role === "group" ? action.props.children[1] : action;
}

function readyPlayer(game, { ready = true, failed = false, mobile = false, landscape = true,
  fullscreen = false, canFullscreen = true, exitImmersiveMode = () => {} } = {}) {
  function Controls() {}
  function Overlay() {}
  function CursorPad() {}
  function MovementStick() {}
  function TouchGamepad() {}
  const keypresses = [];
  const commands = [];
  const frame = { contentWindow: {} };
  let refIndex = 0;
  let stateIndex = 0;
  const states = [];
  const navigations = [];
  let shellProps;
  let children;
  const module = { exports: {} };
  runInNewContext(code, {
    module, exports: module.exports, URL, URLSearchParams,
    window: {
      location: { href: "https://example.test/play", origin: "https://example.test", hash: "", search: "", replace: (href) => navigations.push(href) },
      setTimeout,
      clearTimeout,
      requestAnimationFrame: (callback) => callback(),
    },
    require(name) {
      if (name.endsWith("/archive-startup.mjs")) return loadArchiveStartup();
      if (name === "./dropbox/bridge.mjs") return { dropboxEnabled: () => false, hasDropboxLaunchState: () => false, reportDropboxSave() {} };
      if (name === "react") return {
        useState(initial) {
          const index = stateIndex++;
          if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
          return [states[index], (value) => { states[index] = value; }];
        },
        useRef: (current) => ({ current: refIndex++ === 1 ? frame : current }),
        useCallback: (callback) => callback,
        useEffect() {}, useLayoutEffect() {},
      };
      if (name === "react/jsx-runtime") return nativeRequire(name);
      if (name === "react-dom") return { flushSync(callback) { callback(); render(); } };
      if (name.endsWith("/mobile-controls.mjs")) return mobileControls;
      if (name.endsWith("/voice-command.mjs")) return voiceCommands;
      if (name === "./skip-intro-config.mjs") return skipIntroConfig;
      if (name === "next/navigation") return { useRouter: () => ({ replace: (href) => navigations.push(href) }) };
      if (name.endsWith("/game-menu.mjs")) return gameMenu;
      if (name.endsWith("/telemetry.mjs")) return telemetry;
      if (name.endsWith("/story-progress.mjs")) return { getStoryProgressRevision };
      if (name.endsWith("/game-progress/index.json")) return { games: {} };
      if (name.endsWith("/keyboard")) return {
        dispatchSyntheticKeypressSequence: async (frame, shortcut) => keypresses.push({ frame, shortcut }),
        dispatchGameCommand: (frame, command) => commands.push({ frame, command }),
        focusGameCanvas() {},
      };
      if (name.endsWith("/GamePlayerControls")) return Controls;
      if (name.endsWith("/GameBootOverlay")) return Overlay;
      if (name.endsWith("/GameTouchCursorPad")) return CursorPad;
      if (name.endsWith("/GameTouchGamepad")) return { GameMovementStick: MovementStick, GameTouchGamepad: TouchGamepad };
      if (name.endsWith("/useBootState")) return { useBootState: () => ({
        hasBootCompleted: ready, hasBootPresentationCompleted: ready,
        hasBootFailed: failed,
      }) };
      if (name.endsWith("/immersive-mode.mjs")) return { isTouchMobileClient: () => mobile };
      if (name.endsWith("/useImmersiveMode")) return { useImmersiveMode: () => ({
        isMobileViewport: mobile, isTouchMobile: mobile, isLandscapeViewport: landscape, exitImmersiveMode,
        isFullscreen: fullscreen, canFullscreen,
      }) };
      if (name.endsWith("/useTouchClickMode")) return { useTouchClickActions: () => ({}) };
      if (name.endsWith("/useTouchCursorPad")) return { useTouchCursorPad: () => ({}) };
      if (name.endsWith("/game-launch-analytics.mjs")) return { createGameLaunchAnalytics: () => ({}) };
      return {};
    },
  });
  function render() {
    refIndex = 0;
    stateIndex = 0;
    shellProps = module.exports.default({ game, target: game.target, src: "/scummvm.html#game" }).props;
    children = shellProps.children.filter(Boolean);
  }
  render();
  return {
    get controls() { return children.find(({ type }) => type === Controls)?.props; },
    get overlay() { return children.find(({ type }) => type === Overlay).props; },
    get mobileOrientation() { return shellProps["data-mobile-orientation"]; },
    get cursorPad() { return children.find(({ type }) => type === CursorPad)?.props; },
    get hugoStick() { return children.find(({ props }) => props.children?.type === MovementStick)?.props.children; },
    get grimGamepad() { return children.find(({ type, props }) => type === TouchGamepad && props.mode === "grim"); },
    get monkey4Gamepad() { return children.find(({ type, props }) => type === TouchGamepad && props.mode === "monkey4"); },
    get castleGamepad() { return children.find(({ type, props }) => type === TouchGamepad && props.mode === "castle"); },
    get form() { return children.find(({ type }) => type === "form"); },
    render, navigations,
    frame, keypresses, commands,
  };
}

test("fullscreen is offered beside the menu on mobile after leaving fullscreen", () => {
  const game = { target: "zork1", engineId: "glk", gameId: "zork1" };
  assert.equal(readyPlayer(game, { mobile: true }).controls.showFullscreenControl, true);
  assert.equal(readyPlayer(game, { mobile: true, fullscreen: true }).controls.showFullscreenControl, false);
  assert.equal(readyPlayer(game, { mobile: true, canFullscreen: false }).controls.showFullscreenControl, false);
  assert.equal(readyPlayer(game, { mobile: true, ready: false }).controls.showFullscreenControl, false);
  assert.equal(readyPlayer(game, { fullscreen: true }).controls.showFullscreenControl, true);
});

for (const game of [
  { engineId: "sky", gameId: "sky", target: "sky" },
  { engineId: "grim", gameId: "grim", target: "grim-demo" },
  { engineId: "grim", gameId: "monkey4", target: "monkey4-demo" },
  { engineId: "freescape", gameId: "castlemaster", target: "castlemaster-demo" },
  { engineId: "hugo", gameId: "hugo1", target: "hugo1-demo" },
  { engineId: "glk", gameId: "zork1", target: "zork1" },
]) {
  for (const mobile of [false, true]) {
    test(`Exit immediately removes controls for ${game.target} in ${mobile ? "mobile" : "desktop"} play`, async () => {
      const fullscreenExit = Promise.withResolvers();
      const player = readyPlayer(game, { mobile, exitImmersiveMode: () => fullscreenExit.promise });
      assert.ok(player.controls);
      assert.equal(player.overlay.showBootOverlay, false);
      if (mobile) assert.ok(player.controls.showTouchClickButtons || player.hugoStick || player.grimGamepad || player.monkey4Gamepad || player.castleGamepad || player.form);
      player.controls.onOpenMenu();
      player.render();
      assert.equal(player.controls.gameMenuOpen, true);
      const exit = player.controls.onExit();
      // No extra render: controls must disappear inside the exit handler itself.
      assert.equal(player.overlay.showBootOverlay, true);
      assert.equal(player.overlay.bootStatusText, "Exiting game…");
      assert.equal(player.controls, undefined);
      assert.equal(player.cursorPad, undefined);
      assert.equal(player.hugoStick, undefined);
      assert.equal(player.grimGamepad, undefined);
      assert.equal(player.monkey4Gamepad, undefined);
      assert.equal(player.castleGamepad, undefined);
      assert.equal(player.form, undefined);
      assert.equal(player.navigations.length, mobile ? 1 : 0);
      fullscreenExit.resolve();
      await exit;
      assert.equal(player.navigations.length, 1);
    });
  }
}

for (const [game, expectedKey] of [
  [{ engineId: "sky", gameId: "sky", target: "sky" }, "F5"],
  [{ engineId: "queen", gameId: "queen", target: "queen" }, "F1"],
  [{ engineId: "scumm", gameId: "monkey", target: "monkey-demo" }, null],
  [{ engineId: "sci", gameId: "phantasmagoria", target: "phantasmagoria" }, null],
  [{ target: "unknown-import" }, null],
]) {
  test(`shared game menu and native fallback are available for ${game.target}`, async () => {
    const player = readyPlayer(game);
    assert.equal(player.controls.showGameMenuButton, true);
    player.controls.onOpenMenu();
    assert.equal(player.keypresses.length, 0);
    await player.controls.onNativeMenu();
    assert.equal(player.keypresses.length, 1);
    assert.equal(player.keypresses[0].frame, player.frame);
    assert.equal(player.keypresses[0].shortcut.key, expectedKey ?? "F5");
    assert.equal(Boolean(player.keypresses[0].shortcut.ctrlKey), !expectedKey);
  });
}

test("game menu stays hidden while loading and after a boot failure", () => {
  const game = { engineId: "sky", gameId: "sky", target: "sky" };
  for (const state of [{ ready: false }, { failed: true }]) {
    assert.equal(readyPlayer(game, state).controls.showGameMenuButton, false);
  }
});

test("portrait mobile play keeps Exit available and shows the exit overlay when leaving", async () => {
  const game = { engineId: "sky", gameId: "sky", target: "sky" };
  const player = readyPlayer(game, { mobile: true, landscape: false });
  assert.equal(player.controls.showExitControl, true);
  assert.equal(player.controls.showGameMenuButton, false);
  assert.equal(player.controls.showTouchClickButtons, false);
  assert.equal(player.cursorPad.showTouchCursorPad, false);
  assert.equal(player.mobileOrientation, "landscape");
  await player.controls.onExit();
  player.render();
  assert.equal(player.mobileOrientation, undefined);
  assert.equal(player.overlay.showBootOverlay, true);
  assert.equal(player.overlay.bootStatusText, "Returning to the launcher…");
});

test("Mystery House opens a command field from the keyboard control on mobile", () => {
  const game = { engineId: "adl", gameId: "hires1", target: "hires1" };
  const player = readyPlayer(game, { mobile: true });
  assert.equal(player.controls.showTouchClickButtons, false);
  assert.equal(player.cursorPad.showTouchCursorPad, false);
  assert.equal(player.form.props.hidden, true);
  assert.equal(player.controls.touchActions.props["aria-label"], "Open keyboard");
  let focused = false;
  const inputElement = player.form.props.children;
  assert.equal(inputElement.type, "input");
  assert.equal(inputElement.props.enterKeyHint, "enter");
  inputElement.props.ref.current = { focus: () => { focused = true; } };
  keyboardAction(player).props.onClick();
  assert.equal(focused, true);
  let blurred = false;
  let prevented = false;
  const input = { value: "go east", blur: () => { blurred = true; } };
  player.form.props.onSubmit({
    preventDefault: () => { prevented = true; },
    currentTarget: { elements: { namedItem: (name) => name === "command" ? input : null } },
  });
  assert.equal(prevented, true);
  assert.equal(blurred, true);
  assert.equal(input.value, "");
  assert.deepEqual(player.commands, [{ frame: player.frame, command: "go east" }]);

  assert.equal(readyPlayer(game).form, undefined);
  assert.equal(readyPlayer(game, { mobile: true, ready: false }).form, undefined);
  assert.equal(readyPlayer(game, { mobile: true, failed: true }).form, undefined);
  const mousePlayer = readyPlayer({ engineId: "sky", target: "sky" }, { mobile: true });
  assert.equal(mousePlayer.form, undefined);
  assert.equal(mousePlayer.controls.showTouchClickButtons, true);
  assert.equal(mousePlayer.cursorPad.showTouchCursorPad, true);
});

test("mobile control modes cover Grim, Hugo, and the three Zork stories", () => {
  const mobile = { mobile: true };
  const grim = readyPlayer({ engineId: "grim", gameId: "grim", target: "grim-demo" }, mobile);
  assert.equal(grim.hugoStick, undefined);
  assert.ok(grim.grimGamepad);
  assert.equal(grim.form, undefined);
  assert.equal(grim.cursorPad.showTouchCursorPad, false);

  for (const gameId of ["hugo1", "hugo2", "hugo3"]) {
    const hugo = readyPlayer({ engineId: "hugo", gameId, target: gameId }, mobile);
    assert.equal(hugo.hugoStick.props.hugo, true);
    assert.equal(hugo.hugoStick.props.frameRef.current, hugo.frame);
    assert.equal(hugo.controls.touchActions.props["aria-label"], "Open keyboard");
    assert.equal(hugo.cursorPad.showTouchCursorPad, false);
  }
  for (const gameId of ["zork1", "zork2", "zork3"]) {
    const zork = readyPlayer({ engineId: "glk", gameId, target: gameId }, mobile);
    assert.equal(zork.hugoStick, undefined);
    assert.equal(keyboardAction(zork).props["aria-label"], "Open keyboard");
    const microphone = zork.controls.touchActions.props.children[0];
    assert.equal(microphone.props.frameRef.current, zork.frame);
    assert.equal(microphone.props.enabled, true);
    assert.equal(zork.cursorPad.showTouchCursorPad, false);
  }
  const graphical = readyPlayer({ engineId: "zvision", gameId: "zgi", target: "zgi" }, mobile);
  assert.equal(graphical.cursorPad.showTouchCursorPad, true);
  assert.equal(graphical.form, undefined);
});

test("Escape from Monkey Island uses a movement gamepad for demo and imported targets", () => {
  for (const target of ["monkey4-demo", "monkey4", "custom-import"]) {
    const game = { engineId: "grim", gameId: "monkey4", target };
    const player = readyPlayer(game, { mobile: true });
    assert.equal(player.monkey4Gamepad.props.frameRef.current, player.frame);
    assert.equal(player.cursorPad.showTouchCursorPad, false);
    assert.equal(player.controls.showTouchClickButtons, false);
    assert.equal(player.form, undefined);
    for (const options of [{}, { mobile: true, ready: false }, { mobile: true, failed: true },
      { mobile: true, landscape: false }]) {
      assert.equal(readyPlayer(game, options).monkey4Gamepad, undefined);
    }
  }
  assert.equal(mobileControls.getMobileControlMode({ engineId: "scumm", gameId: "monkey" }), "mouse");
});

test("Castle Master uses a movement gamepad only during ready landscape mobile play", () => {
  const game = { engineId: "freescape", gameId: "castlemaster", target: "castlemaster-demo" };
  const player = readyPlayer(game, { mobile: true });
  assert.equal(player.castleGamepad.props.mode, "castle");
  assert.equal(player.castleGamepad.props.frameRef.current, player.frame);
  assert.equal(player.cursorPad.showTouchCursorPad, false);
  assert.equal(player.controls.showTouchClickButtons, false);
  assert.equal(player.form, undefined);
  for (const options of [{}, { mobile: true, ready: false }, { mobile: true, failed: true },
    { mobile: true, landscape: false }]) {
    assert.equal(readyPlayer(game, options).castleGamepad, undefined);
  }
  assert.equal(mobileControls.getMobileControlMode({ engineId: "freescape", gameId: "driller" }), "mouse");
});

test("Dungeon games switch between Walk and Cursor in ready landscape mobile play", () => {
  const supportedGames = [
    ["kyra", "lol", "lol", "six-way"],
    ["kyra", "lol", "lol-demo", "six-way"],
    ["kyra", "lol", "custom-import", "six-way"],
    ["kyra", "eob", "eob-custom-import", "six-way"],
    ["kyra", undefined, "eob", "six-way"],
    ["kyra", undefined, "eob2", "six-way"],
    ["agos", undefined, "elvira1", "four-way"],
    ["agos", undefined, "elvira2", "four-way"],
    ["agos", undefined, "waxworks", "four-way"],
  ];
  for (const [engineId, gameId, target, layout] of supportedGames) {
    const game = { engineId, gameId, target };
    const player = readyPlayer(game, { mobile: true });
    assert.equal(player.cursorPad.showTouchCursorPad, true);
    assert.equal(player.cursorPad.showTouchWalk, false);
    assert.equal(player.controls.showTouchClickButtons, true);

    player.cursorPad.onSelectMode("walk");
    player.render();
    assert.equal(player.cursorPad.showTouchCursorPad, false);
    assert.equal(player.cursorPad.showTouchWalk, true);
    assert.equal(player.cursorPad.walkLayout, layout);
    assert.equal(player.controls.showTouchClickButtons, false);

    player.cursorPad.onSelectMode("cursor");
    player.render();
    assert.equal(player.cursorPad.showTouchCursorPad, true);
    assert.equal(player.controls.showTouchClickButtons, true);

    for (const options of [{}, { mobile: true, ready: false }, { mobile: true, failed: true },
      { mobile: true, landscape: false }]) {
      assert.equal(readyPlayer(game, options).cursorPad.onSelectMode, undefined);
    }
  }
  for (const [engineId, gameId, target] of [["kyra", "kyra1", "eob"], ["agos", undefined, "simon1"],
    ["scumm", "eob", "eob"]]) {
    const player = readyPlayer({ engineId, gameId, target }, { mobile: true });
    assert.equal(player.cursorPad.onSelectMode, undefined);
    assert.equal(player.cursorPad.showTouchCursorPad, true);
  }
});

// The unchanged official Phantasmagoria demo exceeds ordinary remote ZIP limits.
test("Phantasmagoria's reviewed package limits are confined to its demo target", () => {
  const demo = pendingArchivePlayer({ game: { target: "phantasmagoria-demo", slug: "phantasmagoria-demo", engineId: "sci" } });
  demo.render();
  assert.equal(demo.archiveOptions[0].archiveLimit, 400 * 1024 * 1024);
  assert.equal(demo.archiveOptions[0].expandedLimit, 450 * 1024 * 1024);
  assert.equal(demo.archiveOptions[0].timeoutMs, 900_000);
  for (const target of ["sky", "phantasmagoria", "lighthouse-demo"]) {
    const other = pendingArchivePlayer({ game: { target, slug: target, engineId: "sci" } });
    other.render();
    assert.equal(other.archiveOptions[0].archiveLimit, undefined);
    assert.equal(other.archiveOptions[0].expandedLimit, undefined);
  }
});

test("the archive watchdog counts visible startup time and ignores queued background callbacks", () => {
  const document = new EventTarget();
  let time = 0;
  let id = 0;
  const timers = new Map();
  const window = {
    document, performance: { now: () => time },
    setTimeout(callback, delay) { timers.set(++id, { callback, delay }); return id; },
    clearTimeout(key) { timers.delete(key); },
  };
  const { createArchiveStartup } = loadArchiveStartup(window);
  const errors = [];
  const observer = createArchiveStartup().observeFrame({
    frame: { addEventListener() {}, removeEventListener() {} }, frameBoot: {},
    isCurrent: () => true, usesArchive: true, prepared: true,
    onTimeout: () => false, setError: value => errors.push(value),
  });
  const visibility = hidden => {
    document.hidden = hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  };
  observer.start();
  const old = timers.get(id);
  time = 30_000;
  visibility(true);
  time += 300_000;
  old.callback();
  assert.equal(errors.length, 0);
  assert.equal(timers.size, 0);
  visibility(false);
  assert.equal(timers.get(id).delay, 90_000);
  old.callback();
  assert.equal(errors.length, 0);
  time += 90_000;
  timers.get(id).callback();
  assert.equal(errors.length, 1);
  observer.dispose();
  visibility(true);
  visibility(false);
  assert.equal(timers.size, 0);
});
