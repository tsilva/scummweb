import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import swc from "next/dist/build/swc/index.js";
import { connectionKey } from "../app/dropbox/client.mjs";
import * as transfers from "../app/cloud/transfer-progress.mjs";
import * as overallTransfers from "../app/save-backups/operation-progress.mjs";
import { getSaveDestinations, identifySet, matchDestination } from "../app/save-backups/backups.mjs";
import { exportScummvmSaves, readSaveImport } from "../app/save-backups/scummvm-transfer.mjs";
import { renderToStaticMarkup } from "react-dom/server";

const nativeRequire = createRequire(import.meta.url);
await swc.loadBindings();
async function component(path, imports, react, browserGlobals = {}) {
  const url = new URL(path, import.meta.url);
  const { code } = await swc.transform(await readFile(url, "utf8"), { filename: url.pathname, swcrc: false, configFile: false,
    module: { type: "commonjs" }, jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } } });
  const compiled = { exports: {} };
  runInNewContext(code, { module: compiled, exports: compiled.exports,
    window: imports.window, localStorage: imports.window?.localStorage, navigator: imports.navigator, Event, URLSearchParams,
    ...browserGlobals,
    require: (name) => name === "react" ? react : name === "react/jsx-runtime" ? nativeRequire(name) : imports[name] });
  return compiled.exports.default;
}
const dropboxIcon = { __esModule: true, default: await component("../app/home-shell/dropbox-icon.js", {}) };
const SaveTransferProgress = await component("../app/home-shell/save-transfer-progress.js", {
  "../cloud/transfer-progress.mjs": transfers,
});
const progressComponent = { __esModule: true, default: SaveTransferProgress };
const SaveOperationProgress = await component("../app/home-shell/save-operation-progress.js", {
  "../save-backups/operation-progress.mjs": overallTransfers,
});
const operationProgressComponent = { __esModule: true, default: SaveOperationProgress };
const sharedProgress = new Set([SaveTransferProgress, SaveOperationProgress]);

function nodes(root) {
  if (!root || typeof root !== "object") return [];
  if (sharedProgress.has(root.type)) return nodes(root.type(root.props));
  return [root, ...[root.props?.children].flat(Infinity).flatMap(nodes)];
}
const text = (node) => typeof node === "string" || typeof node === "number" ? String(node)
  : !node || typeof node !== "object" ? "" : sharedProgress.has(node.type) ? text(node.type(node.props))
    : [node.props?.children].flat(Infinity).map(text).join("");
const button = (root, name) => nodes(root).find((node) => node.type === "button" && text(node) === name);

test("the featured card requests a metadata check and cancels it when it leaves", async () => {
  const effects = [];
  const started = Promise.withResolvers();
  const useFeaturedSaveCheck = await component("../app/dropbox/use-featured-save-check.js", {
    "../game-versions.mjs": {}, "./client.mjs": { connectionKey },
    "./runtime.mjs": { async syncDropbox(options) { started.resolve(options); } },
    window: Object.assign(new EventTarget(), { localStorage: {
      getItem: () => JSON.stringify({ enabled: true, accountId: "fixture" }),
    } }), navigator: { onLine: true },
  }, {
    useEffect(effect) { effects.push(effect); },
    useSyncExternalStore(_subscribe, read) { return read(); },
  }, { AbortController, document: Object.assign(new EventTarget(), { hidden: false }) });
  useFeaturedSaveCheck({ target: "sky" }, true);
  const cleanup = effects[0]();
  const { launchDestinationKey, featured, signal } = await started.promise;
  assert.equal(launchDestinationKey, "catalog:sky");
  assert.equal(featured, true);
  cleanup();
  assert.equal(signal.aborted, true);
});

for (const phase of ["waiting", "reconnect", "connected"]) {
  test(`${phase} sync coordinator starts after a Dropbox connection on a plain URL`, async () => {
    let connected = false, state = null, starts = 0, stops = 0, unsubscribes = 0;
    const effects = [], listeners = new Map();
    const Sync = await component("../app/dropbox-save-sync.js", {
      "lucide-react": nativeRequire("lucide-react"),
      "./home-shell/dropbox-icon": dropboxIcon,
      "./dropbox/bridge.mjs": { dropboxEnabled: () => connected },
      "./dropbox/runtime.mjs": {
        getDropboxState: () => ({ phase, activityWaiting: true }),
        subscribeDropbox: () => () => { unsubscribes++; },
        startDropboxSync: () => { starts++; return () => { stops++; }; },
      },
      window: { location: new URL("https://example.test/"), addEventListener: (name, callback) => listeners.set(name, callback),
        removeEventListener: (name) => listeners.delete(name) },
    }, { useState: () => [state, (next) => { state = next; }], useEffect: (effect) => effects.push(effect) });
    const render = () => renderToStaticMarkup(Sync());
    assert.doesNotMatch(render(), /role="status"/);
    const cleanup = effects[0]();
    assert.equal(starts, 0);
    connected = true;
    listeners.get("scummweb:dropbox-connection")();
    await new Promise(setImmediate);
    assert.equal(starts, 1);
    if (phase === "waiting") {
      assert.equal(render(), "");
    } else if (phase === "reconnect") {
      assert.match(render(), /class="dropbox-sync-warning" role="status"/);
      assert.match(render(), /class="dropbox-icon"/);
      const shortcut = nodes(Sync()).find(node => node.type === "button");
      assert.match(text(shortcut), /Reconnect Dropbox.*Settings/);
      assert.equal(shortcut.props["aria-controls"], "site-settings");
      const opener = new EventTarget();
      let opened = false;
      opener.addEventListener("scummweb:open-dropbox-settings", event => { opened = event.bubbles; });
      shortcut.props.onClick({ currentTarget: opener });
      assert.ok(opened);
    } else {
      assert.match(render(), /Play activity is waiting/);
      assert.doesNotMatch(render(), /<button/);
    }
    cleanup();
    assert.equal(stops, 1);
    assert.equal(unsubscribes, 1);
    assert.equal(listeners.size, 0);
  });
}

async function row(state, { online = true, configured = true, evicted = false, canExportDropbox = false } = {}) {
  const calls = [], values = [];
  let cursor = 0;
  const Icon = () => null;
  const Row = await component("../app/home-shell/dropbox-row.js", {
    "./dropbox-icon": dropboxIcon,
    "lucide-react": { Check: Icon, LoaderCircle: Icon },
    "../dropbox/runtime.mjs": { getDropboxState: () => state, subscribeDropbox() {}, dropboxConfigured: () => configured,
      async connectDropbox() { calls.push("connect"); }, async disconnectDropbox() { calls.push("disconnect"); },
      hasEvictedDropboxSaves: async () => evicted },
    "./save-transfer-progress": progressComponent,
    "./save-operation-progress": operationProgressComponent,
    "../save-backups/operation-progress.mjs": overallTransfers,
    navigator: { onLine: online },
  }, { useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(), useEffect() {}, useState(initial) {
    const index = cursor++;
    if (!(index in values)) values[index] = initial;
    return [values[index], value => { values[index] = value; }];
  } });
  const render = () => { cursor = 0; return Row({ canExportDropbox }); };
  return { tree: render(), render, calls };
}

test("verified routine checks show an up-to-date status and only the disconnect action", async () => {
  const { tree, calls } = await row({ phase: "connected", checking: true, verified: true, message: "" });
  const status = nodes(tree).find(({ props }) => props?.role === "status");
  assert.equal(text(status), "Saves up to date");
  assert.equal(nodes(status).some(({ type }) => type === "button"), false);
  assert.equal(text(tree).includes("Syncing"), false);
  assert.equal(nodes(tree).some(({ props }) => props?.className === "dropbox-spinner"), false);
  assert.equal(nodes(tree).some(({ props }) => props?.className === "dropbox-progress"), false);
  const actions = nodes(tree).filter(({ type }) => type === "button");
  assert.deepEqual(actions.map(text), ["Disconnect"]);
  assert.equal(actions[0].props.className, "secondary-button");
  await actions[0].props.onClick();
  assert.deepEqual(calls, ["disconnect"]);
  const firstCheck = await row({ phase: "connected", checking: true, verified: false, message: "" });
  assert.match(text(firstCheck.tree), /Syncing saves/);
  assert.doesNotMatch(text(firstCheck.tree), /Saves up to date/);
});

test("disconnect explains where evicted saves are before ending the connection", async () => {
  const fixture = await row({ phase: "connected" }, { evicted: true, canExportDropbox: true });
  await button(fixture.tree, "Disconnect").props.onClick();
  assert.deepEqual(fixture.calls, []);
  const confirmation = fixture.render();
  assert.match(text(confirmation), /Some saves are only in Dropbox/);
  assert.match(text(confirmation), /Use Export saves to keep a copy/);
  assert.ok(button(confirmation, "Keep connected"));
  await button(confirmation, "Disconnect").props.onClick();
  assert.deepEqual(fixture.calls, ["disconnect"]);
});

test("connect is the only disconnected action and opens Dropbox authorization", async () => {
  const { tree, calls } = await row({ phase: "disconnected" });
  assert.match(text(tree), /New saves are stored on this device/);
  assert.deepEqual(nodes(tree).filter(({ type }) => type === "button").map(text), ["Connect"]);
  await button(tree, "Connect").props.onClick();
  assert.deepEqual(calls, ["connect"]);
  const unavailable = await row({ phase: "disconnected" }, { configured: false });
  assert.equal(button(unavailable.tree, "Connect").props.disabled, true);
  assert.match(text(unavailable.tree), /Dropbox sync is unavailable/);
});

test("offline saves supersede up-to-date and in-progress cloud statuses", async () => {
  for (const state of [{ phase: "connected", verified: true }, { phase: "syncing", transferProgress: { stage: "upload", direction: "upload", percentage: 42, title: "Beneath a Steel Sky" } }, { phase: "waiting" }]) {
    const { tree } = await row(state, { online: false });
    assert.match(text(tree), /Offline · New saves stay on this device/);
    assert.match(text(tree), /Sync resumes automatically/);
    assert.doesNotMatch(text(tree), /Saves up to date|Syncing saves|42%/);
    assert.deepEqual(nodes(tree).filter(({ type }) => type === "button").map(text), ["Disconnect"]);
  }
  const { tree } = await row({ phase: "waiting", message: "Could not sync saves. Your local copies are retained." });
  assert.match(text(tree), /Saves waiting to sync/);
  assert.match(text(tree), /Your local copies are retained/);
  assert.deepEqual(nodes(tree).filter(({ type }) => type === "button").map(text), ["Disconnect"]);
});

test("expired authorization offers reconnect and keeps that status visible offline", async () => {
  const { tree, calls } = await row({ phase: "reconnect", message: "Reconnect Dropbox to sync your saves." });
  const status = nodes(tree).find(({ props }) => props?.role === "status");
  assert.equal(text(status), "Reconnect to sync your saves");
  await button(tree, "Reconnect").props.onClick();
  assert.deepEqual(calls, ["connect"]);
  const offline = await row({ phase: "reconnect" }, { online: false });
  assert.match(text(offline.tree), /Reconnect to sync your saves/);
  assert.match(text(offline.tree), /Go online to reconnect Dropbox/);
  assert.equal(button(offline.tree, "Reconnect").props.disabled, true);
});

for (const [stage, direction, expected] of [
  ["upload", "upload", "42% · Beneath a Steel Sky · Uploading"],
  ["download", "download", "42% · Beneath a Steel Sky · Downloading"],
  ["verify", "upload", "42% · Beneath a Steel Sky · Verifying"],
  ["restore", null, "42% · Beneath a Steel Sky · Restoring"],
]) test(`syncing exposes ${stage}/${direction} activity in its status line`, async () => {
  const { tree } = await row({ phase: "syncing", message: "obsolete", transferProgress: { stage, direction, percentage: 42, title: "Beneath a Steel Sky" } });
  assert.equal(text(nodes(tree).find(({ props }) => props?.className === "dropbox-progress")), expected);
  assert.equal(text(nodes(tree).find(({ props }) => props?.className === "dropbox-percentage")), "42%");
  assert.equal(nodes(tree).some(({ props }) => props?.className === "dropbox-notice"), false);
});

test("an unknown transfer total shows no fabricated percentage", async () => {
  const { tree } = await row({ phase: "syncing", transferProgress: { stage: "download", direction: "download", percentage: null, title: "Beneath a Steel Sky" } });
  assert.equal(nodes(tree).some(({ props }) => props?.className === "dropbox-percentage"), false);
  assert.match(text(tree), /Beneath a Steel Sky · Downloading/);
});

test("Dropbox sync shows separate overall and file progress", async () => {
  const { tree } = await row({ phase: "syncing", overallProgress: { percentage: 26, remainingSeconds: 30 },
    transferProgress: { stage: "download", direction: "download", percentage: 42, title: "Beneath a Steel Sky" } });
  const progress = nodes(tree).find(({ type }) => type === "progress");
  assert.equal(progress.props["aria-label"], "Sync progress");
  assert.equal(progress.props.value, 26);
  assert.doesNotMatch(text(tree), /Syncing saves/);
  assert.match(text(tree), /26% · About 30 sec left.*42% · Beneath a Steel Sky/);
});

test("estimating sync shows one spinner beside the progress label and no placeholder row", async () => {
  const { tree } = await row({ phase: "syncing", transferProgress: null });
  const label = nodes(tree).find(node => node.type === "span" && text(node) === "Sync progress");
  const spinners = nodes(tree).filter(({ props }) => props?.className === "dropbox-spinner");
  assert.equal(spinners.length, 1);
  assert.equal(label.props.children[0], spinners[0]);
  assert.match(text(tree), /Estimating…/);
  assert.doesNotMatch(text(tree), /Syncing saves/);
  assert.equal(nodes(tree).some(({ props }) => props?.className === "dropbox-progress"), false);
});

test("completed sync keeps the checkmark and progress without a spinner", async () => {
  const { tree } = await row({ phase: "connected", verified: true, overallProgress: { percentage: 100 } });
  assert.match(text(tree), /Saves up to date.*Sync progress.*100%/);
  assert.ok(nodes(tree).some(({ props }) => props?.className === "dropbox-check"));
  assert.equal(nodes(tree).some(({ props }) => props?.className === "dropbox-spinner"), false);
});

async function settingsFixture({ needsGame = false, markMerged = false, readSources, browserGlobals = {}, empty = false,
  priorConnection = false, online = true, phase = "connected", dropboxFull = false, exportFailure,
  collectDropbox, createZip, streamZip, readImport, writeImport, findDropboxImportMatches, extraDestinations = [], stored = [],
  savePicker = async () => ({}) } = {}) {
  const destination = { key: "catalog:sky", title: "Beneath a Steel Sky", family: "sky" };
  const destinations = [destination, ...extraDestinations];
  const active = { destination, hash: "current", files: [{}] };
  const data = { sets: empty ? [] : [active], destinations, revision: "current-revision" };
  let connected = false;
  let cursor = 0, refCursor = 0, writes = 0;
  const refs = [];
  const state = [, "", "", readSources ? null : data];
  const effects = [], downloadEffects = [];
  const imported = { destination, hash: "imported", files: [{ path: "custom.001" }] };
  const imports = [];
  const calls = [], merges = [], exportScopes = [];
  const browser = Object.assign(new EventTarget(), { localStorage: {}, showSaveFilePicker: savePicker });
  let currentActive = active, currentRevision = "fresh-revision";
  const backups = { matchDestination, getSaveDestinations: async () => destinations, readStoredSets: async () => stored,
    getActiveSaveSets: async () => ({ sets: empty ? [] : [currentActive], revision: currentRevision, hasRoot: true }),
    readSaveImportStamp: () => null, withSaveLock: run => run(), applyImport: async options => {
      await writeImport?.(options);
      writes++;
      calls.push(options);
    } };
  const View = await component("../app/home-shell/settings-content.js", {
    "lucide-react": Object.fromEntries(["ArrowDownUp", "Check", "ChevronDown", "Download", "Info", "LoaderCircle", "Save", "Shield", "Upload"].map(name => [name, () => null])),
    "../../lib/privacy-consent/controls": { PrivacySettingsSwitches: () => null },
    "../styles/settings-details.css": {}, "../game-sources.mjs": { readGameSources: readSources || (async () => []) },
    "./dropbox-row": { __esModule: true, default: "dropbox-row", useBrowserOnline: () => online },
    "./save-transfer-progress": progressComponent,
    "./save-operation-progress": operationProgressComponent,
    "../save-backups/operation-progress.mjs": overallTransfers,
    "../dropbox/runtime.mjs": { collectSaveExport: async (readBrowser, { localOnly, includeRecovery, destination, onStage, onProgress, writeSet, signal }) => {
      exportScopes.push({ localOnly, includeRecovery, key: destination?.key });
      if (!localOnly && connected) onStage("check-dropbox");
      if (!localOnly && exportFailure) throw exportFailure;
      onStage("read-device");
      const { sets } = await readBrowser();
      if (!localOnly && connected) {
        onStage("collect-dropbox");
        await collectDropbox?.(signal, onProgress);
      }
      if (writeSet) for (const set of sets) await writeSet(set);
      return { sets, issues: [] };
    },
      subscribeDropbox: () => {}, hasDropboxSaveConnection: () => connected,
      findDropboxImportMatches,
      getDropboxState: () => ({ phase, dropboxFull }),
      dropboxSaveAccount: () => connected || priorConnection ? "linked-account" : null },
    "../save-backups/backups.mjs": backups, "../../web-shell/save-storage.mjs": { openSaveStorage: async () => ({}) },
    "../save-backups/incomplete-writes.mjs": { readIncompleteSaveWrites: () => [] },
    "../dropbox/save-merge.mjs": { preferredSaveMerge: async (sets) => { merges.push(sets); return { set: markMerged ? { ...sets[0], hash: "merged" } : sets[0] }; } },
    "../save-backups/scummvm-transfer.mjs": { exportScummvmSaves: createZip || (async () => new Blob(["export"])),
      streamScummvmSaves: streamZip || (async (_handle, collect) => collect(async () => true)),
      readSaveImport: async (files, destinations, game, { onOverallProgress }) => {
        imports.push({ files, destinations, game });
        const sets = await readImport?.(onOverallProgress, files, destinations);
        if (needsGame && !game) throw Object.assign(new Error("Choose the matching game."), { kind: "choose-game" });
        return sets ?? [imported];
      } },
    window: browser,
  }, { useEffect(effect, deps) {
    if (!deps.length) effects.push(effect);
    if (deps[0]?.href) downloadEffects.push(effect);
  }, useRef() { return refs[refCursor++] ||= { current: null }; },
    useSyncExternalStore(_subscribe, read) { return read(); }, useState(initial) {
    const index = cursor++; if (!(index in state)) state[index] = initial;
    return [state[index], value => { state[index] = typeof value === "function" ? value(state[index]) : value; }];
  } }, { AbortController, URL: { createObjectURL: () => "blob:export", revokeObjectURL() {} }, ...browserGlobals });
  const props = { catalog: [], officialUrl: "https://example.test", working: { current: false }, transfer: null,
    setTransfer(transfer) { props.transfer = transfer; } };
  return { browser, calls, effects, downloadEffects, imports, merges, exportScopes, connectDropbox() { connected = true; },
    setOnline(value) { online = value; },
    setCurrent(set) { currentActive = set; currentRevision = "newer-revision"; }, writes: () => writes,
    render(initialSection = "saves") { cursor = 0; refCursor = 0; return View({ ...props, initialSection }); } };
}

test("the shortcut opens Saved games with Dropbox first, while regular Settings starts collapsed", async () => {
  const fixture = await settingsFixture();
  const saves = tree => nodes(tree).find(node => node.props?.id === "settings-saves");
  assert.equal(saves(fixture.render("")).props.hidden, true);
  const shortcut = await settingsFixture();
  const section = saves(shortcut.render("saves"));
  assert.equal(section.props.hidden, false);
  assert.equal(section.props.children[0].type, "dropbox-row");
});

const submitExport = tree => button(tree, "Export saves").props.onClick();
const exportScope = tree => nodes(tree).find(({ type }) => type === "select");

test("a cloud-only library can export from Dropbox directly", async () => {
  const fixture = await settingsFixture({ empty: true });
  assert.equal(button(fixture.render(), "Export saves").props.disabled, true);
  fixture.connectDropbox();
  assert.equal(button(fixture.render(), "Export saves").props.disabled, false);
  await submitExport(fixture.render());
  assert.deepEqual(fixture.exportScopes.map(scope => scope.localOnly), [false]);
  assert.equal(exportScope(fixture.render()), undefined);
});

test("a disconnected device can back up a remaining local outbox with no working copies", async () => {
  const fixture = await settingsFixture({ empty: true, priorConnection: true });
  assert.equal(button(fixture.render(), "Export saves").props.disabled, false);
});

test("Settings sections are usable while save transfer actions wait for the initial read", async () => {
  for (const fail of [false, true]) {
    const sources = Promise.withResolvers();
    let reads = 0;
    const fixture = await settingsFixture({ readSources: () => { reads++; return sources.promise; } });
    fixture.render();
    fixture.effects[0]();
    fixture.effects[0]();
    assert.equal(reads, 1);
    const pending = fixture.render();
    assert.equal(button(pending, "Saved games").props.disabled, undefined);
    assert.equal(button(pending, "About").props.disabled, undefined);
    assert.equal(button(pending, "Export saves").props.disabled, true);
    assert.equal(button(pending, "Import saves").props.disabled, true);
    button(pending, "About").props.onClick();
    assert.equal(button(fixture.render(), "About").props["aria-expanded"], true);
    if (fail) sources.reject(new Error("Could not read saves."));
    else sources.resolve([]);
    await new Promise(setImmediate);
    const tree = fixture.render();
    assert.equal(button(tree, "About").props["aria-expanded"], true);
    assert.equal(button(tree, "Export saves").props.disabled, fail);
    assert.equal(button(tree, "Import saves").props.disabled, false);
    if (fail) assert.match(text(tree), /Could not read saves/);
  }
});

const downloadLink = tree => nodes(tree).find(({ type, props }) => type === "a" && props?.download);
const transferProgress = tree => nodes(tree).filter(({ props }) => props?.className?.split(" ").includes("settings-transfer-progress")).map(text);

test("the device export keeps the automatic download link usable", async () => {
  const revoked = [];
  let clicks = 0;
  const reading = Promise.withResolvers();
  const creatingZip = Promise.withResolvers();
  let reads = 0;
  const fixture = await settingsFixture({
    readSources: () => ++reads === 1 ? Promise.resolve([]) : reading.promise, createZip: () => creatingZip.promise,
    browserGlobals: { URL: { createObjectURL: () => "blob:export", revokeObjectURL: (url) => revoked.push(url) } },
  });
  fixture.render();
  fixture.effects[0]();
  await new Promise(setImmediate);
  const download = submitExport(fixture.render());
  const transferring = fixture.render();
  assert.equal(button(transferring, "Saved games").props.disabled, undefined);
  assert.equal(button(transferring, "About").props.disabled, undefined);
  const exporting = button(transferring, "Exporting…");
  assert.equal(exporting.props.disabled, true);
  assert.ok(nodes(exporting).some(({ props }) => props?.className === "settings-export-spinner"));
  assert.deepEqual(transferProgress(transferring), ["Preparing export…"]);
  assert.equal(button(transferring, "Import saves").props.disabled, true);
  assert.equal(downloadLink(transferring), undefined);
  await new Promise(setImmediate);
  assert.deepEqual(transferProgress(fixture.render()), ["Reading saves on this device…"]);
  reading.resolve([]);
  await new Promise(setImmediate);
  assert.deepEqual(transferProgress(fixture.render()), ["Writing ZIP…"]);
  creatingZip.resolve(new Blob(["export"]));
  await download;
  assert.deepEqual(fixture.exportScopes.map(scope => scope.localOnly), [true]);
  const exported = fixture.render();
  assert.deepEqual(transferProgress(exported), [""]);
  const link = downloadLink(exported);
  assert.equal(button(exported, "Export saves").props.disabled, false);
  assert.equal(text(link), "Download ZIP");
  assert.equal(link.props.href, "blob:export");
  assert.match(link.props.download, /^scummweb-saves-device-\d{4}-\d{2}-\d{2}\.zip$/);
  link.props.ref.current = { click: () => { clicks++; } };
  const cleanup = fixture.downloadEffects[0]();
  assert.equal(clicks, 1);
  assert.deepEqual(revoked, []);
  cleanup();
  assert.deepEqual(revoked, ["blob:export"]);
});

test("Dropbox export opens the save picker from the click and writes without a Blob download", async () => {
  const file = {};
  const selecting = Promise.withResolvers();
  const downloading = Promise.withResolvers();
  const writing = Promise.withResolvers();
  const fixture = await settingsFixture({
    savePicker(options) {
      assert.match(options.suggestedName, /^scummweb-saves-\d{4}-\d{2}-\d{2}\.zip$/);
      selecting.resolve();
      return Promise.resolve(file);
    },
    async collectDropbox(_signal, onProgress) {
      onProgress({ stage: "download", title: "Beneath a Steel Sky", percentage: 42 });
      await downloading.promise;
    },
    async streamZip(handle, collect, { onProgress }) {
      assert.equal(handle, file);
      await collect(async () => {
        onProgress({ stage: "write", title: "Beneath a Steel Sky", percentage: 75 });
        await writing.promise;
      });
    },
    browserGlobals: { URL: { createObjectURL: () => assert.fail("The cloud export must write directly to the file") } },
  });
  fixture.connectDropbox();
  const download = submitExport(fixture.render());
  await selecting.promise;
  assert.deepEqual(fixture.exportScopes, []);
  await new Promise(setImmediate);
  const transferring = fixture.render();
  assert.deepEqual(transferProgress(transferring), ["42% · Beneath a Steel Sky · Downloading"]);
  assert.ok(nodes(transferring).some(({ props }) => props?.className === "dropbox-percentage"));
  assert.equal(button(transferring, "Cancel backup"), undefined);
  downloading.resolve();
  await new Promise(setImmediate);
  assert.deepEqual(transferProgress(fixture.render()), ["75% · Beneath a Steel Sky · Writing ZIP"]);
  writing.resolve();
  await download;
  const finished = fixture.render();
  const actions = nodes(finished).find(({ props }) => props?.className === "settings-transfer-actions");
  assert.doesNotMatch(text(finished), /Backup ZIP saved/);
  assert.equal(nodes(actions).find(({ type }) => type === "progress").props.value, 100);
  assert.equal(downloadLink(finished), undefined);
});

test("leaving the page stops a Dropbox export and device export works without a save picker", async () => {
  const started = Promise.withResolvers();
  const fixture = await settingsFixture({ collectDropbox: signal => {
    started.resolve();
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  } });
  fixture.connectDropbox();
  fixture.render();
  const cleanup = fixture.effects[1]();
  const download = submitExport(fixture.render());
  await started.promise;
  assert.equal(button(fixture.render(), "Cancel backup"), undefined);
  fixture.browser.dispatchEvent(new Event("pagehide"));
  await download;
  assert.match(text(fixture.render()), /Backup canceled/);
  assert.equal(downloadLink(fixture.render()), undefined);
  cleanup();

  const unsupported = await settingsFixture({ savePicker: null });
  unsupported.connectDropbox();
  assert.equal(exportScope(unsupported.render()), undefined);
  assert.match(text(unsupported.render()), /browser with a save file picker, such as Chrome/);
  await submitExport(unsupported.render());
  assert.match(downloadLink(unsupported.render()).props.download, /^scummweb-saves-device-/);
});

test("Settings offers transfers while saved backups are handled in Load Game", async () => {
  const fixture = await settingsFixture();
  fixture.connectDropbox();
  const tree = fixture.render();
  assert.match(text(tree), /Export a ZIP of current saves from this device and Dropbox/);
  assert.ok(button(tree, "Export saves") && button(tree, "Import saves"));
  assert.equal(exportScope(tree), undefined);
  assert.doesNotMatch(text(tree), /Download (Dropbox )?backup|Backup options|Browser storage|Free up space|Restore a backup|Choose a backup|Review backup/);
});

test("one export click includes Dropbox when available and otherwise downloads device saves", async () => {
  for (const options of [{}, { phase: "waiting", dropboxFull: true }, { online: false }, { phase: "reconnect" }, { savePicker: null }]) {
    const fixture = await settingsFixture(options);
    fixture.connectDropbox();
    const cloud = options.online !== false && options.phase !== "reconnect" && options.savePicker !== null;
    const tree = fixture.render();
    assert.equal(exportScope(tree), undefined);
    assert.match(text(tree), cloud ? /saves from this device and Dropbox/ : /saves from this device\./);
    await submitExport(tree);
    assert.equal(exportScope(fixture.render()), undefined);
    assert.deepEqual(fixture.exportScopes, [{ localOnly: !cloud, includeRecovery: false, key: undefined }]);
    if (!cloud) assert.match(downloadLink(fixture.render()).props.download, /^scummweb-saves-device-/);
  }
});

test("a failed Dropbox export surfaces the error, and an offline retry exports the device", async () => {
  const fixture = await settingsFixture({ exportFailure: new Error("Dropbox did not respond.") });
  fixture.connectDropbox();
  await submitExport(fixture.render());
  const tree = fixture.render();
  const actions = nodes(tree).find(({ props }) => props?.className === "settings-transfer-actions");
  assert.match(text(actions), /Dropbox did not respond/);
  assert.equal(button(tree, "Export saves").props.disabled, false);
  assert.equal(downloadLink(tree), undefined);
  fixture.setOnline(false);
  await submitExport(fixture.render());
  assert.deepEqual(fixture.exportScopes.map(scope => scope.localOnly), [false, true]);
  assert.ok(downloadLink(fixture.render()));
});

test("ordinary file selections import immediately using the guarded restore", async () => {
  const fixture = await settingsFixture();
  const input = nodes(fixture.render()).find(({ type, props }) => type === "input" && props.type === "file");
  assert.equal(input.props.multiple, true);
  assert.equal(input.props.accept, undefined, "native saves have engine-specific extensions");
  const files = [new File(["slot"], "SKY-VM.001"), new File(["index"], "SKY-VM.SAV")];
  await input.props.onChange({ target: { files, value: "selected" } });
  const tree = fixture.render();
  assert.equal(fixture.imports[0].files.length, 2);
  assert.ok(button(tree, "Import saves"));
  assert.doesNotMatch(text(tree), /Review import/);
  assert.match(text(tree), /Saves imported/);
  assert.equal(fixture.writes(), 1);
  assert.equal(fixture.calls[0].explicit, true);
  assert.equal(fixture.calls[0].rows[0].choice, "imported");
});

test("the same ZIP is a no-op across local and Dropbox saves, and a mixed ZIP imports only new progress", async () => {
  const [sky, queen, lure] = await getSaveDestinations([
    { target: "sky", displayTitle: "Beneath a Steel Sky" },
    { target: "queen", displayTitle: "Flight of the Amazon Queen" },
    { target: "lure", displayTitle: "Lure of the Temptress" },
  ], []);
  const now = Date.now();
  const [local, cloud, added] = await Promise.all([sky, queen, lure].map(async destination => {
    const set = { destination, files: [{ path: destination.family + ".001",
      data: new TextEncoder().encode(destination.key), modifiedAt: now }] };
    return { ...set, hash: await identifySet(set) };
  }));
  const started = Promise.withResolvers(), check = Promise.withResolvers();
  const fixture = await settingsFixture({
    extraDestinations: [queen, lure],
    readImport: (onOverallProgress, files, destinations) => readSaveImport(files, destinations, "", { onOverallProgress }),
    async findDropboxImportMatches(rows, { onOverallProgress, onProgress }) {
      assert.ok(rows.every(row => row.destinationKey !== sky.key));
      onOverallProgress(1, 2);
      onProgress({ stage: "download", direction: "download", percentage: 30, title: queen.title });
      started.resolve();
      await check.promise;
      return { matches: new Set(rows.filter(row => row.sourceSet.hash === cloud.hash).map(row => row.sourceSet)), unavailable: false };
    },
  });
  fixture.setCurrent(local);
  fixture.connectDropbox();
  async function importSets(sets) {
    const file = await exportScummvmSaves(sets, { includeDesktopCheckpoints: false });
    const picker = nodes(fixture.render()).find(({ type }) => type === "input");
    await picker.props.onChange({ target: { files: [file] } });
  }
  const roundTrip = importSets([local, cloud]);
  await Promise.race([started.promise, roundTrip]);
  const checking = fixture.render();
  assert.ok(button(checking, "Checking Dropbox…"));
  assert.equal(nodes(checking).find(({ type }) => type === "progress").props.value, 50);
  assert.deepEqual(transferProgress(checking), ["30% · Flight of the Amazon Queen · Downloading"]);
  check.resolve();
  await roundTrip;
  assert.match(text(fixture.render()), /No changes/);
  assert.doesNotMatch(text(fixture.render()), /Review import/);
  assert.equal(fixture.writes(), 0);

  await importSets([local, cloud, added]);
  assert.match(text(fixture.render()), /Saves imported/);
  assert.equal(fixture.writes(), 1);
  assert.deepEqual(Array.from(fixture.calls[0].rows, row => row.destinationKey), [lure.key]);
});

test("a local match needs no Dropbox request, and a failed Dropbox check still allows import", async () => {
  let checks = 0;
  const fixture = await settingsFixture({
    async findDropboxImportMatches() { checks++; throw new Error("Offline"); },
  });
  fixture.connectDropbox();
  fixture.setCurrent({ destination: { key: "catalog:sky" }, hash: "imported", files: [{}] });
  const choose = () => nodes(fixture.render()).find(({ type }) => type === "input").props.onChange({
    target: { files: [new File(["slot"], "SKY-VM.001")] },
  });
  await choose();
  assert.match(text(fixture.render()), /No changes/);
  assert.equal(checks, 0);
  fixture.setCurrent({ destination: { key: "catalog:sky" }, hash: "other", files: [{}] });
  await choose();
  assert.match(text(fixture.render()), /Saves imported.*Dropbox saves could not be fully checked/);
  assert.equal(checks, 1);
  assert.equal(fixture.writes(), 1);
});

test("an existing recovery is skipped and a new recovery stays a backup when the current save matches", async () => {
  const destination = { key: "catalog:sky", title: "Beneath a Steel Sky", family: "sky" };
  const current = { destination, hash: "current", files: [{}] };
  const recovery = { ...current, hash: "already-backed-up", recovery: true };
  const newRecovery = { ...current, hash: "new-recovery", recovery: true };
  let sets = [current, recovery];
  const fixture = await settingsFixture({ readImport: async () => sets, stored: [recovery] });
  const choose = () => nodes(fixture.render()).find(({ type }) => type === "input").props.onChange({
    target: { files: [new File(["fixture"], "backup.zip")] },
  });
  await choose();
  assert.match(text(fixture.render()), /No changes/);
  assert.equal(fixture.writes(), 0);

  sets = [current, recovery, newRecovery];
  await choose();
  assert.match(text(fixture.render()), /Saves imported/);
  assert.equal(fixture.calls[0].rows.length, 1);
  assert.equal(fixture.calls[0].rows[0].choice, "stored");
  assert.equal(fixture.calls[0].rows[0].set.hash, newRecovery.hash);
});

test("import shows reading and saving progress and completes only after the write", async () => {
  const reading = Promise.withResolvers();
  const writeStarted = Promise.withResolvers(), writing = Promise.withResolvers();
  const fixture = await settingsFixture({
    readImport: onProgress => {
      onProgress(0, 100);
      onProgress(45, 100);
      return reading.promise;
    },
    writeImport: () => { writeStarted.resolve(); return writing.promise; },
  });
  const picker = nodes(fixture.render()).find(({ type, props }) => type === "input" && props.type === "file");
  const work = picker.props.onChange({ target: { files: [new File(["slot"], "SKY-VM.001")] } });
  await new Promise(setImmediate);
  const actions = nodes(fixture.render()).find(({ props }) => props?.className === "settings-transfer-actions");
  const progress = nodes(actions).find(({ type }) => type === "progress");
  assert.equal(progress.props["aria-label"], "Import progress");
  assert.equal(progress.props.value, 45);
  assert.ok(button(actions, "Reading saves…"));
  reading.resolve();
  await Promise.race([writeStarted.promise, work]);
  const saving = fixture.render();
  assert.ok(button(saving, "Importing…"));
  assert.equal(nodes(saving).find(({ type }) => type === "progress").props.value, undefined);
  assert.doesNotMatch(text(saving), /Saves imported/);
  writing.resolve();
  await work;
  assert.match(text(fixture.render()), /Saves imported/);
  assert.equal(nodes(fixture.render()).find(({ type }) => type === "progress").props.value, 100);
});

test("choosing a game retries the same selected files without reopening a file picker", async () => {
  const fixture = await settingsFixture({ needsGame: true });
  const input = nodes(fixture.render()).find(({ type, props }) => type === "input" && props.type === "file");
  const file = new File(["progress"], "custom.001");
  await input.props.onChange({ target: { files: [file], value: "selected" } });
  const select = nodes(fixture.render()).find(({ type, props }) => type === "select" && props.onChange?.name === "chooseImportGame");
  assert.ok(select);
  await select.props.onChange({ target: { value: "catalog:sky" } });
  assert.equal(fixture.imports.length, 2);
  assert.equal(fixture.imports[1].files[0], file);
  assert.equal(fixture.imports[1].game, "catalog:sky");
  assert.ok(button(fixture.render(), "Import saves"));
  assert.equal(fixture.writes(), 1);
  assert.equal(nodes(fixture.render()).filter(({ type, props }) => type === "select" && props.onChange?.name === "chooseImportGame").length, 0);
});


test("automatic import recomputes from the original files after background changes during the Dropbox check", async () => {
  const started = Promise.withResolvers(), check = Promise.withResolvers();
  const fixture = await settingsFixture({
    markMerged: true,
    findDropboxImportMatches: async () => {
      started.resolve();
      await check.promise;
      return { matches: new Set(), unavailable: false };
    },
  });
  fixture.connectDropbox();
  const input = nodes(fixture.render()).find(({ type, props }) => type === "input" && props.type === "file");
  const work = input.props.onChange({ target: { files: [new File(["slot"], "custom.001")], value: "selected" } });
  await Promise.race([started.promise, work]);
  fixture.setCurrent({ destination: { key: "catalog:sky" }, hash: "newer-background-progress", files: [{ path: "new-slot.002" }] });
  check.resolve();
  await work;
  assert.equal(fixture.writes(), 1);
  assert.equal(fixture.calls[0].revision, "newer-revision");
  assert.equal(fixture.merges.length, 2);
  assert.equal(fixture.merges[1][0].hash, "imported", "never replay a stale merge as incoming progress");
  assert.equal(fixture.merges[1][1].hash, "newer-background-progress");
});
