import assert from "node:assert/strict";
import test from "node:test";
import { connectionKey, maxBackupBytes, sessionKey } from "../app/dropbox/client.mjs";
import { createNativeCloudClient } from "../app/cloud/native-client.mjs";
import { activityCacheKey } from "../app/game-player/activity.mjs";
import { saveGameSources } from "../app/game-sources.mjs";
import { dropboxEnabled, prepareDropboxLaunch, reportDropboxSave } from "../app/dropbox/bridge.mjs";
import { captureFilesystem, initializeSaveEdition } from "../app/save-backups/filesystem.mjs";
import { publishProfile, readSnapshot, saveProfileId } from "../app/dropbox/protocol.mjs";
import { createEditionCollection as createSaveCollection } from "../app/dropbox/edition-collection.mjs";
import { recordKey } from "../app/dropbox/local-cache.mjs";
import { setHeroSaveOrder, slideshowSaveOrder } from "../app/dropbox/hero-save-order.mjs";
import { recordRecentGameStorage } from "../app/recent-game-storage.mjs";
import { openSaveStorage } from "../web-shell/save-storage.mjs";
import { editionKey, editionLockName, readSaveTree, saveLaunchBlocked, saveLockName } from "../web-shell/save-editions.mjs";
import { syncStore } from "../app/dropbox/store.mjs";
import { applyImport, exportBackup, getActiveSaveSets, getSaveDestinations, identifySet, preserveSets, readBackup, readStoredSets } from "../app/save-backups/backups.mjs";
import { exportScummvmSaves, readSaveImport } from "../app/save-backups/scummvm-transfer.mjs";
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
async function readNode(server, id) {
  const [set] = await readBackup(await server.download(`${id}.zip`));
  return { set };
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

test("the three latest games remain local and Continue restores a verified older edition on demand", async t => {
  const catalog = ["sky", "queen", "lure", "drascula", "dreamweb-cd"].map(target => ({ target, displayTitle: target }));
  const { runtime, destinations, server, locks } = await setup(t, null, catalog);
  const storage = await openSaveStorage();
  const expected = new Map();
  const rows = [];
  for (const destination of destinations.filter(({ key }) => key !== "shared")) {
    const set = { destination: { ...destination, isolated: true },
      files: [{ path: "save.001", data: bytes(destination.key), modifiedAt: 123 }] };
    set.hash = await identifySet(set);
    expected.set(destination.key, set);
    rows.push({ set, destinationKey: destination.key, choice: "imported" });
    await recordRecentGameStorage(destination.key);
  }
  await applyImport({ storage, destinations, revision: storage.revision, initialConfig: "[scummvm]\n", rows });
  locks.busy = "shared";
  await runtime.syncDropbox();
  assert.equal((await activeSets(destinations)).sets.length, 5, "a running player keeps the save tree pinned");
  locks.busy = false;
  await runtime.syncDropbox();
  const [sky, queen, ...recent] = [...expected.keys()];
  const localKeys = async () => (await getActiveSaveSets(await openSaveStorage(), destinations, { includeDeleted: true }))
    .sets.map(({ destination }) => destination.key).sort();
  assert.deepEqual(await localKeys(), recent.toSorted());
  for (const destinationKey of [sky, queen]) {
    const set = expected.get(destinationKey);
    const profile = await saveProfileId(set);
    assert.deepEqual((await readNode(server, profile)).set.files, set.files);
    assert.equal((await syncStore.get(key("evicted", destinationKey))).hash, set.hash);
    assert.equal(await syncStore.get(key("pending", profile)), undefined);
  }
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: sky, featured: true });
  assert.deepEqual(await localKeys(), recent.toSorted(), "featuring a game does not restore its browser files");
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: sky });
  assert.deepEqual((await activeSets(destinations)).sets.find(({ destination }) => destination.key === sky).files,
    expected.get(sky).files);
  assert.equal(await syncStore.get(key("evicted", sky)), undefined);
  await recordRecentGameStorage(sky);
  await runtime.syncDropbox();
  assert.deepEqual(await localKeys(), [sky, ...recent.slice(1)].toSorted());
});

test("a cold save stays in the browser until its exact current Dropbox copy is verified", async t => {
  const { runtime, destinations, server } = await setup(t);
  await runtime.syncDropbox();
  const [before] = (await activeSets(destinations)).sets;
  const profile = await saveProfileId(before);
  const name = `${profile}.zip`;
  const receipt = key("evicted", before.destination.key);
  await recordRecentGameStorage("catalog:queen");
  const fetchDropbox = server.editionFetch.bind(server);
  let corrupt = true;
  server.editionFetch = (url, options, fallback) => {
    if (corrupt && url.endsWith("/2/files/download") && JSON.parse(options.headers["Dropbox-API-Arg"]).path === `/saves-v2/${name}`) {
      return Response.json({ error_summary: "path/not_found/" }, { status: 409 });
    }
    return fetchDropbox(url, options, fallback);
  };
  await runtime.syncDropbox();
  assert.equal((await activeSets(destinations)).sets[0].hash, before.hash);
  assert.equal(await syncStore.get(receipt), undefined);
  corrupt = false;
  await runtime.syncDropbox();
  assert.equal((await activeSets(destinations)).sets.length, 0);
  assert.equal((await syncStore.get(receipt)).hash, before.hash);
});

test("a current Dropbox session starts the native helper only for a native operation", async t => {
  const { server } = await setup(t, null);
  const id = "native/dropbox/" + account;
  await syncStore.put({ ...await syncStore.get(id), refreshAfter: Date.now() + 60_000 });
  const requests = [];
  server.onRequest = ({ op }) => requests.push(op);
  const transport = await createNativeCloudClient({ accountId: account });
  try {
    await transport.editionTransport().list();
    assert.deepEqual(requests, ["list"]);
    await transport.list();
    assert.deepEqual(requests, ["list", "init", "list"]);
  } finally { transport.close(); }
});

for (const concurrentRenewal of [false, true]) {
  test(`an expired HTTP session ${concurrentRenewal ? "cannot invalidate a newer renewal" : "renews through the native helper on retry"}`, async t => {
    const { server } = await setup(t, null);
    const id = "native/dropbox/" + account;
    const original = { ...await syncStore.get(id), refreshAfter: Date.now() + 60_000 };
    const renewed = { ...original, refreshAfter: original.refreshAfter + 60_000 };
    await syncStore.put(original);
    const requests = [];
    server.onRequest = ({ op }) => requests.push(op);
    const transport = await createNativeCloudClient({ accountId: account });
    const fixtureFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => {
        if (concurrentRenewal) await syncStore.put(renewed);
        return new Response(null, { status: 401 });
      };
      await assert.rejects(transport.editionTransport().list(), { kind: "expired" });
      assert.equal((await syncStore.get(id)).refreshAfter, concurrentRenewal ? renewed.refreshAfter : 0);
    } finally { globalThis.fetch = fixtureFetch; transport.close(); }
    const retried = await createNativeCloudClient({ accountId: account });
    retried.close();
    assert.deepEqual(requests, concurrentRenewal ? [] : ["init", "refresh"]);
  });
}

test("the native bridge lists more than 10,000 archived saves without downloading or pruning them", async (t) => {
  const { server } = await setup(t, null);
  const archive = new Blob(["list-only fixture"]);
  for (let index = 0; index < 10001; index++) server.files.set(`${index.toString(16).padStart(64, "0")}.zip`, archive);
  const transport = await createNativeCloudClient({ accountId: account });
  try {
    const names = await transport.list();
    assert.equal(names.length, 10001);
    assert.deepEqual(names, [...server.files.keys()]);
    assert.equal(server.uploads, 0);
  } finally { transport.close(); }
});

test("Dropbox verifies downloaded bytes when the native listing rounds their size", async (t) => {
  const { server } = await setup(t, null);
  const name = `${"a".repeat(64)}.zip`;
  const body = new Blob([new Uint8Array(1_474_402)]);
  const listed = body.slice();
  Object.defineProperty(listed, "size", { value: 1_474_400 });
  server.files.set(name, listed);
  const revision = "123456789";
  server.revision = () => revision;
  await syncStore.put({ id: "native/dropbox/" + account, config: "[cloud]\nstorage_Dropbox_access_token=synthetic\n" });
  let responseRevision = revision;
  let responseBody = body;
  let responseSize = body.size;
  globalThis.fetch = async () => new Response(responseBody, {
    headers: { "Dropbox-API-Result": JSON.stringify({ name, rev: responseRevision, size: responseSize }) },
  });

  const transport = await createNativeCloudClient({ accountId: account });
  try {
    await transport.list();
    assert.equal(transport.size(name), 1_474_400);
    assert.equal((await transport.download(name)).size, body.size);

    responseRevision = "abcdef012";
    await assert.rejects(transport.download(name), { kind: "changed" });

    responseRevision = revision;
    responseBody = body.slice(0, body.size - 1);
    await assert.rejects(transport.download(name), /incomplete save download/);

    responseSize = maxBackupBytes + 1;
    await assert.rejects(transport.download(name), /invalid save metadata/);
  } finally { transport.close(); }
});

test("an unconnected browser never syncs or blocks launch", async (t) => {
  const { storage, runtime, server, destinations } = await setup(t);
  const set = (await activeSets(destinations)).sets[0];
  storage.removeItem(connectionKey);
  const before = new Map(storage.values);
  server.onRequest = () => assert.fail("Dropbox requests require an existing connection");
  assert.equal(dropboxEnabled(), false);
  await prepareDropboxLaunch("catalog:sky");
  reportDropboxSave(new Proxy({}, { get() { assert.fail("disconnected sync must not capture the player"); } }), {});
  await runtime.queuePlayerSave(set);
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  assert.equal(server.files.size, 0);
  assert.deepEqual(await syncStore.all(key("pending", "")), []);
  assert.deepEqual(storage.values, before);
});

test("an existing connection uploads on a plain URL and ignores old preview values", async (t) => {
  const { runtime, server } = await setup(t);
  assert.equal(location.search, "");
  assert.equal(dropboxEnabled(), true);
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().verified, true);
  assert.ok(server.uploads > 0);
  for (const search of ["?dropbox=true", "?dropbox=false"]) {
    location.search = search;
    assert.equal(dropboxEnabled(), true);
    await runtime.syncDropbox();
    assert.equal(runtime.getDropboxState().verified, true);
  }
});

test("activity uses the scoped Dropbox session without blocking play and disconnect cancels it", async (t) => {
  const { runtime, storage } = await setup(t, null);
  await syncStore.put({ id: "native/dropbox/" + account, config: "[cloud]\nstorage_Dropbox_access_token=test-token\n" });
  const fetchCatalog = globalThis.fetch;
  let request;
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  globalThis.fetch = async (url, options) => {
    if (url === "https://content.dropboxapi.com/2/files/download") {
      request = options;
      started();
      return new Promise((_, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      });
    }
    return fetchCatalog(url, options);
  };
  await runtime.syncDropbox({ beforeLaunch: true });
  await ready;
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.equal(request.headers.Authorization, "Bearer test-token");
  await runtime.disconnectDropbox();
  assert.ok(request.signal.aborted);
  assert.equal(storage.getItem(activityCacheKey), null);
});

test("first sync migrates a cold legacy library before uploading active and preserved saves", async (t) => {
  const { storage, runtime, destinations, idb, server } = await setup(t);
  const before = await getActiveSaveSets(storage, destinations);
  const preserved = { ...before.sets[0], files: [{ path: "SKY-VM.002", data: bytes("old preserved"), modifiedAt: 90 }] };
  preserved.hash = await identifySet(preserved);
  await preserveSets([preserved]);
  const preservedProfile = await saveProfileId(preserved);
  await syncStore.put({ id: key("preserved", `${preservedProfile}/${preserved.hash}`), profile: preservedProfile, set: preserved });
  const originalRoot = storage.getItem("/");
  assert.ok(originalRoot, "the first sync must see the unmigrated browser filesystem");
  await runtime.syncDropbox({ beforeLaunch: true });
  assert.equal(runtime.getDropboxState().phase, "connected");
  const [active] = (await activeSets(destinations)).sets;
  assert.ok(active.files.some(file => file.path === "SKY-VM.001" && Buffer.from(file.data).equals(Buffer.from("browser progress"))));
  assert.equal(storage.getItem("/"), null);
  const [migration] = idb.databases.get("scummweb.active-saves").get("migration").values();
  assert.equal(migration.original.get("/"), originalRoot);
  assert.ok((await readStoredSets()).some(({ hash }) => hash === preserved.hash));
  const cloud = await createSaveCollection(server);
  const profile = await saveProfileId(active);
  const uploaded = await readSnapshot(cloud, profile, cloud.head(profile).active);
  assert.deepEqual(uploaded.files, active.files);
  assert.deepEqual((await readSnapshot(cloud, profile, preserved.hash)).files, preserved.files);
  assert.deepEqual(await syncStore.all(key("preserved", "")), []);
  assert.ok(idb.durability.filter(({ name, mode }) => name === "scummweb.dropbox-sync" && mode === "readwrite")
    .every(({ durability }) => durability === "strict"));
});

test("first sync restores a verified cloud slot instead of uploading a truncated legacy copy", async (t) => {
  const { storage, runtime, destinations, idb, server } = await setup(t, "long legacy save");
  const legacy = readSaveTree(storage, "");
  const { dataKey } = legacy.inode(legacy.files["SKY-VM.001"]);
  storage.setItem(dataKey, btoa("partial"));
  const verified = { destination: destinations[0],
    files: [{ path: "SKY-VM.001", data: bytes("intact cloud save"), modifiedAt: 90 }] };
  verified.hash = await identifySet(verified);
  await writeSnapshot(server, await makeSnapshot(verified));

  await launchAndWait(runtime);
  assert.equal(runtime.getDropboxState().verified, true);
  assert.deepEqual((await activeSets(destinations)).sets[0].files, verified.files);
  const [migration] = idb.databases.get("scummweb.active-saves").get("migration").values();
  assert.equal(migration.original.get(dataKey), btoa("partial"));
  assert.equal(server.uploads, 1, "only the initial intact cloud snapshot was uploaded");
});

test("offline native saves survive a new coordinator instance and resume without an exit handler", async (t) => {
  const { runtime, storage, destinations, server, locks } = await setup(t);
  await launchAndWait(runtime);
  const old = (await activeSets(destinations)).sets[0];
  const latest = { ...old, files: [{ path: "SKY-VM.001", data: bytes("latest completed bytes"), modifiedAt: 200 }] };
  latest.hash = await identifySet(latest);
  server.offline = true; locks.busy = true;
  await runtime.queuePlayerSave(latest);
  await runtime.syncDropbox();
  const profile = await saveProfileId(latest);
  assert.equal((await syncStore.get(key("pending", profile))).set.hash, latest.hash);
  // Simulate kill/reopen: transient state disappears; durable storage remains.
  // BrowserFS intentionally still holds the OLD bytes to test independent flushes.
  server.offline = false; locks.busy = false;
  const restarted = await import(`../app/dropbox/runtime.mjs?restart=${crypto.randomUUID()}`);
  await launchAndWait(restarted);
  assert.equal(restarted.getDropboxState().phase, "connected");
  assert.equal((await activeSets(destinations)).sets[0].hash, latest.hash);
  assert.equal(await syncStore.get(key("pending", profile)), undefined);
});

test("lost upload success replies retain the outbox until restart verifies publication", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t);
  server.failAfterUpload = true;
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().phase, "waiting");
  const set = (await activeSets(destinations)).sets[0], profile = await saveProfileId(set);
  assert.ok(await syncStore.get(key("pending", profile)));
  const restarted = await import(`../app/dropbox/runtime.mjs?restart=${crypto.randomUUID()}`);
  await restarted.syncDropbox({ beforeLaunch: true });
  assert.equal(await syncStore.get(key("pending", profile)), undefined);
  assert.equal(restarted.getDropboxState().phase, "connected");
});

test("a clean browser restores cloud progress before the launch gate completes", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t, null);
  let changes = 0;
  window.addEventListener("scummweb:saves-changed", () => { changes++; });
  const set = { destination: destinations[0], files: [{ path: "SKY-VM.001", data: bytes("from another device"), modifiedAt: 100 }] };
  set.hash = await identifySet(set);
  await publishProfile({ client: await createSaveCollection(server), profile: await saveProfileId(set), local: set });
  await runtime.syncDropbox();
  assert.deepEqual((await activeSets(destinations)).sets, []);
  assert.equal(await runtime.requiresDropboxRestore("catalog:sky"), true);
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  assert.equal((await activeSets(destinations)).sets[0].hash, set.hash);
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  assert.equal(changes, 1, "an actual restore notifies the library once");
});

test("successive restores retain one current ZIP and use Dropbox revisions for older saves", async (t) => {
  const { runtime, destinations, idb, server } = await setup(t, null);
  const destination = destinations[0];
  const versions = [];
  const revisions = [];
  for (const [index, contents] of ["first", "second", "third"].entries()) {
    const set = { destination, files: [{ path: "SKY-VM.001", data: bytes(contents), modifiedAt: 100 + index }] };
    set.hash = await identifySet(set);
    const node = await writeSnapshot(server, await makeSnapshot(set));
    versions.push(set);
    revisions.push(server.revision(node.id + ".zip"));
    await runtime.syncDropbox();
    assert.equal((await activeSets(destinations)).sets[0]?.hash, versions[index - 1]?.hash);
    await launchAndWait(runtime);
    assert.deepEqual((await activeSets(destinations)).sets[0].files, set.files);
  }
  assert.deepEqual(await readStoredSets(), []);
  assert.deepEqual(await syncStore.all(key("preserved", "")), []);
  const history = await syncStore.all(key("history", ""));
  assert.equal(history.length, 1);
  assert.ok(history.every(({ node }) => !("set" in node)));
  assert.equal(server.files.size, 1);
  assert.deepEqual(await runtime.listDropboxBackups(destination), []);
  assert.deepEqual((await readBackup(server.downloadRevision(revisions[0])))[0].files, versions[0].files);
  assert.deepEqual((await activeSets(destinations)).sets[0].files, versions[2].files);
  assert.equal(idb.databases.get("scummweb.save-backups").get("sets").size, 0);
});

test("storage pressure preserves working saves and completed outbox bytes", async t => {
  const { runtime, destinations, server } = await setup(t, "initial save");
  await runtime.syncDropbox();
  const [before] = (await activeSets(destinations)).sets;
  const profile = await saveProfileId(before);
  const next = await changedSet(before, "later durable progress");
  const pending = { id: key("pending", profile), profile, set: next };
  await syncStore.put(pending);
  navigator.storage = { estimate: async () => ({ usage: 1024, quota: 1024 }) };
  await runtime.syncDropbox();
  assert.deepEqual((await activeSets(destinations)).sets[0].files, before.files);
  assert.equal(await syncStore.get(key("evicted", before.destination.key)), undefined);
  assert.equal((await createSaveCollection(server)).head(profile).active, next.hash);
});

test("launch still restores a legacy cloud-only edition and clears its receipt", async t => {
  const sky = { target: "sky", engineId: "sky", gameId: "sky", displayTitle: "Beneath a Steel Sky" };
  const { runtime, destinations, server } = await setup(t, null, [sky]);
  const set = { destination: { ...destinations[0], isolated: true },
    files: [{ path: "SKY-VM.001", data: bytes("previously evicted"), modifiedAt: 100 }] };
  set.hash = await identifySet(set);
  await writeSnapshot(server, await makeSnapshot(set));
  const receipt = key("evicted", set.destination.key);
  await syncStore.put({ id: receipt, hash: set.hash });
  navigator.onLine = false;
  await assert.rejects(prepareDropboxLaunch(set.destination.key, sky), /Go online to load this save/);
  assert.deepEqual((await activeSets(destinations)).sets, []);
  navigator.onLine = true;
  await prepareDropboxLaunch(set.destination.key, sky);
  await runtime.syncDropbox();
  assert.deepEqual((await activeSets(destinations)).sets[0].files, set.files);
  assert.equal(await syncStore.get(receipt), undefined);
});

test("a quota failure in verified metadata caching does not stop opening a cloud save", async (t) => {
  const { runtime, destinations, idb, server } = await setup(t, null);
  const set = { destination: destinations[0], files: [{ path: "SKY-VM.001", data: bytes("cloud progress"), modifiedAt: 100 }] };
  set.hash = await identifySet(set);
  await writeSnapshot(server, await makeSnapshot(set));
  idb.fail = ({ name, writes }) => {
    if (name === "scummweb.dropbox-sync" && writes.some(({ record }) => record?.id.startsWith(key("history", "")))) {
      return new DOMException("full", "QuotaExceededError");
    }
  };
  await launchAndWait(runtime);
  assert.deepEqual((await activeSets(destinations)).sets[0].files, set.files);
  assert.deepEqual(await syncStore.all(key("history", "")), []);
});

test("offline launch can recover a completed outbox set whose active filesystem commit was interrupted", async (t) => {
  const game = { target: "sky", engineId: "sky", gameId: "sky", displayTitle: "Beneath a Steel Sky" };
  const { runtime, destinations, server } = await setup(t, null, [game]);
  const set = { destination: destinations[0], files: [{ path: "SKY-VM.001", data: bytes("unsynced progress"), modifiedAt: 100 }] };
  const profile = await saveProfileId(set);
  set.hash = await identifySet(set);
  navigator.onLine = false;
  server.offline = true;
  await runtime.queuePlayerSave(set);
  await runtime.syncDropbox();
  await prepareDropboxLaunch(set.destination.key, game);
  assert.deepEqual((await activeSets(destinations)).sets[0].files, set.files);
  assert.equal((await syncStore.get(key("pending", profile))).set.hash, set.hash);
  assert.equal(server.files.size, 0);
});

test("a flagged launch restores the selected game before an unrelated upload finishes", async (t) => {
  const catalog = ["sky", "queen"].map(target => ({ target, displayTitle: target }));
  const { runtime, server, destinations } = await setup(t, "older local Sky save", catalog);
  const selected = { destination: { ...destinations.find(({ family }) => family === "queen"), isolated: true },
    files: [{ path: "queen.s01", data: bytes("selected game from Dropbox"), modifiedAt: 200 }] };
  selected.hash = await identifySet(selected);
  const original = await writeSnapshot(server, await makeSnapshot(selected));
  const cloudName = original.id + ".zip";
  const archived = server.files.get(cloudName);
  await syncStore.put({ id: "native/dropbox/" + account, config: "[cloud]\nstorage_Dropbox_access_token=synthetic\n" });
  const count = { list: 0, selected: 0, readbacks: 0 };
  const { promise: firstList, resolve: enteredList } = Promise.withResolvers();
  const { promise: releaseFirst, resolve: resumeList } = Promise.withResolvers();
  const { promise: otherUpload, resolve: enteredUpload } = Promise.withResolvers();
  const { promise: releaseUpload, resolve: resumeUpload } = Promise.withResolvers();
  server.onRequest = async ({ op, name }) => {
    if (op === "download") count[name === cloudName ? "selected" : "readbacks"]++;
    if (op === "list" && ++count.list === 1) { enteredList(); await releaseFirst; }
    if (op === "upload") { enteredUpload(); await releaseUpload; }
  };
  const background = runtime.syncDropbox();
  await firstList;
  const launch = runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: selected.destination.key });
  try {
    assert.equal(await Promise.race([launch.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 1000))]), true);
    await otherUpload;
    const { sets } = await activeSets(destinations);
    assert.deepEqual(sets.find(({ destination }) => destination.key === selected.destination.key).files, selected.files);
    assert.deepEqual(sets.find(({ destination }) => destination.family === "sky").files[0].data, bytes("older local Sky save"));
    assert.equal(server.uploads, 1, "the unrelated save is still waiting on its upload");
    assert.equal(runtime.getDropboxState().verified, false);
  } finally {
    resumeUpload();
    resumeList();
    await Promise.all([background, launch, runtime.syncDropbox()]);
  }
  assert.equal(runtime.getDropboxState().verified, true);
  assert.equal(count.selected, 1);
  assert.equal(count.readbacks, 1);
  assert.equal(server.files.get(cloudName), archived);
});

test("the featured edition can finish while another tab's background download is stalled", async (t) => {
  const catalog = ["sky", "queen"].map(target => ({ target, displayTitle: target }));
  const { runtime, server, destinations, locks } = await setup(t, null, catalog);
  const otherTab = await import(`../app/dropbox/runtime.mjs?test=${crypto.randomUUID()}`);
  const archive = async (target, path) => {
    const destination = destinations.find(({ family }) => family === target);
    const set = { destination, files: [{ path, data: bytes(target), modifiedAt: 200 }] };
    set.hash = await identifySet(set);
    const node = await writeSnapshot(server, await makeSnapshot(set));
    return { name: `${node.id}.zip`, set };
  };
  const unrelated = await archive("queen", "queen.s01");
  const selected = await archive("sky", "SKY-VM.001");

  const request = locks.request.bind(locks);
  let coordinator = Promise.resolve();
  locks.request = (name, options, run) => {
    if (name !== "scummweb-dropbox-sync") return request(name, options, run);
    const acquired = coordinator.then(() => {
      options.signal.throwIfAborted();
      return run({ name });
    });
    coordinator = acquired.catch(() => {});
    return acquired;
  };
  const { promise: downloading, resolve: entered } = Promise.withResolvers();
  const { promise: downloadBlocked, resolve: release } = Promise.withResolvers();
  server.onRequest = async ({ op, name }) => {
    if (op === "download" && name === unrelated.name) {
      entered();
      await downloadBlocked;
    }
  };
  const background = otherTab.syncDropbox();
  await downloading;
  const featured = runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: selected.set.destination.key, featured: true });
  let timeout;
  try {
    const result = await Promise.race([featured.then(() => "ready"), new Promise(resolve => {
      timeout = setTimeout(() => resolve("blocked"), 1000);
    })]);
    assert.equal(result, "ready");
    assert.deepEqual((await activeSets(destinations)).sets, []);
  } finally {
    clearTimeout(timeout);
    release();
    await Promise.all([background, featured, runtime.syncDropbox()]);
  }
  assert.equal(runtime.getDropboxState().verified, true);
});

test("a save from another edition does not restart the featured edition's check", async (t) => {
  const catalog = ["sky", "queen"].map(target => ({ target, displayTitle: target }));
  const { runtime, server, destinations } = await setup(t, "local Sky progress", catalog);
  await runtime.syncDropbox();
  const other = { destination: destinations.find(({ family }) => family === "queen"),
    files: [{ path: "queen.s01", data: bytes("new Queen save"), modifiedAt: 200 }] };
  const otherProfile = await saveProfileId(other);
  const { promise: uploading, resolve: entered } = Promise.withResolvers();
  const { promise: uploadBlocked, resolve: release } = Promise.withResolvers();
  let listings = 0;
  server.onRequest = async ({ op, name }) => {
    if (op === "list" && ++listings === 2) await runtime.queuePlayerSave(other);
    if (op === "upload" && name === `${otherProfile}.zip`) {
      entered(listings);
      await uploadBlocked;
    }
  };

  const featured = runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky", featured: true });
  try {
    assert.equal(await uploading, 3, "background upload starts after one selected-edition check");
    const launch = featured.then(() => runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" }));
    const outcome = await Promise.race([launch.then(() => "ready"), new Promise(resolve => setImmediate(() => resolve("blocked")))]);
    assert.equal(outcome, "ready");
    assert.ok(await syncStore.get(key("pending", otherProfile)), "the unrelated save remains queued during launch");
  } finally {
    release();
    await Promise.all([featured, runtime.syncDropbox()]);
  }
  assert.equal(await syncStore.get(key("pending", otherProfile)), undefined);
});

test("sync finishes the selected edition, its other editions, then wraps through the slideshow", async (t) => {
  const catalog = ["sky", "queen", "lure", "drascula"].map(target => ({ target, displayTitle: target }));
  const { runtime, server } = await setup(t, "existing Sky save", catalog);
  const source = { id: "imported-queen-edition", name: "Queen CD.zip", fingerprint: "a".repeat(64) };
  await saveGameSources([source]);
  const destinations = await getSaveDestinations(catalog, [source]);
  const selectedVersion = `source:${source.id}`;
  const slides = catalog.map(({ target }) => ({ versions: [{ key: `catalog:${target}` }] }));
  slides[1].versions.push({ key: selectedVersion });
  t.after(setHeroSaveOrder(slideshowSaveOrder(slides, 1, selectedVersion)));

  async function save(destinationKey, path) {
    const destination = destinations.find(({ key }) => key === destinationKey);
    const set = { destination, files: [{ path, data: bytes(destination.title), modifiedAt: 200 }] };
    return { ...set, hash: await identifySet(set) };
  }
  const imported = await save(destinations.find(({ fingerprint }) => fingerprint === source.fingerprint).key, "queen.s01");
  const queen = await save("catalog:queen", "queen.s01");
  const lure = await save("catalog:lure", "lure.001");
  const drascula = await save("catalog:drascula", "drascula.001");
  const [importedProfile, queenProfile, lureProfile, drasculaProfile, skyProfile] = await Promise.all(
    [imported, queen, lure, drascula, { destination: destinations[0] }].map(saveProfileId));
  // Dropbox returns the later slide first, while both earlier editions have local work to upload.
  await writeSnapshot(server, await makeSnapshot(drascula));
  await writeSnapshot(server, await makeSnapshot(queen));
  for (const [profile, set] of [[importedProfile, imported], [lureProfile, lure]]) {
    await syncStore.put({ id: key("pending", profile), profile, set });
  }
  const transfers = [];
  let listings = 0;
  server.onRequest = ({ op, name }) => {
    if (op === "list") listings++;
    if (op === "upload" || op === "download") transfers.push([op, name.slice(0, 64)]);
  };

  await runtime.syncDropbox();
  assert.deepEqual(transfers, [
    ["upload", importedProfile], ["download", importedProfile], ["download", queenProfile],
    ["upload", lureProfile], ["download", lureProfile], ["download", drasculaProfile],
    ["upload", skyProfile], ["download", skyProfile],
  ]);
  assert.equal(listings, 2, "the ordered editions share the same opening and closing folder listings");
  assert.equal(runtime.getDropboxState().verified, true);
});

test("Continue uses an intact local save while an unrelated cloud archive is still downloading", async (t) => {
  const sky = { target: "sky", engineId: "sky", gameId: "sky", displayTitle: "Beneath a Steel Sky" };
  const lure = { target: "lure", displayTitle: "Lure of the Temptress" };
  const contents = "verified local progress";
  const { storage, server, runtime, destinations } = await setup(t, contents, [sky, lure]);
  await updateActive("scummweb.continue.v1:catalog:sky", {
    schemaVersion: 1, target: "sky", engineId: "sky", gameId: "sky", supported: true,
    saves: [{ slot: 1, name: "SKY-VM.001", size: bytes(contents).length, modifiedAt: 100 }],
  });
  const remote = { destination: destinations.find(({ key }) => key === "catalog:lure"),
    files: [{ path: "lure.001", data: bytes("unrelated cloud progress"), modifiedAt: 200 }] };
  remote.hash = await identifySet(remote);
  await writeSnapshot(server, await makeSnapshot(remote));
  const [cloudName] = server.files.keys();
  let release, started;
  const downloading = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  server.onRequest = async ({ op, name }) => {
    if (op === "download" && name === cloudName) { started(); await gate; }
  };
  const flight = runtime.syncDropbox();
  await downloading;
  const before = (await activeSets(destinations)).sets[0];
  const launch = prepareDropboxLaunch("catalog:sky", sky);
  try {
    assert.equal(await Promise.race([launch.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 100))]), true);
    assert.deepEqual((await activeSets(destinations)).sets[0].files, before.files);
  } finally { release(); await flight; await launch; await runtime.syncDropbox(); }
  const { sets } = await activeSets(destinations);
  assert.deepEqual(sets.find(({ destination }) => destination.key === "catalog:sky").files[0].data, bytes(contents));
  assert.equal(sets.some(({ destination }) => destination.key === "catalog:lure"), false);
  assert.equal(await runtime.requiresDropboxRestore("catalog:lure"), true);
  assert.ok(server.files.has(cloudName));
});

test("Continue lets an already downloaded save for its edition commit before opening the player", { timeout: 5000 }, async t => {
  const game = { target: "sky", engineId: "sky", gameId: "sky", displayTitle: "Beneath a Steel Sky" };
  const { destinations, server, locks } = await setup(t, "the save shown on the card", [game]);
  // Launch and background sync share this exact runtime module in the app.
  const runtime = await import("../app/dropbox/runtime.mjs");
  await runtime.syncDropbox();
  const oldSave = (await activeSets(destinations)).sets[0];
  const profile = await saveProfileId(oldSave);
  await updateActive("scummweb.continue.v1:catalog:sky", {
    schemaVersion: 1, target: "sky", engineId: "sky", gameId: "sky", supported: true,
    saves: oldSave.files.map(({ path, data, modifiedAt }) => ({ slot: 1, name: path, size: data.length, modifiedAt })),
  });
  const remote = { ...oldSave, files: [...oldSave.files,
    { path: "SKY-VM.002", data: bytes("newer Dropbox save"), modifiedAt: 200 }] };
  remote.hash = await identifySet(remote);
  await writeSnapshot(server, await makeSnapshot(remote, (await syncStore.get(key("base", profile))).tips));
  const request = locks.request.bind(locks);
  const { promise: downloaded, resolve: ready } = Promise.withResolvers();
  const { promise: hold, resolve: release } = Promise.withResolvers();
  t.mock.method(locks, "request", async (name, options, run) => {
    if (name === editionLockName(editionKey("", "sky")) && options.mode === "exclusive") {
      ready();
      await hold;
    }
    return request(name, options, run);
  });
  const flight = runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  let launch;
  try {
    await downloaded;
    launch = prepareDropboxLaunch("catalog:sky", game);
    assert.equal(await Promise.race([launch.then(() => "launched"), new Promise(resolve => setTimeout(() => resolve("waiting"), 30))]), "waiting");
    assert.deepEqual((await activeSets(destinations)).sets[0].files, oldSave.files);
    release();
    await launch;
    assert.deepEqual((await activeSets(destinations)).sets[0].files, remote.files);
  } finally {
    release();
    await Promise.all([flight, launch]);
  }
});

test("a full browser defers the requested restore, retains cloud bytes and retries later", async (t) => {
  const { idb, server, runtime, destinations } = await setup(t, "local save", [
    { target: "sky", displayTitle: "Beneath a Steel Sky" }, { target: "queen", displayTitle: "Flight of the Amazon Queen" },
    { target: "lure", displayTitle: "Lure of the Temptress" },
  ]);
  const remoteSets = [];
  for (const [key, path, data] of [["queen", "queen.s01", bytes("small")], ["lure", "lure.001", new Uint8Array(40000)]]) {
    const set = { destination: { ...destinations.find(item => item.family === key), isolated: true },
      files: [{ path, data, modifiedAt: 100 }] };
    set.hash = await identifySet(set);
    remoteSets.push(set);
    await writeSnapshot(server, await makeSnapshot(set));
  }
  const initialCloud = [...server.files.keys()];
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:queen" });
  await syncStore.put({ id: key("access", "catalog:sky"), usedAt: Date.now() });
  await syncStore.put({ id: key("access", "catalog:queen"), usedAt: Date.now() });
  let quotaFailures = 0;
  idb.fail = ({ name, names, writes }) => {
    if (name === "scummweb.active-saves" && names === "entries" && writes.some(({ record }) => record?.value?.length >= 40000)) {
      quotaFailures++;
      return new DOMException("full", "QuotaExceededError");
    }
  };
  await assert.rejects(runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:lure" }), /storage is full/);
  assert.equal(runtime.getDropboxState().phase, "waiting");
  assert.match(runtime.getDropboxState().message, /storage is full/);
  const read = () => activeSets(destinations);
  const { sets } = await read();
  assert.equal(sets.find(({ destination }) => destination.family === "queen").hash, remoteSets[0].hash);
  assert.deepEqual(sets.find(({ destination }) => destination.family === "sky").files[0].data, bytes("local save"));
  assert.equal(sets.some(({ destination }) => destination.family === "lure"), false);
  assert.ok(!(await readStoredSets()).some(({ hash }) => hash === remoteSets[1].hash));
  assert.ok(initialCloud.every(name => server.files.has(name)));
  await assert.rejects(runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:lure" }), /storage is full/);
  assert.equal(quotaFailures, 1);
  const retryTime = Date.now() + 120001;
  t.mock.method(Date, "now", () => retryTime);
  idb.fail = null;
  await launchAndWait(runtime, "catalog:lure");
  assert.equal((await read()).sets.find(({ destination }) => destination.family === "lure").hash, remoteSets[1].hash);
  assert.equal(runtime.getDropboxState().phase, "connected");
});

test("a damaged newer cloud archive falls back to verified progress and leaves a warning", async (t) => {
  const { runtime, storage, destinations, server, locks } = await setup(t, null);
  const set = { destination: destinations[0], files: [{ path: "SKY-VM.001", data: bytes("previous save"), modifiedAt: 100 }] };
  set.hash = await identifySet(set);
  const older = await writeSnapshot(server, await makeSnapshot(set, [], false));
  const newer = { ...set, files: [{ path: "SKY-VM.001", data: bytes("newer, damaged in transit"), modifiedAt: 200 }] };
  newer.hash = await identifySet(newer);
  const latest = await makeSnapshot(newer, [older.id]);
  server.files.set(`${latest.id}.zip`, new Blob(["damaged"]));
  const before = new Map(server.files);
  const notice = await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: set.destination.key });
  assert.equal((await activeSets(destinations)).sets[0].hash, set.hash);
  assert.match(notice, /verified recovery copy/);
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().phase, "waiting");
  assert.match(runtime.getDropboxState().message, /current ZIP.*could not be verified/);
  assert.deepEqual(server.files, before, "recovery must not rewrite damaged or missing ancestry");
  const request = locks.request.bind(locks);
  t.mock.method(locks, "request", (name, options, run) => {
    if (name === saveLockName) assert.equal(options.mode, "shared", "a populated edition requires no repair lock");
    return request(name, options, run);
  });
  await runtime.syncDropbox();
  assert.deepEqual((await activeSets(destinations)).sets[0].files, set.files);
});

test("a restore retry preserves an explicit import that arrived after the first scan", async (t) => {
  const { runtime, destinations, server, locks } = await setup(t, null);
  await activeSets(destinations);
  const destination = destinations[0];
  const saved = { destination, files: [{ path: "SKY-VM.001", data: bytes("old cloud save"), modifiedAt: 100 }] };
  saved.hash = await identifySet(saved);
  await writeSnapshot(server, await makeSnapshot(saved));
  server.files.set(`${"f".repeat(64)}.zip`, new Blob(["damaged"]));
  const local = { ...saved, files: [{ path: "SKY-VM.002", data: bytes("new local save"), modifiedAt: 200 }] };
  local.hash = await identifySet(local);
  const request = locks.request.bind(locks);
  let arrived = false;
  t.mock.method(locks, "request", async (name, options, run) => {
    if (!arrived && name === editionLockName(editionKey("", "sky")) && options.mode === "exclusive") {
      arrived = true;
      const storage = await openSaveStorage();
      const { revision } = await getActiveSaveSets(storage, destinations);
      await applyImport({ storage, destinations, revision, initialConfig: "[scummvm]\n", explicit: true, importAccount: account,
        rows: [{ set: local, destinationKey: destination.key, choice: "imported" }] });
    }
    return request(name, options, run);
  });
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  assert.equal(arrived, true);
  assert.deepEqual((await activeSets(destinations)).sets[0].files, local.files);
});

test("idle synchronization rechecks the collection without blocking Continue", async (t) => {
  const catalog = ["sky", "queen", "lure"].map((target) => ({ target, displayTitle: target }));
  const { runtime, server, locks, destinations } = await setup(t, null, catalog);
  const client = await createSaveCollection(server);
  for (const destination of destinations.filter(({ family }) => family !== "shared")) {
    const set = { destination: { ...destination, isolated: true },
      files: [{ path: `${destination.family}.001`, data: bytes(destination.family), modifiedAt: 100 }] };
    set.hash = await identifySet(set);
    await publishProfile({ client, profile: await saveProfileId(set), local: set });
  }
  await runtime.syncDropbox({ beforeLaunch: true });
  let listings = 0;
  const list = server.list.bind(server), uploads = server.uploads;
  server.list = () => { listings++; return list(); };
  const request = locks.request.bind(locks);
  const saveLockModes = [];
  t.mock.method(locks, "request", (name, options, run) => {
    if (name === saveLockName) {
      saveLockModes.push(options.mode);
      assert.equal(saveLaunchBlocked({ held: [{ name, mode: options.mode }] }, editionKey("", "sky")), false);
    }
    return request(name, options, run);
  });
  const idleStates = [];
  const unsubscribe = runtime.subscribeDropbox(() => idleStates.push(structuredClone(runtime.getDropboxState())));
  await runtime.syncDropbox({ beforeLaunch: true });
  unsubscribe();
  assert.deepEqual(saveLockModes, ["shared"], "a routine snapshot uses a shared root lock only");
  assert.equal(listings, 2, "fresh start and final checks cover the whole collection");
  assert.equal(server.uploads, uploads, "an idle check must not publish more history");
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.ok(idleStates.length > 0);
  assert.ok(idleStates.some(({ checking }) => checking), "the check still runs");
  assert.ok(idleStates.every(({ phase, transferProgress, verified }) => phase === "connected" && !transferProgress && verified),
    "metadata-only checks must not paint a transfer or lose their verified status");
});

test("restoring another game's Dropbox save keeps the hero available and preserves its Continue index", async t => {
  const catalog = ["sky", "queen"].map(target => ({ target, displayTitle: target }));
  const { runtime, server, locks, destinations } = await setup(t, "the hero's save", catalog);
  const queen = destinations.find(({ family }) => family === "queen");
  const storage = await openSaveStorage();
  const local = { destination: { ...queen, isolated: true },
    files: [{ path: "queen.s01", data: bytes("previous Queen save"), modifiedAt: 100 }] };
  local.hash = await identifySet(local);
  await applyImport({ storage, destinations, revision: (await getActiveSaveSets(storage, destinations)).revision,
    rows: [{ set: local, destinationKey: queen.key, choice: "imported" }] });
  await runtime.syncDropbox();
  const remote = { ...local, files: [...local.files,
    { path: "queen.s02", data: bytes("new Queen save"), modifiedAt: 200 }] };
  remote.hash = await identifySet(remote);
  await writeSnapshot(server, await makeSnapshot(remote));

  const index = "scummweb.continue.v1:catalog:sky";
  await updateActive(index, { engineId: "sky", gameId: "sky", saves: [{ name: "SKY-VM.001", slot: 1 }] });
  const before = (await openSaveStorage()).getItem(index);
  const queenEdition = editionKey("", "queen");
  const held = [];
  let observedRestore = false;
  const request = locks.request.bind(locks);
  t.mock.method(locks, "request", (name, options, run) => request(name, options, async lock => {
    if (!lock) return run(lock);
    held.push({ name, mode: options.mode });
    try {
      assert.equal(saveLaunchBlocked({ held }, editionKey("", "sky")), false);
      if (name === editionLockName(queenEdition)) {
        observedRestore = true;
        assert.equal(saveLaunchBlocked({ held }, queenEdition), true);
      }
      return await run(lock);
    } finally { held.pop(); }
  }));
  await launchAndWait(runtime, queen.key);
  assert.ok(observedRestore);
  assert.deepEqual((await activeSets(destinations)).sets.find(({ destination }) => destination.key === queen.key).files, remote.files);
  assert.equal((await openSaveStorage()).getItem(index), before);
});

test("a quiet connected label does not release the launch gate before metadata checking finishes", async (t) => {
  const { runtime, server } = await setup(t);
  await runtime.syncDropbox({ beforeLaunch: true });
  let release, started;
  const listed = new Promise((resolve) => { started = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const list = server.list.bind(server);
  server.list = async () => { started(); await gate; return list(); };
  let finished = false;
  const launch = runtime.syncDropbox({ beforeLaunch: true }).then(() => { finished = true; });
  await listed;
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.equal(runtime.getDropboxState().checking, true);
  assert.equal(finished, false, "launch must await the safety check despite the quiet label");
  release(); await launch;
  assert.equal(runtime.getDropboxState().checking, false);
});

test("a failed metadata check surfaces an error without pretending it was transferring", async (t) => {
  const { runtime, server } = await setup(t);
  await runtime.syncDropbox();
  const phases = [];
  const unsubscribe = runtime.subscribeDropbox(() => phases.push(runtime.getDropboxState().phase));
  server.offline = true;
  await runtime.syncDropbox(); unsubscribe();
  assert.equal(phases.includes("syncing"), false);
  assert.equal(runtime.getDropboxState().phase, "waiting");
  assert.equal(runtime.getDropboxState().verified, false);
  assert.equal(runtime.getDropboxState().transferProgress, null);
  assert.ok(runtime.getDropboxState().message);
});

test("new completed saves show preparation, actual upload and verification before connected", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t);
  await runtime.syncDropbox();
  const base = (await activeSets(destinations)).sets[0];
  const latest = { ...base, files: base.files.map((file) => ({ ...file, data: bytes("new completed save") })) };
  latest.hash = await identifySet(latest);
  const states = [], atUpload = [];
  const unsubscribe = runtime.subscribeDropbox(() => states.push(structuredClone(runtime.getDropboxState())));
  server.onUpload = () => atUpload.push(structuredClone(runtime.getDropboxState()));
  await runtime.queuePlayerSave(latest); await runtime.syncDropbox(); unsubscribe();
  assert.ok(states.some(({ phase }) => phase === "preparing"));
  assert.equal(atUpload.length, 1);
  assert.equal(atUpload[0].phase, "syncing");
  assert.equal(atUpload[0].transferProgress.stage, "upload");
  assert.equal(atUpload[0].transferProgress.direction, "upload");
  assert.equal(atUpload[0].transferProgress.percentage, 0);
  assert.equal(atUpload[0].transferProgress.title, latest.destination.title);
  assert.ok(states.some(({ transferProgress }) => transferProgress?.stage === "verify" && transferProgress.direction === "upload"));
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.equal(runtime.getDropboxState().transferProgress, null);
  assert.equal(runtime.getDropboxState().verified, true);
  assert.equal((await activeSets(destinations)).sets[0].hash, base.hash);
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  assert.equal((await activeSets(destinations)).sets[0].hash, latest.hash);
});

test("restoring cached cloud bytes still exposes actual local restoration progress", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t, null);
  const set = { destination: destinations[0], files: [{ path: "SKY-VM.001", data: bytes("cached cloud progress"), modifiedAt: 100 }] };
  set.hash = await identifySet(set);
  const node = await makeSnapshot(set); await writeSnapshot(server, node);
  await runtime.syncDropbox();
  const states = [];
  const unsubscribe = runtime.subscribeDropbox(() => states.push(structuredClone(runtime.getDropboxState())));
  await launchAndWait(runtime); unsubscribe();
  assert.ok(states.some(({ phase, transferProgress }) => phase === "syncing" && transferProgress?.stage === "restore"));
  assert.equal((await activeSets(destinations)).sets[0].hash, set.hash);
  assert.equal(runtime.getDropboxState().verified, true);
});

test("an in-flight Dropbox upload leaves the outbox pending until readback", async (t) => {
  const { runtime, destinations, server } = await setup(t);
  await runtime.syncDropbox();
  const base = (await activeSets(destinations)).sets[0];
  const latest = await changedSet(base, "new progress");
  const profile = await saveProfileId(latest);
  const { promise: gate, resolve: release } = Promise.withResolvers();
  const { promise: started, resolve: entered } = Promise.withResolvers();
  const uploads = server.uploads;
  server.onRequest = async ({ op }) => { if (op === "upload") { entered(); await gate; } };
  await runtime.queuePlayerSave(latest);
  const flight = runtime.syncDropbox();
  await started;
  try {
    const state = runtime.getDropboxState();
    assert.equal(state.transferProgress.title, latest.destination.title);
    assert.equal(state.transferProgress.direction, "upload");
    assert.equal(state.verified, false);
    assert.equal(server.uploads, uploads);
    assert.equal((await syncStore.get(key("pending", profile))).set.hash, latest.hash);
  } finally { release(); }
  await flight;
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.equal(runtime.getDropboxState().transferProgress, null);
  assert.equal(await syncStore.get(key("pending", profile)), undefined);
});

test("full Dropbox storage keeps the queued save exportable until sync can finish", async (t) => {
  const { runtime, destinations, server } = await setup(t);
  await runtime.syncDropbox();
  const base = (await activeSets(destinations)).sets[0];
  const latest = await changedSet(base, "progress saved while Dropbox was full");
  const profile = await saveProfileId(latest);
  const fetchDropbox = server.editionFetch.bind(server);
  let full = true;
  server.editionFetch = (url, options, fallback) => {
    if (full && url.endsWith("/2/files/upload") && JSON.parse(options.headers["Dropbox-API-Arg"]).path === `/saves-v2/${profile}.zip`) {
      return Response.json({ error: { ".tag": "path", reason: { ".tag": "insufficient_space" } } }, { status: 409 });
    }
    return fetchDropbox(url, options, fallback);
  };

  await runtime.queuePlayerSave(latest);
  await runtime.syncDropbox();
  const waiting = runtime.getDropboxState();
  assert.equal(waiting.phase, "waiting");
  assert.equal(waiting.dropboxFull, true);
  assert.match(waiting.message, /Dropbox is full\. Your saves are still on this device\. Free up space/);
  assert.equal((await syncStore.get(key("pending", profile))).set.hash, latest.hash);
  assert.equal((await readNode(server, profile)).set.hash, base.hash);
  const readBrowser = async () => ({ ...await activeSets(destinations), destinations, stored: [{ ...base, id: base.hash }] });
  const stages = [];
  const onStage = stage => stages.push(stage);
  const deviceExport = await runtime.collectSaveExport(readBrowser, {
    localOnly: true, includeRecovery: false, destination: latest.destination, onStage,
  });
  assert.equal(deviceExport.sets.length, 1);
  assert.deepEqual(deviceExport.sets[0].files, latest.files);
  assert.deepEqual(stages.splice(0), ["read-device"]);
  const cloudCurrent = await runtime.collectSaveExport(readBrowser, {
    includeRecovery: false, destination: latest.destination, requireDropbox: true,
  });
  assert.deepEqual(cloudCurrent.sets.map(set => set.hash), [latest.hash]);
  const fullExport = await runtime.collectSaveExport(readBrowser, { onStage });
  assert.ok(fullExport.sets.some(set => set.hash === base.hash));
  assert.deepEqual(stages, ["check-dropbox", "read-device", "collect-dropbox"]);

  full = false;
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().dropboxFull, false);
  assert.equal(runtime.getDropboxState().verified, true);
  assert.equal((await readNode(server, profile)).set.hash, latest.hash);
  assert.equal(await syncStore.get(key("pending", profile)), undefined);
});

test("a remote arrival at the final collection check is restored before launch", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t);
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  const base = (await activeSets(destinations)).sets[0], profile = await saveProfileId(base);
  const baseline = await syncStore.get(key("base", profile));
  const remote = { ...base, files: base.files.map((file) => ({ ...file, data: bytes("late remote progress") })) };
  remote.hash = await identifySet(remote);
  const node = await makeSnapshot(remote, baseline.tips), staged = fakeNativeStorage();
  await writeSnapshot(staged, node);
  let listings = 0;
  const list = server.list.bind(server);
  server.list = () => {
    if (++listings === 2) server.files.set(`${node.id}.zip`, staged.files.get(`${node.id}.zip`));
    return list();
  };
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  assert.equal((await activeSets(destinations)).sets[0].hash, remote.hash);
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.equal(await syncStore.get(key("pending", profile)), undefined);
});

test("a completed save arriving at the final check is drained before launch", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t);
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  const base = (await activeSets(destinations)).sets[0], profile = await saveProfileId(base);
  const latest = { ...base, files: base.files.map((file) => ({ ...file, data: bytes("latest durable completed save") })) };
  latest.hash = await identifySet(latest);
  let listings = 0;
  const list = server.list.bind(server);
  server.list = async () => {
    if (++listings === 2) await syncStore.put({ id: key("pending", profile), set: latest, profile });
    return list();
  };
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  assert.equal((await activeSets(destinations)).sets[0].hash, latest.hash);
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.equal(await syncStore.get(key("pending", profile)), undefined);
});

test("continuous remote changes bound immediate recovery and leave a safe retry", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t);
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  const base = (await activeSets(destinations)).sets[0], profile = await saveProfileId(base);
  let parents = (await syncStore.get(key("base", profile))).tips;
  const arrivals = [], staged = fakeNativeStorage();
  for (let index = 0; index < 3; index++) {
    const set = { ...base, files: base.files.map((file) => ({ ...file, data: bytes(`remote revision ${index}`) })) };
    set.hash = await identifySet(set);
    const node = await makeSnapshot(set, parents);
    await writeSnapshot(staged, node);
    arrivals.push({ ...node, blob: staged.files.get(`${node.id}.zip`) }); parents = [node.id];
  }
  let listings = 0;
  const list = server.list.bind(server);
  server.list = () => {
    if (++listings % 2 === 0 && arrivals.length) {
      const node = arrivals.shift(); server.files.set(`${node.id}.zip`, node.blob);
    }
    return list();
  };
  await assert.rejects(runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" }), /(?:Cloud|Dropbox) saves changed/);
  assert.equal(listings, 6, "three complete attempts must not become an unbounded launch loop");
  assert.equal(runtime.getDropboxState().phase, "waiting");
  await launchAndWait(runtime);
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.equal(new TextDecoder().decode((await activeSets(destinations)).sets[0].files[0].data), "remote revision 2");
});

test("first sync preserves a divergent local edition and restores the current Dropbox copy", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t);
  const local = (await activeSets(destinations)).sets[0];
  const remote = { ...local, files: [{ path: "SKY-VM.002", data: bytes("cloud slot"), modifiedAt: 200 }] };
  remote.hash = await identifySet(remote);
  await publishProfile({ client: await createSaveCollection(server), profile: await saveProfileId(remote), local: remote });
  await launchAndWait(runtime);
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.equal(runtime.getDropboxState().conflicts.length, 0);
  const merged = (await activeSets(destinations)).sets[0], profile = await saveProfileId(merged);
  assert.equal(merged.hash, remote.hash);
  assert.deepEqual((await runtime.downloadDropboxBackup(local.destination, local.hash)).files, local.files);
  assert.equal((await syncStore.get(key("base", profile))).hash, merged.hash);
  assert.equal(await syncStore.get(key("pending", profile)), undefined);
  await launchAndWait(runtime);
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.equal((await activeSets(destinations)).sets[0].hash, merged.hash);
});

test("a lost recovery upload reply is verified after restart without duplicating the copy", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t);
  const local = (await activeSets(destinations)).sets[0];
  const remote = { ...local, files: [{ path: "SKY-VM.002", data: bytes("cloud slot"), modifiedAt: 200 }] };
  remote.hash = await identifySet(remote);
  await publishProfile({ client: await createSaveCollection(server), profile: await saveProfileId(remote), local: remote });
  server.failAfterUpload = true;
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().phase, "waiting");
  assert.equal((await activeSets(destinations)).sets[0].hash, local.hash);
  const restarted = await import(`../app/dropbox/runtime.mjs?merged-reply=${crypto.randomUUID()}`);
  await launchAndWait(restarted);
  assert.equal(restarted.getDropboxState().phase, "connected");
  assert.equal((await activeSets(destinations)).sets[0].hash, remote.hash);
  assert.deepEqual((await restarted.downloadDropboxBackup(local.destination, local.hash)).files, local.files);
  assert.equal(server.files.size, 2);
});

test("unknown cloud editions stay preserved until their matching game is available", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t, null);
  let changes = 0;
  window.addEventListener("scummweb:saves-changed", () => { changes++; });
  storage.removeItem("/");
  const fetcher = globalThis.fetch;
  globalThis.fetch = (url, ...args) => {
    assert.notEqual(url, "/scummvm.ini", "preservation must not initialize an unavailable edition");
    return fetcher(url, ...args);
  };
  const namespace = "version-" + "c".repeat(64);
  const set = { destination: { key: namespace, namespace, title: "Missing edition", fingerprint: "f".repeat(64) },
    files: [{ path: "game.001", data: bytes("preserve"), modifiedAt: 100 }] };
  set.hash = await identifySet(set);
  await publishProfile({ client: await createSaveCollection(server), profile: await saveProfileId(set), local: set });
  const download = server.download.bind(server);
  let downloads = 0;
  server.download = (...args) => { downloads++; return download(...args); };
  await runtime.syncDropbox({ beforeLaunch: true });
  assert.equal((await activeSets(destinations)).sets.length, 0);
  assert.ok(!(await readStoredSets()).some(({ hash }) => hash === set.hash));
  const firstDownloads = downloads;
  await runtime.syncDropbox({ beforeLaunch: true });
  assert.equal(downloads, firstDownloads, "an already preserved, unmatched save needs no repeat download");
  assert.equal(changes, 0, "preserving an unavailable edition must not trigger another sync pass");
  assert.equal(storage.getItem("/"), null);
  globalThis.fetch = fetcher;
  const source = { id: "reinstalled-source", name: "Missing edition.zip", fingerprint: set.destination.fingerprint };
  await saveGameSources([source]);
  const installed = await getSaveDestinations([], [source]);
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: installed[0].key });
  const { sets } = await activeSets(installed);
  assert.deepEqual(sets.find(({ hash }) => hash === set.hash)?.files, set.files);
  assert.ok(!(await readStoredSets()).some(({ hash }) => hash === set.hash));
});

test("cloud changes never replace a running player's working copy", async (t) => {
  const { runtime, storage, destinations, server, locks } = await setup(t);
  await runtime.syncDropbox({ beforeLaunch: true });
  const base = (await activeSets(destinations)).sets[0];
  const remote = { ...base, files: [{ path: "SKY-VM.001", data: bytes("remote"), modifiedAt: 200 }] };
  remote.hash = await identifySet(remote);
  await publishProfile({ client: await createSaveCollection(server), profile: await saveProfileId(base), local: remote, base: base.hash, baseTips: (await createSaveCollection(server)).head(await saveProfileId(base)).tips });
  locks.busy = true;
  await runtime.syncDropbox();
  assert.equal((await activeSets(destinations)).sets[0].hash, base.hash);
  assert.equal(runtime.getDropboxState().phase, "connected");
  locks.busy = false;
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  assert.equal((await activeSets(destinations)).sets[0].hash, remote.hash);
});

test("a running isolated game publishes first while another edition restores safely", async (t) => {
  const catalog = ["sky", "queen", "lure"].map(target => ({ target, displayTitle: target }));
  const { runtime, server, destinations, locks } = await setup(t, "initial Sky progress", catalog);
  const sky = destinations.find(destination => destination.family === "sky");
  const queen = destinations.find(destination => destination.family === "queen");
  const lure = destinations.find(destination => destination.family === "lure");
  const initial = await openSaveStorage();
  initializeSaveEdition(initial, "catalog-sky");
  await initial.commit();
  await runtime.syncDropbox();
  const skyBefore = (await activeSets(destinations)).sets.find(set => set.destination.key === sky.key);
  const skyProfile = await saveProfileId(skyBefore);
  const baseline = await syncStore.get(key("base", skyProfile));
  const keep = server.downloadRevision(baseline.tips[0]);
  const make = async (destination, files) => {
    const set = { destination: { ...destination, isolated: true }, files };
    return { ...set, hash: await identifySet(set) };
  };
  const file = (path, text, modifiedAt) => ({ path, data: bytes(text), modifiedAt });
  const playerSave = await make(sky, [...skyBefore.files, file("SKY-VM.002", "new player checkpoint", 200)]);
  const incomingSky = await make(sky, [...skyBefore.files, file("SKY-VM.003", "other device slot", 300)]);
  const queenSave = await make(queen, [file("queen.s01", "other game from Dropbox", 200)]);
  const lureSave = await make(lure, [file("lure.001", "independent outbox", 200)]);
  const remoteSkyNode = await writeSnapshot(server, await makeSnapshot(incomingSky, baseline.tips));
  const remoteQueenNode = await writeSnapshot(server, await makeSnapshot(queenSave));
  const earlier = await activeSets(destinations);
  await applyImport({ storage: await openSaveStorage(), destinations, revision: earlier.revision,
    rows: [{ set: playerSave, destinationKey: sky.key, choice: "imported" }] });
  const playerIndex = "scummweb.continue.v1:" + sky.key;
  await updateActive(playerIndex, { engineId: "sky", gameId: "sky", pending: [], saves: [{ name: "SKY-VM.002", slot: 2 }] });
  const untouchedIndex = (await openSaveStorage()).getItem(playerIndex);
  const expectedUpload = (await makeSnapshot(playerSave, [], false)).id + ".zip";
  const uploads = [];
  server.onRequest = data => { if (data.op === "upload") uploads.push(data.name); };
  locks.busy = "shared";
  locks.editionBusy = "scummweb-saves:edition:catalog-sky";
  await syncStore.put({ id: key("pending", await saveProfileId(lureSave)), profile: await saveProfileId(lureSave), set: lureSave });
  const endPlay = runtime.prioritizeDropboxGameplay(sky.key);
  await runtime.queuePlayerSave(playerSave);
  await runtime.syncDropbox();
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: queen.key });
  await runtime.syncDropbox();
  const during = (await activeSets(destinations)).sets;
  assert.equal(await saveProfileId((await readNode(server, uploads[0].slice(0, -4))).set), skyProfile);
  assert.ok(server.files.has(expectedUpload));
  assert.equal(await syncStore.get(key("pending", skyProfile)), undefined);
  assert.equal(await syncStore.get(key("pending", await saveProfileId(lureSave))), undefined);
  assert.deepEqual(during.find(set => set.destination.key === sky.key).files, playerSave.files);
  assert.deepEqual(during.find(set => set.destination.key === queen.key).files, queenSave.files);
  assert.equal((await openSaveStorage()).getItem(playerIndex), untouchedIndex, "other restore must preserve the running game's index");
  assert.ok(!(await readStoredSets()).some(({ files }) => files.some(entry => entry.path === "SKY-VM.003")));
  assert.equal(server.downloadRevision(baseline.tips[0]), keep);
  assert.ok(server.files.has(remoteSkyNode.id + ".zip") && server.files.has(remoteQueenNode.id + ".zip"));
  locks.busy = false;
  locks.editionBusy = null;
  endPlay();
  await launchAndWait(runtime, sky.key);
  const settled = (await activeSets(destinations)).sets.find(set => set.destination.key === sky.key);
  assert.deepEqual((await runtime.downloadDropboxBackup(sky, playerSave.hash)).files, playerSave.files);
  assert.deepEqual(settled.files.find(entry => entry.path === "SKY-VM.003"), incomingSky.files[1]);
  assert.equal(runtime.getDropboxState().verified, true);
});

test("disconnect during upload prevents subsequent cloud writes and local restore", async (t) => {
  const { runtime, server } = await setup(t);
  const before = (await openSaveStorage()).getItem("/");
  server.onUpload = () => { void runtime.disconnectDropbox(); };
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().phase, "disconnected");
  assert.equal(server.uploads, 1);
  assert.equal((await openSaveStorage()).getItem("/"), before);
});

test("missing persisted native credentials require reconnect without cloud writes", async (t) => {
  const { runtime, sessions, server } = await setup(t);
  await syncStore.remove("native/dropbox/" + account);
  await assert.rejects(runtime.syncDropbox({ beforeLaunch: true }), /Reconnect Dropbox/);
  assert.equal(server.uploads, 0);
  assert.equal(runtime.getDropboxState().phase, "reconnect");
});

test("scans and acknowledgements preserve newer pending saves and disconnected credentials", async (t) => {
  await setup(t);
  const id = key("pending", "synthetic-profile");
  await syncStore.putIfAbsent({ id, set: { hash: "first scan" } });
  assert.equal((await syncStore.get(id)).set.hash, "first scan");
  await syncStore.put({ id, set: { hash: "newer" } });
  await syncStore.putIfAbsent({ id, set: { hash: "older snapshot" } });
  await syncStore.removeIf(id, (record) => record.set.hash === "older");
  assert.equal((await syncStore.get(id)).set.hash, "newer");
  const credential = "native/dropbox/" + account;
  await syncStore.put({ id: credential, connectionId: "new", config: "new" });
  await syncStore.putIf({ id: credential, connectionId: "old", config: "old" }, (current) => current.connectionId === "old");
  assert.equal((await syncStore.get(credential)).config, "new");
  await syncStore.remove(credential);
  await syncStore.putIf({ id: credential, config: "old" }, () => true);
  assert.equal(await syncStore.get(credential), undefined);
});

for (const stage of ["startup", "transfer"]) test(`native ${stage} timeout leaves a retryable status instead of a stuck syncing control`, async (t) => {
  const { runtime } = await setup(t);
  const originalTimer = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay, ...args) => originalTimer(callback, [90000, 120000].includes(delay) ? 10 : delay, ...args);
  t.after(() => { globalThis.setTimeout = originalTimer; });
  if (stage === "startup") document.body.append = () => {};
  else {
    const create = document.createElement;
    document.createElement = (...args) => {
      const frame = create(...args), send = frame.contentWindow.postMessage;
      frame.contentWindow.postMessage = (message, ...rest) => { if (message.op !== "refresh") send(message, ...rest); };
      return frame;
    };
  }
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().phase, "waiting");
  assert.match(runtime.getDropboxState().message, /start save sync|timed out/);
});

test("a stalled coordinator releases its flight and lock, retries, and fences the late result", async (t) => {
  const { runtime, server, locks } = await setup(t);
  const timer = globalThis.setTimeout, fetcher = globalThis.fetch;
  let release;
  globalThis.setTimeout = (callback, delay, ...args) => delay === 180000
    ? timer(function expireStalledFetch() { if (release) callback(...args); else timer(expireStalledFetch, 1); }, 25)
    : timer(callback, delay, ...args);
  t.after(() => { globalThis.setTimeout = timer; });
  globalThis.fetch = () => new Promise((resolve) => { release = resolve; });
  let held = false;
  const request = locks.request.bind(locks);
  locks.request = async (name, options, run) => {
    if (name !== "scummweb-dropbox-sync") return request(name, options, run);
    if (held) return run(null);
    held = true;
    try { return await run({ name }); } finally { held = false; }
  };
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().phase, "waiting");
  assert.match(runtime.getDropboxState().message, /stopped responding/);
  assert.equal(held, false);
  // A stalled cached catalog must be evicted: retry before it ever resolves.
  globalThis.fetch = fetcher;
  globalThis.setTimeout = timer;
  await runtime.syncDropbox({ beforeLaunch: true });
  assert.equal(runtime.getDropboxState().phase, "connected");
  release(Response.json({ games: [{ target: "sky", displayTitle: "Beneath a Steel Sky" }] }));
  await new Promise((resolve) => timer(resolve, 10));
  assert.equal(server.files.size, 1);
});

test("returning to a visible tab retries a failed sync without reload", async (t) => {
  const { runtime, server } = await setup(t);
  server.offline = true;
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().phase, "waiting");
  document.hidden = true;
  const stop = runtime.startDropboxSync();
  try {
  server.offline = false;
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  for (let attempt = 0; attempt < 100 && runtime.getDropboxState().phase !== "connected"; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(runtime.getDropboxState().phase, "connected");
  } finally { stop(); }
});

test("launch waits for another coordinator's lock instead of failing a healthy sync", async (t) => {
  const { runtime, locks, server } = await setup(t);
  const request = locks.request.bind(locks);
  let release;
  locks.request = async (name, options, run) => {
    if (name !== "scummweb-dropbox-sync") return request(name, options, run);
    assert.equal(options.ifAvailable, undefined);
    assert.ok(options.signal);
    await new Promise((resolve) => { release = resolve; });
    return run({ name });
  };
  const launch = runtime.syncDropbox({ beforeLaunch: true });
  await new Promise((resolve) => setTimeout(resolve, 10));
  try {
    assert.equal(runtime.getDropboxState().phase, "connected");
    assert.equal(runtime.getDropboxState().checking, true);
    assert.equal(runtime.getDropboxState().verified, false);
    assert.equal(runtime.getDropboxState().transferProgress, null);
    assert.equal(server.uploads, 0);
  } finally { release(); }
  await launch;
  assert.equal(runtime.getDropboxState().phase, "connected");
});

test("an incomplete save quietly leaves the browser available for local play", async (t) => {
  const { runtime, storage } = await setup(t);
  await updateActive("scummweb.continue.v1:synthetic", { pending: ["SKY-VM.001"] });
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.equal(runtime.getDropboxState().message, "");
  assert.equal(runtime.getDropboxState().verified, false);
});

const baseballPath = "baseball-records.bbl";
async function baseballFixture(t, pending = [baseballPath], content = "") {
  const catalog = [{ target: "sky", displayTitle: "Beneath a Steel Sky" }];
  const result = await setup(t, "local progress", catalog);
  const source = { id: "backyard-baseball-fixture", name: "Backyard Baseball.zip", fingerprint: "5".repeat(64) };
  await saveGameSources([source]);
  const destinations = await getSaveDestinations(catalog, [source]);
  const destination = destinations.find(({ fingerprint }) => fingerprint === source.fingerprint);
  const marker = `scummweb.continue.v1:${destination.key}`;
  const makeSet = async (contents, time, sibling = "") => {
    const files = [{ path: baseballPath, data: bytes(contents), modifiedAt: time }];
    if (sibling) files.push({ path: "baseball.s01", data: bytes(sibling), modifiedAt: time });
    const set = { destination, files };
    return { ...set, hash: await identifySet(set) };
  };
  const incomplete = await makeSet(content, 400, "another local slot");
  const current = await activeSets(destinations);
  await applyImport({ storage: await openSaveStorage(), destinations, revision: current.revision,
    rows: [{ set: incomplete, destinationKey: destination.key, choice: "imported" }] });
  await updateActive(marker, { schemaVersion: 1, engineId: "scumm", gameId: "baseball",
    target: "baseball", saves: [], pending });
  return { ...result, destination, marker, makeSet, getWorking: async () => (await activeSets(destinations)).sets
    .find(item => item.destination.key === destination.key) };
}

test("Baseball recovery keeps both originals, restores verified history and completes sync", async t => {
  const { server, runtime, destination, marker, makeSet, getWorking } = await baseballFixture(t);
  const valid = await makeSet("verified cloud records", 200);
  const original = await writeSnapshot(server, await makeSnapshot(valid, [], false));
  const bad = await makeSet("", 500, "another cloud slot");
  const badHead = await writeSnapshot(server, await makeSnapshot(bad, [original.id]));
  const [before, damagedBefore] = await Promise.all([server.download(original.id + ".zip"), server.download(badHead.id + ".zip")]);
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: destination.key });
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().verified, true);
  const working = await getWorking();
  assert.deepEqual(working.files.find(file => file.path === baseballPath), valid.files[0]);
  assert.ok(working.files.some(file => file.path === "baseball.s01" && file.data.length > 0));
  const olderCopies = (await readStoredSets()).filter(set => set.destination.key === destination.key);
  assert.ok(olderCopies.some(set => set.files.length === 1 && !set.files[0].data.length));
  const cloudCopies = await Promise.all((await runtime.listDropboxBackups(destination)).map(({ hash }) =>
    runtime.downloadDropboxBackup(destination, hash)));
  assert.ok([...olderCopies, ...cloudCopies].some(set => set.files.some(file => Buffer.from(file.data).toString() === "another local slot")));
  assert.deepEqual(JSON.parse((await openSaveStorage()).getItem(marker))?.pending ?? [], []);
  assert.deepEqual(await (await server.download(original.id + ".zip")).arrayBuffer(), await before.arrayBuffer());
  assert.deepEqual((await readBackup(await server.download((await makeSnapshot(bad, [], false)).id + ".zip")))[0].files, (await readBackup(damagedBefore))[0].files);
  const collection = await createSaveCollection(server);
  const profile = await saveProfileId({ destination });
  assert.equal((await readSnapshot(collection, profile, collection.head(profile).active)).hash, working.hash);
});

test("Baseball recovery archives the empty file when no replacement exists and retries idempotently", async t => {
  const { runtime, server, destination, getWorking } = await baseballFixture(t);
  await runtime.syncDropbox({ beforeLaunch: true });
  assert.equal(runtime.getDropboxState().verified, true);
  assert.deepEqual((await getWorking()).files.map(file => file.path), ["baseball.s01"]);
  const copies = await readStoredSets();
  assert.ok(copies.some(set => set.destination.key === destination.key && set.files.length === 1 && !set.files[0].data.length));
  const uploads = server.uploads;
  await runtime.syncDropbox({ beforeLaunch: true });
  assert.equal(server.uploads, uploads);
});

test("Baseball recovery waits for durable archival and prefers a complete local recovery copy", async t => {
  const { runtime, idb, marker, makeSet, getWorking } = await baseballFixture(t);
  const valid = await makeSet("verified local records", 300);
  await preserveSets([valid]);
  idb.fail = ({ name, mode, writes }) => name === "scummweb.save-backups" && mode === "readwrite"
    && writes.some(({ record }) => record?.files?.length === 1 && record.files[0].path === baseballPath && !record.files[0].data.length)
    ? new DOMException("disk full", "QuotaExceededError") : undefined;
  await assert.rejects(runtime.syncDropbox({ beforeLaunch: true }), { name: "QuotaExceededError" });
  assert.deepEqual(JSON.parse((await openSaveStorage()).getItem(marker)).pending, [baseballPath]);
  assert.equal((await getWorking()).files.find(file => file.path === baseballPath).data.length, 0);
  idb.fail = ({ name, writes }) => name === "scummweb.active-saves" && writes.some(({ key }) => key === marker)
    ? new DOMException("simulated interruption", "AbortError") : undefined;
  await assert.rejects(runtime.syncDropbox({ beforeLaunch: true }), { name: "AbortError" });
  assert.deepEqual(JSON.parse((await openSaveStorage()).getItem(marker)).pending, [baseballPath]);
  assert.equal((await getWorking()).files.find(file => file.path === baseballPath).data.length, 0);
  assert.ok((await readStoredSets()).some(set => set.files.length === 1 && !set.files[0].data.length));
  idb.fail = null;
  await runtime.syncDropbox({ beforeLaunch: true });
  assert.equal(runtime.getDropboxState().verified, true);
  assert.deepEqual((await getWorking()).files.find(file => file.path === baseballPath), valid.files[0]);
});

for (const [pending, contents] of [[[baseballPath, "baseball.s01"], ""], [[baseballPath], "partial nonempty bytes"]]) {
  test(`Baseball recovery preserves an ambiguous pending set ${pending.length}/${contents.length}`, async t => {
    const { runtime, marker, getWorking } = await baseballFixture(t, pending, contents);
    await runtime.syncDropbox({ beforeLaunch: true });
    assert.equal(runtime.getDropboxState().verified, false);
    assert.deepEqual(JSON.parse((await openSaveStorage()).getItem(marker)).pending, pending);
    assert.equal((await getWorking()).files.find(file => file.path === baseballPath).data.length, contents.length);
  });
}


test("overlapping first-sync progress resolves automatically and keeps both complete originals", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t);
  const local = (await activeSets(destinations)).sets[0];
  const remote = { ...local, files: local.files.map((file) => ({ ...file, data: bytes("newer remote progress"), modifiedAt: 200 })) };
  remote.hash = await identifySet(remote);
  await writeSnapshot(server, await makeSnapshot(remote));
  await launchAndWait(runtime);
  assert.equal(runtime.getDropboxState().phase, "connected");
  assert.equal(runtime.getDropboxState().conflicts.length, 0);
  assert.equal((await activeSets(destinations)).sets[0].hash, remote.hash);
  const cloud = await createSaveCollection(server);
  for (const original of [local, remote]) {
    assert.deepEqual((await readSnapshot(cloud, await saveProfileId(original), original.hash)).files, original.files);
  }
  assert.deepEqual(await syncStore.all(key("preserved", "")), []);
  const uploads = server.uploads;
  await launchAndWait(runtime);
  assert.equal(server.uploads, uploads, "a settled automatic decision must not republish");
});

test("a concurrent Dropbox revision is never overwritten by a stale upload", async (t) => {
  const { runtime, destinations, server } = await setup(t);
  await launchAndWait(runtime);
  const current = (await activeSets(destinations)).sets[0];
  const profile = await saveProfileId(current);
  const local = await changedSet(current, "new local save");
  const remote = await changedSet(current, "concurrent remote save");
  const staged = fakeNativeStorage();
  await writeSnapshot(staged, await makeSnapshot(remote));
  let raced = false;
  server.onRequest = ({ op, name }) => {
    if (!raced && op === "upload" && name === `${profile}.zip`) {
      raced = true;
      server.files.set(name, staged.files.get(name));
    }
  };
  await runtime.queuePlayerSave(local);
  await launchAndWait(runtime);
  const cloud = await createSaveCollection(server);
  assert.ok(raced);
  assert.equal(cloud.head(profile).active, remote.hash);
  assert.deepEqual((await runtime.downloadDropboxBackup(local.destination, local.hash)).files, local.files);
  assert.equal(await syncStore.get(key("pending", profile)), undefined);
});

test("the Dropbox cutover keeps pending saves and ignores old sync baselines", async (t) => {
  const { runtime, storage, destinations, server } = await setup(t);
  const set = (await activeSets(destinations)).sets[0], profile = await saveProfileId(set);
  const pending = await changedSet(set, "completed pending save from before the cutover");
  const legacy = { id: `${account}/saves-v1/base/${profile}`, hash: set.hash, tips: ["b".repeat(64)] };
  await syncStore.put(legacy);
  await syncStore.put({ id: `${account}/saves-v1/pending/${profile}`, profile, set: pending });
  await runtime.syncDropbox({ beforeLaunch: true });
  assert.equal(runtime.getDropboxState().phase, "connected");
  const cloud = await createSaveCollection(server);
  assert.equal(cloud.head(profile).active, pending.hash);
  assert.deepEqual((await readSnapshot(cloud, profile, pending.hash)).files, pending.files);
  assert.deepEqual(await syncStore.get(legacy.id), legacy, "other layouts remain untouched");
  assert.ok(server.files.size > 0);
});

test("Export all includes cloud-only editions and protects a completed unsynced save", async (t) => {
  const catalog = ["sky", "queen"].map(target => ({ target, displayTitle: target }));
  const { runtime, destinations, server } = await setup(t, "browser save", catalog);
  const browser = await activeSets(destinations);
  const [local] = browser.sets;
  const remote = await changedSet(local, "different cloud save");
  const pending = await changedSet(local, "completed pending save");
  const queen = { destination: destinations.find(({ family }) => family === "queen"),
    files: [{ path: "queen.s01", data: bytes("cloud-only save"), modifiedAt: 300 }] };
  queen.hash = await identifySet(queen);
  await writeSnapshot(server, await makeSnapshot(remote));
  await writeSnapshot(server, await makeSnapshot(queen));
  const profile = await saveProfileId(pending);
  await syncStore.put({ id: key("pending", profile), profile, set: pending });
  const { sets: exported, issues } = await runtime.collectSaveExport(async () => ({ ...await activeSets(destinations), destinations, stored: [] }));
  assert.deepEqual(issues, []);
  assert.deepEqual(exported.filter(set => !set.id).map(set => set.hash), [pending.hash, queen.hash]);
  assert.deepEqual(new Set(exported.filter(set => set.id).map(set => set.hash)), new Set([local.hash, remote.hash]));
  assert.deepEqual((await activeSets(destinations)).sets.map(set => set.hash), [local.hash]);
});

test("import comparison verifies cloud-only exports, distinguishes recoveries, and follows Dropbox revisions", async t => {
  const { runtime, destinations, server } = await setup(t, null, [
    { target: "queen", displayTitle: "Flight of the Amazon Queen" },
    { target: "lure", displayTitle: "Lure of the Temptress" },
  ]);
  const [destination, unrelated] = destinations;
  const current = { destination, files: [{ path: "queen.s01", data: bytes("cloud-only"), modifiedAt: 300 }] };
  current.hash = await identifySet(current);
  const archived = await changedSet(current, "older copy");
  await writeSnapshot(server, await makeSnapshot(current));
  await writeSnapshot(server, await makeSnapshot(archived, [], false));
  const { sets, issues } = await runtime.collectSaveExport(async () => ({ ...await activeSets(destinations), destinations }));
  assert.deepEqual(issues, []);
  const parsed = await readSaveImport([await exportScummvmSaves(sets)], destinations);
  const rows = parsed.map(sourceSet => ({ sourceSet, destination, choice: sourceSet.recovery ? "stored" : "imported" }));
  assert.deepEqual(rows.map(row => row.sourceSet.hash), [current.hash, archived.hash]);

  const unrelatedSet = { destination: unrelated, files: [{ path: "lure.001", data: bytes("unrelated"), modifiedAt: 300 }] };
  unrelatedSet.hash = await identifySet(unrelatedSet);
  const unrelatedSnapshot = await writeSnapshot(server, await makeSnapshot(unrelatedSet));
  const requests = [];
  server.onRequest = request => requests.push(request);
  const uploads = server.uploads;
  const before = (await activeSets(destinations)).revision;
  const oldAsCurrent = { ...rows[1], sourceSet: { ...parsed[1], recovery: false }, choice: "imported" };
  assert.deepEqual(await runtime.findDropboxImportMatches([...rows, oldAsCurrent]), {
    matches: new Set(parsed), unavailable: false,
  });
  assert.ok(requests.every(({ name }) => name !== unrelatedSnapshot.id + ".zip"));
  assert.equal(server.uploads, uploads);
  assert.equal((await activeSets(destinations)).revision, before);

  const newer = await changedSet(current, "new current version");
  const updated = await writeSnapshot(server, await makeSnapshot(newer));
  assert.deepEqual(await runtime.findDropboxImportMatches(rows), { matches: new Set([parsed[1]]), unavailable: false });
  server.files.set(updated.id + ".zip", new Blob(["damaged cloud copy"]));
  assert.deepEqual(await runtime.findDropboxImportMatches(rows), { matches: new Set([parsed[1]]), unavailable: true });
});

async function changedSet(set, contents) {
  const changed = { ...set, files: set.files.map(file => ({ ...file, data: bytes(contents), modifiedAt: 500 })) };
  changed.hash = await identifySet(changed);
  return changed;
}

test("offline startup restores newer pending bytes and passive scans cannot replace them", async t => {
  const game = { target: "sky", engineId: "sky", gameId: "sky", displayTitle: "Beneath a Steel Sky" };
  const { runtime, destinations, server } = await setup(t, "old committed save", [game]);
  await runtime.syncDropbox();
  const old = (await activeSets(destinations)).sets[0];
  const profile = await saveProfileId(old);
  const latest = await changedSet(old, "only durable copy of new progress");
  const id = key("pending", profile);
  await syncStore.put({ id, profile, set: latest });
  await updateActive("scummweb.continue.v1:catalog:sky", {
    schemaVersion: 1, target: "sky", engineId: "sky", gameId: "sky", supported: true,
    saves: [{ slot: 1, name: old.files[0].path, size: old.files[0].data.length, modifiedAt: old.files[0].modifiedAt }],
  });
  navigator.onLine = false;
  server.offline = true;
  await prepareDropboxLaunch("catalog:sky", game);
  const coordinator = await import("../app/dropbox/runtime.mjs");
  const native = {
    location: { href: "https://example.test/scummvm.html?hostPlayer=1&catalogSaveTarget=sky" },
    __scummwebSaveStatus: { target: "sky" },
    __scummwebSaveStorage: await openSaveStorage(),
    FS: {
      readdir: () => [old.files[0].path],
      lstat: () => ({ mode: 0x8000, size: old.files[0].data.length, mtime: old.files[0].modifiedAt }),
      isDir: () => false,
      isFile: () => true,
      readFile: () => old.files[0].data,
    },
  };
  assert.equal(native.__scummwebSaveStorage.isCommitted(), true);
  const restored = (await activeSets(destinations)).sets[0];
  await reportDropboxSave(native, game);
  await coordinator.syncDropbox();
  assert.equal((await syncStore.get(id))?.set.hash, latest.hash);
  assert.equal(restored.hash, latest.hash);
  navigator.onLine = true;
  server.offline = false;
  await coordinator.syncDropbox();
  assert.equal(await syncStore.get(id), undefined);
  const cloud = await createSaveCollection(server);
  assert.equal(cloud.head(profile).active, latest.hash);
  assert.equal(server.files.size, 1);
  assert.equal((await activeSets(destinations)).sets[0].hash, latest.hash);
});

test("damaged cloud history restores the durable working copy ahead of older cloud history", async t => {
  const { runtime, destinations, server } = await setup(t, null);
  const set = { destination: destinations[0], files: [{ path: "SKY-VM.001", data: bytes("old cloud progress"), modifiedAt: 100 }] };
  set.hash = await identifySet(set);
  const profile = await saveProfileId(set);
  const verified = await writeSnapshot(server, await makeSnapshot(set));
  const damaged = await makeSnapshot(await changedSet(set, "different cloud progress"), [verified.id]);
  server.files.set(damaged.id + ".zip", new Blob(["unreadable"]));
  const latest = await changedSet(set, "newer local-only progress");
  await syncStore.put({ id: key("pending", profile), profile, set: latest });
  await runtime.syncDropbox({ beforeLaunch: true, launchDestinationKey: "catalog:sky" });
  assert.equal((await activeSets(destinations)).sets[0].hash, latest.hash);
  assert.equal((await syncStore.get(key("pending", profile))).set.hash, latest.hash);
  await runtime.syncDropbox();
  assert.equal(runtime.getDropboxState().phase, "waiting");
});

test("a committed deletion of the final slot syncs and cannot resurrect on launch", async t => {
  const { runtime, destinations, server } = await setup(t);
  await runtime.syncDropbox();
  const [initial] = (await activeSets(destinations)).sets;
  const profile = await saveProfileId(initial);
  const previous = await syncStore.get(key("base", profile));
  const storage = await openSaveStorage();
  const empty = { ...initial, files: [] };
  empty.hash = await identifySet(empty);
  await applyImport({ storage, revision: storage.revision, destinations, preserve: () => {},
    rows: [{ set: empty, destinationKey: initial.destination.key, choice: "imported" }] });
  await updateActive("scummweb.continue.v1:catalog:sky", {
    schemaVersion: 1, target: "sky", destinationKey: "catalog:sky", emptyAfterDelete: true, saves: [], pending: [],
  });
  assert.deepEqual((await activeSets(destinations)).sets, []);
  await launchAndWait(runtime);
  const head = (await createSaveCollection(server)).head(profile);
  assert.equal(head.active, empty.hash);
  assert.equal((await readBackup(server.downloadRevision(previous.tips[0])))[0].hash, initial.hash);
  assert.equal(server.files.size, 1);
  assert.deepEqual((await activeSets(destinations)).sets, []);
});

test("Dropbox keeps the verified cloud head when IndexedDB returns truncated save bytes", async t => {
  const { runtime, destinations, server } = await setup(t, "the original complete save");
  await runtime.syncDropbox();
  const old = (await activeSets(destinations)).sets[0];
  const profile = await saveProfileId(old);
  const storage = await openSaveStorage();
  const tree = readSaveTree(storage, "");
  const inode = tree.inode(tree.files[old.files[0].path]);
  assert.equal(inode.size, old.files[0].data.length);
  storage.setValue(inode.dataKey, bytes("torn"));
  await storage.commit();
  await runtime.syncDropbox();
  const cloud = await createSaveCollection(server);
  const head = cloud.head(profile);
  assert.equal(head.active, old.hash);
  assert.deepEqual((await readSnapshot(cloud, profile, head.active)).files[0].data, old.files[0].data);
  assert.equal(await syncStore.get(key("pending", profile)), undefined);
});
