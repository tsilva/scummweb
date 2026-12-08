import assert from "node:assert/strict";
import test from "node:test";
import { BlobReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
import { connectionKey, sessionKey } from "../app/dropbox/client.mjs";
import { prepareDropboxLaunch } from "../app/dropbox/bridge.mjs";
import { readSnapshot, saveProfileId } from "../app/dropbox/protocol.mjs";
import { createEditionCollection as createSaveCollection } from "../app/dropbox/edition-collection.mjs";
import { createEditionTransport } from "../app/dropbox/edition-transport.mjs";
import { recordKey } from "../app/dropbox/local-cache.mjs";
import { syncStore } from "../app/dropbox/store.mjs";
import { applyImport, exportBackup, getActiveSaveSets, getSaveDestinations, identifySet, readBackup, readSaveImportStamp, readStoredSets } from "../app/save-backups/backups.mjs";
import { readIncompleteSaveWrites } from "../app/save-backups/incomplete-writes.mjs";
import { exportScummvmSaves, readSaveImport } from "../app/save-backups/scummvm-transfer.mjs";
import { openSaveStorage } from "../web-shell/save-storage.mjs";
import { installPlayerControls } from "../web-shell/player-controls.mjs";
import { encodeAutosave } from "../web-shell/rotating-autosaves.mjs";
import { browserSaveStorage, fakeNativeStorage, nativeCloudBrowser, indexedDbFixture, memoryStorage } from "./helpers/dropbox-fixtures.mjs";

const bytes = (text) => new TextEncoder().encode(text);
const account = "dbid:synthetic-account";
const activeSets = async destinations => getActiveSaveSets(await openSaveStorage(), destinations);
const updateActive = async (key, value) => {
  const view = await openSaveStorage();
  view.setItem(key, JSON.stringify(value));
  await view.commit();
};
const key = (kind, profile) => recordKey(account, kind, profile);
async function makeSnapshot(set, _parents = [], active = true) {
  const profile = await saveProfileId(set);
  return { id: active ? profile : `${profile}-${set.hash}`, profile, set, active, hash: set.hash };
}
async function writeSnapshot(server, node) {
  await server.upload(`${node.id}.zip`, await exportBackup([node.set], { cloud: {
    format: "scummweb-edition", version: 1, role: node.active ? "current" : "recovery",
  } }));
  return node;
}
async function launchAndWait(runtime, launchDestinationKey = "catalog:sky") {
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey });
  await runtime.syncDropbox();
}
async function setup(t, contents = "browser progress", catalog = [{ target: "sky", displayTitle: "Beneath a Steel Sky" }]) {
  const original = new Map(["window", "document", "localStorage", "sessionStorage", "indexedDB", "IDBKeyRange", "navigator", "fetch", "location"]
    .map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const storage = browserSaveStorage(contents === null ? {} : { "SKY-VM.001": bytes(contents) });
  const sessions = memoryStorage(), idb = indexedDbFixture(), server = fakeNativeStorage();
  const locks = { busy: false, async request(name, options, run) { if (typeof options === "function") run = options; return run(this.editionBusy === name || this.busy && name === "scummweb-saves" && !(this.busy === "shared" && options.mode === "shared") ? null : { name }); } };
  const browser = nativeCloudBrowser(server, storage);
  browser.window.indexedDB = idb;
  browser.location.search = "";
  const globals = { window: browser.window, document: browser.document, location: browser.location, localStorage: storage, sessionStorage: sessions, indexedDB: idb, navigator: { locks },
    IDBKeyRange: { bound: (lower, upper) => ({ lower, upper }) },
    fetch: (url, options) => server.editionFetch(url, options, () => url === "/games.json" ? Response.json({ games: catalog })
      : new Response("[scummvm]\n")) };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  storage.setItem(connectionKey, JSON.stringify({ enabled: true, accountId: account }));
  sessions.setItem(sessionKey, JSON.stringify({ token: "synthetic-token", accountId: account, expiresAt: Date.now() + 3600000 }));
  t.after(() => { for (const [name, descriptor] of original) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
  } });
  await syncStore.put({ id: "native/dropbox/" + account, config: "[cloud]\ncurrent_storage=1\nstorage_Dropbox_access_token=synthetic-token\n" });
  const runtime = await import(`../app/dropbox/runtime.mjs?test=${crypto.randomUUID()}`);
  const destinations = await getSaveDestinations(catalog, []);
  return { storage, sessions, idb, server, locks, runtime, destinations };
}

async function changed(set, text) {
  const next = { ...set, files: set.files.map(file => ({ ...file, data: bytes(text), modifiedAt: 900 })) };
  return { ...next, hash: await identifySet(next) };
}
async function makeSet(destination, files) {
  const set = { destination: { ...destination, isolated: true }, files };
  return { ...set, hash: await identifySet(set) };
}
async function activate(destinations, sets, preserve, options = {}) {
  const view = await openSaveStorage();
  await applyImport({ storage: view, destinations, revision: view.revision, initialConfig: "[scummvm]\n", explicit: true,
    importAccount: account, preserve, ...options,
    rows: sets.map(set => ({ set, destinationKey: set.destination.key, choice: "imported" })) });
}
const catalog = ["sky", "queen"].map(target => ({ target, displayTitle: target }));
const skyGame = { target: "sky", engineId: "sky", gameId: "sky" };

async function nativeIndex(contents) {
  await updateActive("scummweb.continue.v1:catalog:sky", {
    schemaVersion: 1, target: "sky", engineId: "sky", gameId: "sky", supported: true,
    saves: [{ slot: 1, name: "SKY-VM.001", size: bytes(contents).length, modifiedAt: 100 }],
  });
}

function browserBackup(destinations) {
  return async () => {
    const view = await openSaveStorage();
    const active = await getActiveSaveSets(view, destinations, { includeDeleted: true });
    return { ...active, destinations, stored: await readStoredSets(),
      incomplete: readIncompleteSaveWrites(view, destinations, active.sets),
      imports: new Map(destinations.map(({ key }) => [key, readSaveImportStamp(view, key)])) };
  };
}

// Fault-injection cases from the save-readiness audit. Each asserts the repaired outcome.
test("Export all includes a healthy Dropbox-only conflict copy", async t => {
  const { runtime, destinations, server } = await setup(t, null);
  const current = await makeSet(destinations[0], [{ path: "SKY-VM.001", data: bytes("current"), modifiedAt: 100 }]);
  const alternative = await changed(current, "only copy of divergent completed progress");
  await writeSnapshot(server, await makeSnapshot(current));
  await writeSnapshot(server, await makeSnapshot(alternative, [], false));
  assert.deepEqual((await runtime.listDropboxBackups(current.destination)).map(x => x.hash), [alternative.hash]);
  const { sets: exported, issues } = await runtime.collectSaveExport(browserBackup(destinations));
  assert.deepEqual(issues, []);
  const roundTrip = await readSaveImport([await exportScummvmSaves(exported)], destinations);
  assert.deepEqual(roundTrip.map(set => set.hash), [current.hash, alternative.hash]);
});

test("a missing previously evicted edition leaves sync and export visibly incomplete", async t => {
  const { runtime, destinations, server } = await setup(t, "only copy synced before upgrade", catalog);
  await runtime.syncDropbox();
  const [sky] = (await activeSets(destinations)).sets;
  const empty = await makeSet(sky.destination, []);
  await activate(destinations, [empty], () => {}, { explicit: false });
  await syncStore.put({ id: key("evicted", sky.destination.key), hash: sky.hash });
  assert.ok(server.files.delete(`${await saveProfileId(sky)}.zip`));
  const queen = await makeSet(destinations[1], [{ path: "queen.s01", data: bytes("unrelated save"), modifiedAt: 100 }]);
  await activate(destinations, [queen], () => {});
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().verified, false);
  assert.match(runtime.getDropboxState().message, /No current Dropbox saves/);
  const { sets, issues } = await runtime.collectSaveExport(browserBackup(destinations));
  assert.ok(sets.some(set => set.hash === queen.hash));
  assert.match(issues.join(" "), /No current save.*sky/i);
  await assert.rejects(prepareDropboxLaunch(sky.destination.key, skyGame), /could not be verified|restore this game/);
});

test("a newer explicit import remains current and the superseded queued copy stays recoverable", async t => {
  const { runtime, destinations, server } = await setup(t, "last synced");
  await launchAndWait(runtime);
  const [before] = (await activeSets(destinations)).sets;
  const profile = await saveProfileId(before);
  const pending = await changed(before, "earlier completed outbox save");
  const imported = await changed(before, "later manual import");
  await syncStore.put({ id: key("pending", profile), profile, set: pending });
  await activate(destinations, [imported]);
  assert.equal((await activeSets(destinations)).sets[0].hash, imported.hash);
  await launchAndWait(runtime);
  assert.equal((await activeSets(destinations)).sets[0].hash, imported.hash);
  const head = (await createSaveCollection(server)).head(profile);
  assert.equal(head.active, imported.hash);
  assert.ok(head.alternatives.includes(pending.hash));
});

test("export captures the working copy after its tracking snapshot, including overlapping restores", async t => {
  const { runtime, destinations, server } = await setup(t, "original browser save");
  await launchAndWait(runtime);
  const [original] = (await activeSets(destinations)).sets;
  const incoming = await changed(original, "new Dropbox current copy");
  await writeSnapshot(server, await makeSnapshot(incoming));
  const { sets, issues } = await runtime.collectSaveExport(async () => {
    await launchAndWait(runtime);
    return browserBackup(destinations)();
  });
  assert.deepEqual(issues, []);
  assert.deepEqual(sets.map(set => [set.hash, Boolean(set.id)]), [[incoming.hash, false]]);
});

test("a damaged recovery ZIP warns without blocking healthy uploads or export", async t => {
  const { runtime, destinations, server } = await setup(t, "healthy working save", catalog);
  const [working] = (await activeSets(destinations)).sets;
  const bad = `${await saveProfileId({destination:destinations[1]})}-${"a".repeat(64)}.zip`;
  server.files.set(bad, new Blob(["synthetic invalid ZIP"]));
  await runtime.syncDropbox();
  assert.equal(server.uploads, 1);
  assert.equal(runtime.getDropboxState().verified, false);
  assert.match(runtime.getDropboxState().message, /recovery ZIP.*could not be verified/);
  const { sets, issues } = await runtime.collectSaveExport(browserBackup(destinations));
  assert.ok(sets.some(set => set.hash === working.hash));
  assert.match(issues.join(" "), /recovery ZIP.*could not be verified/);
});

test("a large local edition remains available while healthy editions finish syncing", async t => {
  const { runtime, destinations, server } = await setup(t, null, catalog);
  const giant = await makeSet(destinations[0], [
    { path: "SKY-VM.SAV", data: new Uint8Array(32*1024*1024).fill(1), modifiedAt: 100 },
    { path: "SKY-VM.001", data: new Uint8Array(32*1024*1024).fill(2), modifiedAt: 100 },
  ]);
  const healthy = await makeSet(destinations[1], [{ path: "queen.s01", data: bytes("ordinary save"), modifiedAt: 100 }]);
  const portable = await exportScummvmSaves([giant, healthy]);
  const imported = await readSaveImport([portable], destinations);
  await activate(destinations, imported, () => {});
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().phase, "waiting");
  assert.match(runtime.getDropboxState().message, /64 MiB|Could not sync/);
  assert.equal(server.uploads, 1);
  assert.ok(server.files.has(`${await saveProfileId(healthy)}.zip`));
  assert.equal(await syncStore.get(key("pending", await saveProfileId(healthy))), undefined);
  assert.equal((await syncStore.get(key("pending", await saveProfileId(giant)))).set.hash, giant.hash);
});

test("an explicit restore clears the replaced edition’s old interrupted-write marker", async t => {
  const { runtime, destinations, server } = await setup(t, "last synced");
  await launchAndWait(runtime);
  const [before] = (await activeSets(destinations)).sets;
  await updateActive("scummweb.continue.v1:catalog:sky", {
    schemaVersion: 1, destinationKey: "catalog:sky", target: "sky", engineId: "sky", gameId: "sky", pending: ["SKY-VM.001"],
  });
  const replacement = await changed(before, "verified chosen backup");
  await activate(destinations, [replacement]);
  assert.equal((await activeSets(destinations)).sets[0].hash, replacement.hash);
  const markers=readIncompleteSaveWrites(await openSaveStorage(),destinations);
  assert.deepEqual(markers, []);
  await runtime.syncDropbox();
  assert.equal((await createSaveCollection(server)).head(await saveProfileId(before)).active, replacement.hash);
  assert.equal(runtime.getDropboxState().verified, true);
});

test("export never promotes a persisted incomplete write", async t => {
  const { runtime, destinations, storage } = await setup(t, "persisted partial native slot");
  storage.removeItem(connectionKey);
  await updateActive("scummweb.continue.v1:catalog:sky", {
    schemaVersion: 1, destinationKey: "catalog:sky", target: "sky", engineId: "sky", gameId: "sky", pending: ["SKY-VM.001"],
  });
  const { sets } = await activeSets(destinations);
  assert.equal(readIncompleteSaveWrites(await openSaveStorage(),destinations,sets)[0].files[0].exists,true);
  const backup = await runtime.collectSaveExport(browserBackup(destinations));
  assert.deepEqual(backup.sets, []);
  assert.match(backup.issues.join(" "), /interrupted write/);
});

test("same-content writes with updated timestamps publish the new metadata", async t => {
  const { runtime, destinations, server } = await setup(t, "byte-identical save");
  await launchAndWait(runtime);
  const [before] = (await activeSets(destinations)).sets;
  const profile=await saveProfileId(before);
  const newTime=999999;
  const touched = { ...before, files: before.files.map(file => ({ ...file, modifiedAt: newTime })) };
  assert.equal(await identifySet(touched),before.hash);
  const collection=await createSaveCollection(server);
  const head=collection.head(profile);
  const uploadCount=server.uploads;
  await collection.publish({ profile, local: touched, base: before.hash, baseTips: head.tips });
  const after = await readSnapshot(collection, profile, before.hash);
  assert.equal(server.uploads, uploadCount + 1);
  assert.equal(after.files[0].modifiedAt, newTime);
});

test("storage pressure preserves browser bytes when Dropbox deletes current during a sync pass", async t => {
  const { runtime, destinations, server } = await setup(t, "last current copy");
  await runtime.syncDropbox();
  const [before] = (await activeSets(destinations)).sets;
  const name = `${await saveProfileId(before)}.zip`;
  const list = server.list.bind(server);
  let deleted = false;
  server.list = async () => {
    const listed = await list();
    if (!deleted) deleted = server.files.delete(name);
    return deleted && !server.files.has(name) ? listed.filter(path => path !== name) : listed;
  };
  navigator.storage = { estimate: async () => ({ usage: 1024, quota: 1024 }) };
  await runtime.syncDropbox();
  assert.ok(deleted);
  assert.equal((await activeSets(destinations)).sets[0].hash, before.hash);
  assert.equal(await syncStore.get(key("evicted", before.destination.key)), undefined);
});

test("a clean-browser import keeps a single active copy locally and in Dropbox", async t => {
  const { runtime, destinations, server } = await setup(t, null);
  const imported = await makeSet(destinations[0], [{ path: "SKY-VM.001", data: bytes("the one imported copy"), modifiedAt: 100 }]);
  await activate(destinations, [imported]);
  assert.equal((await activeSets(destinations)).sets[0].hash, imported.hash);
  assert.deepEqual(await readStoredSets(), []);
  await runtime.syncDropbox();
  const profile = await saveProfileId(imported);
  assert.deepEqual([...server.files.keys()], [`${profile}.zip`]);
  for (const archive of server.files.values()) assert.equal((await readBackup(archive))[0].hash, imported.hash);
});

test("online Continue restores newer progress already discovered for the selected edition", async t => {
  const contents = "older device progress";
  const { runtime, destinations, server } = await setup(t, contents);
  await launchAndWait(runtime);
  await nativeIndex(contents);
  const [local] = (await activeSets(destinations)).sets;
  const newer = await changed(local, "newer progress uploaded by another device");
  await writeSnapshot(server, await makeSnapshot(newer));
  await runtime.syncDropbox();
  const requests = [];
  server.onRequest = request => requests.push(request);
  await prepareDropboxLaunch(local.destination.key, skyGame);
  assert.ok(requests.some(({ op }) => op === "download"));
  assert.equal((await activeSets(destinations)).sets[0].hash, newer.hash);
});

test("Continue with an intact local save does not wait for a fresh Dropbox check", async t => {
  const contents = "playable browser progress";
  const { runtime, destinations, server } = await setup(t, contents);
  await launchAndWait(runtime);
  await nativeIndex(contents);
  const sharedRuntime = await import("../app/dropbox/runtime.mjs");
  const { promise: checking, resolve: started } = Promise.withResolvers();
  const { promise: hold, resolve: release } = Promise.withResolvers();
  server.onRequest = async ({ op }) => { if (op === "list") { started(); await hold; } };
  const flight = sharedRuntime.syncDropbox({ beforeLaunch: true, launchDestinationKey: destinations[0].key });
  await checking;
  const launch = prepareDropboxLaunch(destinations[0].key, skyGame);
  let deadline;
  try {
    const result = await Promise.race([launch.then(() => "ready"), new Promise(resolve => {
      deadline = setTimeout(() => resolve("blocked"), 500);
    })]);
    assert.equal(result, "ready");
    assert.equal(sharedRuntime.getDropboxState().checking, true);
  } finally {
    clearTimeout(deadline);
    release();
    await Promise.all([flight, launch]);
  }
});

test("cold Continue restores the selected game while an unrelated ZIP is stalled", async t => {
  const { runtime, destinations, server } = await setup(t, null, catalog);
  const unrelated = await makeSet(destinations[0], [{ path: "SKY-VM.001", data: bytes("unrelated progress"), modifiedAt: 100 }]);
  const selected = await makeSet(destinations[1], [{ path: "queen.s01", data: bytes("selected progress"), modifiedAt: 100 }]);
  const unrelatedName = `${(await writeSnapshot(server, await makeSnapshot(unrelated))).id}.zip`;
  const selectedName = `${(await writeSnapshot(server, await makeSnapshot(selected))).id}.zip`;
  const { promise: entered, resolve: enter } = Promise.withResolvers();
  const { promise: hold, resolve: release } = Promise.withResolvers();
  const downloads = [];
  server.onRequest = async ({ op, name }) => {
    if (op !== "download") return;
    downloads.push(name);
    if (name === unrelatedName) { enter(); await hold; }
  };
  const launch = runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: selected.destination.key });
  try {
    await Promise.race([launch, entered.then(() => assert.ok(downloads.includes(selectedName)))]);
    assert.equal(downloads[0], selectedName);
    await launch;
    assert.equal((await activeSets(destinations)).sets[0].hash, selected.hash);
  } finally { release(); await Promise.all([launch, runtime.syncDropbox()]); }
});

test("a featured game's completed check lets Continue open while another game is still syncing", async t => {
  const { runtime, destinations, server } = await setup(t, null, catalog);
  const featured = await makeSet(destinations[0], [{ path: "SKY-VM.001", data: bytes("featured progress"), modifiedAt: 100 }]);
  const other = await makeSet(destinations[1], [{ path: "queen.s01", data: bytes("background progress"), modifiedAt: 100 }]);
  const featuredName = `${(await writeSnapshot(server, await makeSnapshot(featured))).id}.zip`;
  const otherName = `${(await writeSnapshot(server, await makeSnapshot(other))).id}.zip`;
  const { promise: otherStarted, resolve: startOther } = Promise.withResolvers();
  const { promise: hold, resolve: release } = Promise.withResolvers();
  const downloads = [];
  server.onRequest = async ({ op, name }) => {
    if (op !== "download") return;
    downloads.push(name);
    if (name === otherName) { startOther(); await hold; }
  };
  const background = runtime.syncDropbox();
  let launch;
  const signal = new AbortController().signal;
  try {
    await otherStarted;
    await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: featured.destination.key, featured: true, signal });
    assert.ok(downloads.includes(featuredName));
    assert.deepEqual((await activeSets(destinations)).sets, []);
    assert.equal(runtime.getDropboxState().checking, true);
    launch = runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: featured.destination.key });
    let deadline;
    try {
      const outcome = await Promise.race([
        launch.then(() => "ready"),
        new Promise(resolve => { deadline = setTimeout(() => resolve("waiting for sync"), 1000); }),
      ]);
      assert.equal(outcome, "ready");
      assert.equal((await activeSets(destinations)).sets[0].hash, featured.hash);
    } finally { clearTimeout(deadline); }
    assert.equal(runtime.getDropboxState().checking, true);
  } finally { release(); await Promise.allSettled([background, launch, runtime.syncDropbox()]); }
});

test("unchanged featured saves reuse the Dropbox session and verify with two listings", async t => {
  const { runtime, destinations, server } = await setup(t);
  await runtime.syncDropbox();
  const requests = [];
  server.onRequest = ({ op }) => requests.push(op);
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: destinations[0].key, featured: true });
  assert.deepEqual(requests, ["list", "list"]);
  assert.equal(runtime.getDropboxState().verified, true);
});

test("the final featured save listing catches a newer revision before Continue", async t => {
  const { runtime, destinations, server } = await setup(t, null);
  const old = await makeSet(destinations[0], [{ path: "SKY-VM.001", data: bytes("old cloud save"), modifiedAt: 100 }]);
  const latest = await changed(old, "new cloud save");
  await writeSnapshot(server, await makeSnapshot(old));
  const newer = await makeSnapshot(latest);
  let listings = 0;
  server.onRequest = async ({ op }) => {
    if (op === "list" && ++listings === 2) await writeSnapshot(server, newer);
  };
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: old.destination.key, featured: true });
  assert.deepEqual((await activeSets(destinations)).sets, []);
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: old.destination.key });
  assert.equal((await activeSets(destinations)).sets[0].hash, latest.hash);
  assert.equal(runtime.getDropboxState().verified, true);
});

test("a fresh Dropbox revision invalidates the featured game's earlier check", async t => {
  const { runtime, destinations, server } = await setup(t, null);
  const first = await makeSet(destinations[0], [{ path: "SKY-VM.001", data: bytes("first device save"), modifiedAt: 100 }]);
  const newer = await changed(first, "newer device save");
  await writeSnapshot(server, await makeSnapshot(first));
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: first.destination.key, featured: true });
  assert.deepEqual((await activeSets(destinations)).sets, []);
  await writeSnapshot(server, await makeSnapshot(newer));
  await runtime.syncDropbox();
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: first.destination.key });
  assert.equal((await activeSets(destinations)).sets[0].hash, newer.hash);
});

test("a connected offline browser can export its own saves without contacting Dropbox", async t => {
  const { runtime, destinations, server } = await setup(t, "available on the browser while offline");
  await runtime.syncDropbox();
  server.offline = true;
  const { sets } = await activeSets(destinations);
  assert.equal((await readSaveImport([await exportScummvmSaves(sets)], destinations))[0].hash, sets[0].hash);
  await assert.rejects(runtime.collectSaveExport(browserBackup(destinations)), /Offline|Could not sync/);
  const available = await runtime.collectSaveExport(browserBackup(destinations), { localOnly: true });
  assert.equal((await readSaveImport([await exportScummvmSaves(available.sets)], destinations))[0].hash, sets[0].hash);
});

test("the edition transport honors Retry-After across repeated requests", async () => {
  let requests = 0;
  const transport = createEditionTransport({ token: "synthetic-token", fetcher: async () => {
    requests++;
    return new Response("limited", { status: 429, headers: { "Retry-After": "120" } });
  } });
  await assert.rejects(transport.list, /is limiting save requests/);
  await assert.rejects(transport.list, /is limiting save requests/);
  assert.equal(requests, 1);
});

test("the edition transport recognizes Dropbox storage limits when creating folders or uploading saves", async () => {
  const failures = [
    ["create_folder_v2", { path: { ".tag": "insufficient_space" } }],
    ["upload", { path: { reason: { ".tag": "member_folder_insufficient_space" } } }],
    ["upload", { reason: { ".tag": "team_folder_insufficient_space" } }],
  ];
  for (const [operation, details] of failures) {
    const transport = createEditionTransport({ token: "synthetic-token", fetcher: async url => {
      if (url.endsWith(`/${operation}`)) {
        return Response.json({ error: { ".tag": "path", ...details } }, { status: 409 });
      }
      assert.ok(url.endsWith("/create_folder_v2"));
      return Response.json({ metadata: {} });
    } });
    await assert.rejects(transport.upload(`${"a".repeat(64)}.zip`, new Blob(["synthetic ZIP"])), { kind: "dropbox-full" });
  }
});

test("failed on-exit autosave reports failure to the player route", async () => {
  const scope = {
    localStorage: { getItem: () => null }, setTimeout, clearTimeout,
    __scummwebAutosaves: { canCapture: () => true, due: () => false, save: () => false },
    __scummwebDiagnosticSaves: { supported: () => true, begin: () => true, finish: error => ({ error }) },
  };
  installPlayerControls(scope);
  const exit = scope.scummwebPlayerControls.saveOnExit();
  assert.equal(scope.__scummwebAgentBoundary(true, 99, 0, scope.__scummwebPlayerAutosaveDue()), 1);
  scope.__scummwebAgentSaveResult("synthetic native write failure");
  assert.equal(await exit, false);
});

test("a damaged current ZIP prevents an empty launch on a fresh browser", async t => {
  const { runtime, destinations, server } = await setup(t, null);
  const [destination] = destinations;
  const profile = await saveProfileId({ destination });
  server.files.set(`${profile}.zip`, new Blob(["synthetic invalid current ZIP"]));
  await assert.rejects(prepareDropboxLaunch(destination.key, skyGame), /could not verify the current saves/);
  assert.equal((await activeSets(destinations)).sets.length, 0);
  assert.equal(await runtime.requiresDropboxRestore(destination.key), false);
});

test("automatic import detects the restore tree limit before touching active or recovery saves", async t => {
  const { destinations } = await setup(t, "existing local save");
  const before = await activeSets(destinations);
  const files = Array.from({ length: 950 }, (_, index) => ({
    path: [`folder-${index}`, ...Array(20).fill("nested"), "file.001"].join("/"),
    data: bytes("save"), modifiedAt: 100,
  }));
  const set = await makeSet(destinations[0], files);
  const roundTrip = await readSaveImport([await exportScummvmSaves([set])], destinations);
  assert.equal(roundTrip[0].files.length, files.length);
  await assert.rejects(activate(destinations, roundTrip, () => assert.fail("invalid imports must not preserve backups")), /too many save directories/);
  assert.deepEqual(await activeSets(destinations), before);
});

test("a deleted Dropbox ZIP is recreated if its browser copy is still present", async t => {
  const { runtime, destinations, server } = await setup(t, "still present in the browser");
  await runtime.syncDropbox();
  const [set] = (await activeSets(destinations)).sets;
  const cloudName = `${await saveProfileId(set)}.zip`;
  assert.ok(server.files.delete(cloudName));
  await runtime.syncDropbox();
  assert.ok(server.files.has(cloudName));
  assert.equal(runtime.getDropboxState().verified, true);
});

test("an autosave ZIP contains native desktop slot and companion bytes and reimports only the web copy", async t => {
  const { destinations } = await setup(t, null);
  const checkpoint = encodeAutosave({
    ...skyGame, slot: 1, savedAt: 1760000000000, files: [
      { name: "SKY-VM.001", data: bytes("native slot bytes") },
      { name: "SKY-VM.SAV", data: bytes("native companion bytes") },
    ],
  });
  const set = await makeSet(destinations[0], [{
    path: ".scummweb-autosave.0", data: bytes(checkpoint), modifiedAt: 1760000000000,
  }]);
  const archive = await exportScummvmSaves([set]);
  const zip = new ZipReader(new BlobReader(archive));
  try {
    const entries = await zip.getEntries();
    assert.deepEqual(entries.map(entry => entry.filename.split("/").at(-1)), [".scummweb-autosave.0", "SKY-VM.001", "SKY-VM.SAV"]);
    assert.ok(entries[1].filename.startsWith("Desktop ScummVM checkpoints/"));
    assert.deepEqual(await entries[1].getData(new Uint8ArrayWriter()), bytes("native slot bytes"));
    assert.deepEqual(await entries[2].getData(new Uint8ArrayWriter()), bytes("native companion bytes"));
  } finally { await zip.close(); }
  assert.equal((await readSaveImport([archive], destinations))[0].hash, set.hash);
  const deviceArchive = await exportScummvmSaves([set], { includeDesktopCheckpoints: false });
  assert.ok(deviceArchive.size < archive.size);
  assert.equal((await readSaveImport([deviceArchive], destinations))[0].hash, set.hash);
});

test("legacy recovery ZIPs written in another locale stay readable and are not uploaded twice", async t => {
  const { destinations, server } = await setup(t, null);
  const paths = ["a.s01", "z.s01", "ä.s01"];
  const nativeOrder = paths.toSorted((a, b) => a.localeCompare(b));
  const otherLocale = ["sv", "en"].find(locale => paths.toSorted((a, b) => a.localeCompare(b, locale)).join() !== nativeOrder.join());
  assert.ok(otherLocale);
  const files = paths.toSorted((a, b) => a.localeCompare(b, otherLocale))
    .map(path => ({ path, data: bytes(path), modifiedAt: 100 }));
  const legacy = { destination: { ...destinations[0], isolated: true }, files };
  const legacyHash = await identifySet(legacy, { manifestOrder: true });
  const localHash = await identifySet(legacy);
  assert.notEqual(legacyHash, localHash);
  const profile = await saveProfileId(legacy);
  const name = `${profile}-${legacyHash}.zip`;
  await writeSnapshot(server, { id: name.slice(0, -4), set: { ...legacy, hash: legacyHash }, active: false });
  const collection = await createSaveCollection(server);
  assert.equal(collection.hasDamagedArchives(), false);
  assert.equal((await collection.snapshot(profile, localHash)).hash, localHash);
  await collection.stage({ profile, local: null, alternatives: [{ ...legacy, hash: localHash }] });
  assert.deepEqual([...server.files.keys()], [name]);
});

test("a second device adopts updated timestamps without uploading the stale times again", async t => {
  const { runtime, destinations, server } = await setup(t, "same content on both devices");
  await launchAndWait(runtime);
  const [before] = (await activeSets(destinations)).sets;
  const time = before.files[0].modifiedAt + 65000;
  const remote = { ...before, files: before.files.map(file => ({ ...file, modifiedAt: time })) };
  await writeSnapshot(server, await makeSnapshot(remote));
  const writes = server.uploads;
  await launchAndWait(runtime);
  assert.equal((await activeSets(destinations)).sets[0].files[0].modifiedAt, time);
  assert.equal(server.uploads, writes);
  assert.equal(runtime.getDropboxState().verified, true);
});

test("an import made before connecting Dropbox cannot replace an established cloud copy", async t => {
  const { runtime, destinations, server } = await setup(t, null);
  const local = await makeSet(destinations[0], [{ path: "SKY-VM.001", data: bytes("previous browser-only import"), modifiedAt: 100 }]);
  const cloud = await changed(local, "another device’s current progress");
  await activate(destinations, [local], undefined, { importAccount: null });
  await writeSnapshot(server, await makeSnapshot(cloud));
  await launchAndWait(runtime);
  assert.equal((await activeSets(destinations)).sets[0].hash, cloud.hash);
  const head = (await createSaveCollection(server)).head(await saveProfileId(local));
  assert.equal(head.active, cloud.hash);
  assert.deepEqual(head.alternatives, [local.hash]);
});

test("export keeps a queue entry as recovery when the browser has just restored cloud current", async t => {
  const { runtime, destinations, server } = await setup(t, "previously synced");
  await launchAndWait(runtime);
  const [before] = (await activeSets(destinations)).sets;
  const pending = await changed(before, "earlier divergent outbox");
  const current = await changed(before, "verified current across devices");
  const profile = await saveProfileId(before);
  const id = key("pending", profile);
  await syncStore.put({ id, profile, set: pending });
  await writeSnapshot(server, await makeSnapshot(pending, [], false));
  await writeSnapshot(server, await makeSnapshot(current));
  const backup = await runtime.collectSaveExport(async () => {
    await activate(destinations, [current], () => {}, { explicit: false });
    await syncStore.remove(id);
    return browserBackup(destinations)();
  });
  assert.deepEqual(backup.sets.map(set => [set.hash, Boolean(set.id)]), [[current.hash, false], [pending.hash, true]]);
});
