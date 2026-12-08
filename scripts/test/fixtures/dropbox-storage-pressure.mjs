import { prepareDropboxLaunch } from "/app/dropbox/bridge.mjs";
import { connectionKey } from "/app/dropbox/client.mjs";
import { recordKey } from "/app/dropbox/local-cache.mjs";
import { readSnapshot, saveProfileId } from "/app/dropbox/protocol.mjs";
import { createEditionCollection } from "/app/dropbox/edition-collection.mjs";
import { fakeNativeStorage } from "/fixture-provider.mjs";
import { recordRecentGameStorage } from "/app/recent-game-storage.mjs";
import { exportScummvmSaves, readSaveImport, streamScummvmSaves } from "/app/save-backups/scummvm-transfer.mjs";
import { collectSaveExport, requiresDropboxRestore, syncDropbox } from "/app/dropbox/runtime.mjs";
import { syncStore } from "/app/dropbox/store.mjs";
import { applyImport, getActiveSaveSets, getSaveDestinations, identifySet } from "/app/save-backups/backups.mjs";
import { editionKey, editionLockName, saveLaunchBlocked, saveLockName } from "/web-shell/save-editions.mjs";
import { openSaveStorage } from "/web-shell/save-storage.mjs";

const mib = 1024 * 1024;
const config = "[cloud]\ncurrent_storage=1\nstorage_Dropbox_access_token=fixture-token\n";
const account = "browser-storage-test";
const connectionId = "browser-storage-test-connection";
const checks = [];

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function run() {
  expect(!(await indexedDB.databases()).length && localStorage.length === 0, "Use an unused fixture origin.");
  const { games } = await (await fetch("/games.json")).json();
  const destinations = await getSaveDestinations(games, []);
  const active = async () => (await getActiveSaveSets(await openSaveStorage(), destinations)).sets;
  let headroom = 64 * mib;
  Object.defineProperty(navigator.storage, "estimate", {
    configurable: true,
    value: async () => {
      return { usage: 100 * mib, quota: 100 * mib + headroom };
    },
  });

  const cloud = fakeNativeStorage();
  let raceAtListing, pendingWrite;
  window.answerFixtureCloudRequest = async ({ op, config: suppliedConfig }) => {
    expect(op === "init" && suppliedConfig === config, "Unexpected provider initialization.");
    return {};
  };
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (url, options) => cloud.editionFetch(url, options, nativeFetch);
  cloud.onRequest = async ({ op }) => {
    if (op === "list" && raceAtListing) {
      raceAtListing = false;
      await syncStore.put(pendingWrite);
    }
  };

  localStorage.setItem(connectionKey, JSON.stringify({ enabled: true, accountId: account, connectionId }));
  await syncStore.put({ id: "native/dropbox/" + account, connectionId, config, refreshAfter: Date.now() + 60 * 60 * 1000 });

  const names = { sky: "SKY-VM.001", queen: "queen.s01", lure: "lure.001", drascula: "drascula.001", "dreamweb-cd": "dreamweb.001" };
  const originals = await Promise.all(destinations.filter(({ family }) => names[family]).map(async destination => {
    const set = { destination: { ...destination, isolated: true },
      files: [{ path: names[destination.family], data: new TextEncoder().encode(destination.family), modifiedAt: 1000 }] };
    return { ...set, hash: await identifySet(set), profile: await saveProfileId(set) };
  }));
  const storage = await openSaveStorage();
  await applyImport({ storage, destinations, revision: storage.revision, initialConfig: "[scummvm]\n",
    preserve: () => {}, rows: originals.map(set => ({ set, destinationKey: set.destination.key, choice: "imported" })) });
  await syncDropbox();

  const archived = () => createEditionCollection(cloud);
  const baseline = await archived();
  const complete = await active();
  expect(complete.length === originals.length, "Initial sync changed the working edition count.");
  for (const set of originals) expect(baseline.head(set.profile).active === set.hash, `Missing verified cloud copy for ${set.destination.key}.`);
  checks.push("working copies verified in the cloud");

  const evict = originals.find(({ destination }) => destination.family === "queen");
  const playing = originals.find(({ destination }) => destination.family === "sky");
  const pending = originals.find(({ destination }) => destination.family === "lure");
  const latest = { destination: pending.destination,
    files: [{ ...pending.files[0], data: new TextEncoder().encode("new pending progress"), modifiedAt: 2000 }] };
  latest.hash = await identifySet(latest);
  pendingWrite = { id: recordKey(account, "pending", pending.profile), profile: pending.profile, set: latest };

  const playingReady = Promise.withResolvers(), stopPlaying = Promise.withResolvers();
  const player = navigator.locks.request(saveLockName, { mode: "shared" }, () =>
    navigator.locks.request(editionLockName(editionKey("", playing.destination.family)), async () => {
      playingReady.resolve();
      await stopPlaying.promise;
    }));
  try {
    await playingReady.promise;
    raceAtListing = true;
    headroom = 8 * mib;
    await syncDropbox();
    const remaining = await active();
    expect(remaining.length === originals.length && remaining.some(set => set.hash === evict.hash),
      "A low storage estimate removed a working copy.");
    expect(!await requiresDropboxRestore(evict.destination.key), "Sync should not have made a working edition cloud-only.");
    checks.push("low estimate kept all working saves");

    expect(!raceAtListing && remaining.some(set => set.hash === playing.hash)
      && remaining.some(set => set.hash === pending.hash), "A running or newly pending edition was lost.");
    const queued = await syncStore.get(pendingWrite.id);
    const afterPressure = await archived();
    expect(queued?.set.hash === latest.hash || afterPressure.head(pending.profile).snapshots.includes(latest.hash),
      "Newly pending bytes are missing from both the outbox and Dropbox.");
    checks.push("pending bytes and running edition retained");
  } finally {
    stopPlaying.resolve();
    await player;
  }

  headroom = 64 * mib;
  const recent = ["catalog:dreamweb-cd", pending.destination.key, playing.destination.key];
  for (const destination of recent) await recordRecentGameStorage(destination);
  await syncDropbox();
  const working = await active();
  expect(working.length === recent.length && working.every(({ destination }) => recent.includes(destination.key)),
    "Sync did not retain the three recently played working copies.");
  expect((await syncStore.get(recordKey(account, "evicted", evict.destination.key)))?.hash === evict.hash,
    "The removed working copy has no verified Dropbox receipt.");
  checks.push("three recent working copies retained after verified eviction");
  await syncDropbox({ beforeLaunch: true, launchDestinationKey: evict.destination.key, featured: true });
  expect(!(await active()).some(set => set.destination.key === evict.destination.key), "Featuring an older game restored its saves.");
  checks.push("featuring an older edition left its saves in Dropbox");
  const portable = await collectSaveExport(async () => ({ sets: await active(), stored: [], destinations }));
  expect(!portable.issues.length && portable.sets.some(set => set.hash === evict.hash && !set.id),
    "Export all missed the cloud-only edition.");
  checks.push("export includes the cloud-only edition");

  const directory = await navigator.storage.getDirectory();
  const filename = "streamed-saves.zip";
  const file = await directory.getFileHandle(filename, { create: true });
  const beforeExportWrites = cloud.uploads;
  try {
    const progress = [];
    const overall = [];
    const onProgress = activity => progress.push(activity);
    await streamScummvmSaves(file, async writeSet => {
      const { issues } = await collectSaveExport(async () => ({ sets: await active(), stored: [], destinations }),
        { requireDropbox: true, writeSet, onProgress, onOverallProgress: (done, total) => overall.push({ done, total }) });
      expect(!issues.length, issues.join(" "));
    }, { includeDesktopCheckpoints: false, onProgress });
    for (const stage of ["download", "verify", "write"]) {
      expect(progress.some(activity => activity.stage === stage && activity.title === evict.destination.title && activity.percentage === 100),
        `Expected measured ${stage} progress for the cloud-only game.`);
    }
    expect(overall[0]?.done === 0 && overall.at(-1)?.done === overall[0]?.total
      && overall.some(({ done, total }) => done > 0 && done < total), "The Dropbox export did not track work across editions.");
    const backup = await file.getFile();
    const copies = await readSaveImport([backup], destinations);
    expect(portable.sets.every(set => copies.some(copy => copy.hash === set.hash)), "The streamed ZIP lost save bytes.");
    expect(copies.some(set => set.hash === evict.hash && !set.recovery)
      && cloud.uploads === beforeExportWrites && !(await active()).some(set => set.hash === evict.hash),
      "A streamed backup missed the cloud-only copy, restored it to the browser or wrote to Dropbox.");
    const controller = new AbortController();
    try {
      await streamScummvmSaves(file, async writeSet => {
        await writeSet(evict);
        controller.abort();
      }, { signal: controller.signal });
      throw new Error("The canceled backup unexpectedly finished.");
    } catch (error) {
      expect(error.name === "AbortError", error.message);
    }
    const retained = await readSaveImport([await file.getFile()], destinations);
    expect(retained.length === copies.length && copies.every(set => retained.some(copy => copy.hash === set.hash)),
      "Canceling rewrote the existing destination ZIP.");
  } finally { await directory.removeEntry(filename); }
  checks.push("Dropbox export streamed native saves to a file and preserved it on cancel");

  const beforeLaunchWrites = cloud.uploads;
  const originalLockRequest = navigator.locks.request;
  const restoringEdition = editionKey("", evict.destination.family);
  const otherEdition = editionKey("", playing.destination.family);
  let observedRestore = false;
  navigator.locks.request = (name, options, callback) => {
    if (name !== editionLockName(restoringEdition)) return originalLockRequest.call(navigator.locks, name, options, callback);
    return originalLockRequest.call(navigator.locks, name, options, async lock => {
      if (lock) {
        const snapshot = await navigator.locks.query();
        expect(saveLaunchBlocked(snapshot, restoringEdition), "The game being restored should show Updating.");
        expect(!saveLaunchBlocked(snapshot, otherEdition), "An unrelated hero should keep its launch action during a Dropbox restore.");
        observedRestore = true;
      }
      return callback(lock);
    });
  };
  try {
    await prepareDropboxLaunch(evict.destination.key, games.find(({ target }) => target === evict.destination.family));
  } finally { delete navigator.locks.request; }
  expect(observedRestore, "The restore did not take its own edition lock.");
  checks.push("updating applies only to the edition being restored");
  await recordRecentGameStorage(evict.destination.key);
  await syncDropbox();
  const restored = (await active()).find(set => set.destination.key === evict.destination.key);
  expect(restored?.hash === evict.hash && restored.files[0].modifiedAt === evict.files[0].modifiedAt,
    "Launch did not restore the original verified bytes and file time.");
  const remote = await readSnapshot(await archived(), evict.profile, evict.hash);
  expect(remote.hash === restored.hash && cloud.uploads === beforeLaunchWrites
    && !await requiresDropboxRestore(evict.destination.key), "Restore changed cloud history or left the eviction receipt behind.");
  checks.push("launch restored the exact files without a cloud write");

  const large = [];
  for (const [index, original] of [playing, evict].entries()) {
    const set = { destination: original.destination, files: [{ ...original.files[0], data: new Uint8Array(33 * mib).fill(index + 1) }] };
    large.push({ ...set, hash: await identifySet(set) });
  }
  const archive = await exportScummvmSaves(large);
  expect(archive.size > 64 * mib, "The round trip must exceed 64 MiB.");
  const restoredLarge = await readSaveImport([archive], destinations);
  const view = await openSaveStorage();
  await applyImport({ storage: view, destinations, revision: view.revision,
    rows: restoredLarge.map(set => ({ set, destinationKey: set.destination.key, choice: "imported" })) });
  const persisted = await active();
  expect(large.every(set => persisted.some(item => item.hash === set.hash)), "The large transfer changed save bytes.");
  checks.push("66 MiB library round-tripped through IndexedDB");
}

const report = await run().then(() => ({ ok: true, checks }), error => ({ ok: false, error: error.stack, checks }));
document.querySelector("#result").textContent = report.ok ? "Storage pressure integration passed." : report.error;
await fetch(`/result${location.pathname}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(report) });
