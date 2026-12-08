import { createNativeCloudClient, credentialKey, dropboxNativeConfig } from "../cloud/native-client.mjs";
import { trackCloudTransfers } from "../cloud/transfer-progress.mjs";
import { trackSaveOperation } from "../save-backups/operation-progress.mjs";
import { authorizationRequest, connectionKey, DropboxError, exchangeCode, sessionKey } from "./client.mjs";
import { publishProfile, readSnapshot, saveProfileId } from "./protocol.mjs";
import { createEditionCollection } from "./edition-collection.mjs";
import { dropboxRetryPrefix } from "./edition-transport.mjs";
import { syncStore } from "./store.mjs";
import { cloudSaveStatus, openHistoryCache, recordKey, rememberCloudSave, withSaveAccess } from "./local-cache.mjs";
import { readHeroSaveOrder } from "./hero-save-order.mjs";
import { syncPlayActivity } from "./activity-sync.mjs";
import { activityCacheKey } from "../game-player/activity.mjs";
import { applyImport, destinationMatches, getActiveSaveSets, getSaveDestinations, identifySaveTimes, identifySet, matchDestination,
  preserveSets, readSaveImportStamp, readStoredSets, saveImportKey, saveLockName, withoutIncompleteFiles } from "../save-backups/backups.mjs";
import { captureFilesystem, replaceEmptySaveFile, restoreSaveGroups } from "../save-backups/filesystem.mjs";
import { baseballRecordsPath, hasEmptyBaseballRecords, newestBaseballRecords } from "../save-backups/baseball-records.mjs";
import { readIncompleteSaveWrites } from "../save-backups/incomplete-writes.mjs";
import { readGameSources } from "../game-sources.mjs";
import { readVersionSaveNamespace } from "../game-versions.mjs";
import { maxLocalGames, readRecentGameStorage } from "../recent-game-storage.mjs";
import { getRecentGameTargets } from "../recent-games.js";
import { saveIndexPrefix } from "../../web-shell/continue-saves.mjs";
import { editionDirectory, editionKey, editionLockName, matchesLegacySave, readSaveTree, saveDirectory } from "../../web-shell/save-editions.mjs";
import { ensureSaveStorage, openSaveStorage } from "../../web-shell/save-storage.mjs";

const ownerKey = "scummweb.dropbox-owner.v1";
const listeners = new Set();
let state = { phase: "disconnected", message: "", conflicts: [], checking: false, verified: false, dropboxFull: false,
  transferProgress: null, overallProgress: null };
let flight = null, flightController, queue = Promise.resolve(), generation = 0, contextPromise;
let connecting = false, localGeneration = 0;
let flightPriority, flightPlayback, playing;
let launchSyncSnapshot = null;
let preparedFeaturedLaunch;
const editionGenerations = new Map();
const syncLockName = "scummweb-dropbox-sync";
const backgroundSyncIntervalMs = 30_000;
let activityController;
const restoreSpaceWait = new Map();
const downloadedRestores = new Map();
const restoreSpaceMessage = "Browser storage is full. Saves that could not be restored are retained in Dropbox.";
const cloudChangedMessage = "Cloud saves changed during sync. Checking them again shortly.";
const isQuotaError = (error) => [error?.name, error?.cause?.name].includes("QuotaExceededError");
const editionGeneration = (keys) => Math.max(0, ...keys.map(key => editionGenerations.get(key) ?? 0));
const appKey = () => process.env.NEXT_PUBLIC_DROPBOX_APP_KEY || "";
export function dropboxConfigured() { return Boolean(appKey()); }
export function getDropboxState() { return state; }
export function subscribeDropbox(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export async function waitForDownloadedSave(destinationKey) {
  const pending = downloadedRestores.get(destinationKey);
  return pending ? Boolean((await pending.catch(() => null))?.restored) : false;
}
export async function requiresDropboxRestore(destinationKey) {
  if (!destinationKey) return false;
  const account = connection()?.accountId;
  const known = cloudSaveStatus(destinationKey);
  return Boolean(known?.needsRestore || account && globalThis.indexedDB
    && await syncStore.get(recordKey(account, "evicted", destinationKey)));
}
export async function hasLocalDropboxFiles(destinationKey) {
  if (!destinationKey || destinationKey === "shared") return false;
  const family = destinationKey.startsWith("catalog:") ? destinationKey.slice(8) : null;
  const namespace = family ? "" : destinationKey;
  const edition = editionKey(namespace, family);
  if (!edition) return false;
  const storage = await openSaveStorage();
  const { editionRoot, files, inode } = readSaveTree(storage, edition, namespace);
  return Object.entries(files).some(([name, key]) => {
    if (!editionRoot && !namespace && !destinationMatches({ family }, name)) return false;
    if (name === "timestamps") return false;
    const file = inode(key);
    return file?.type === 0x8000 && file.size > 0 && storage.getBytes(file.dataKey)?.length === file.size;
  });
}
async function withBackupCollection(action, { signal, timeout = 180_000, profile, deferArchives = false, onProgress } = {}) {
  const auth = session();
  if (!auth) throw new DropboxError("Connect to Dropbox to view these backups.");
  const signals = [signal, timeout === null ? null : AbortSignal.timeout(timeout)].filter(Boolean);
  const operation = AbortSignal.any(signals);
  const check = () => {
    operation.throwIfAborted();
    if (session()?.connectionId !== auth.connectionId || session()?.accountId !== auth.accountId) {
      throw new DropboxError("Dropbox disconnected.", "cancelled");
    }
  };
  const transport = await createNativeCloudClient(auth, { signal: operation });
  try {
    const editionTransport = transport.editionTransport();
    const client = await createEditionCollection(onProgress ? trackCloudTransfers(editionTransport, onProgress) : editionTransport,
      await openHistoryCache(auth.accountId, { persist: false }), { profile, deferArchives });
    const result = await action(client, auth.accountId, check);
    check();
    return result;
  } finally { transport.close(); }
}
export async function listDropboxBackups(destination, signal) {
  const profile = await saveProfileId({ destination });
  return withBackupCollection(client => client.backups(profile), { signal, profile });
}
export async function downloadDropboxBackup(destination, hash, signal) {
  const profile = await saveProfileId({ destination });
  return withBackupCollection(client => client.snapshot(profile, hash), { signal, profile });
}

export async function findDropboxImportMatches(rows, { onOverallProgress, onProgress } = {}) {
  const profiles = new Map();
  for (const row of rows) {
    const profile = await saveProfileId({ destination: row.destination });
    if (!profiles.has(profile)) profiles.set(profile, []);
    profiles.get(profile).push(row);
  }
  return withBackupCollection(async (client, _account, check) => {
    const matches = new Set();
    let unavailable = false;
    let completed = 0;
    onOverallProgress?.(0, profiles.size);
    for (const [profile, candidates] of profiles) {
      check();
      await client.loadProfile(profile, {
        includeRecovery: candidates.some(({ choice }) => choice === "stored"),
        title: candidates[0].destination.title,
      });
      const head = client.head(profile);
      const damaged = client.damagedArchives(profile);
      for (const { sourceSet, choice } of candidates) {
        // A recovery copy cannot stand in for the current save.
        const stored = choice === "stored";
        const present = stored ? head.snapshots.includes(sourceSet.hash) : head.active === sourceSet.hash;
        if (present) matches.add(sourceSet);
        else if (damaged.some(({ current }) => current || stored)) unavailable = true;
      }
      client.releaseProfile(profile);
      onOverallProgress?.(++completed, profiles.size);
    }
    return { matches, unavailable };
  }, { deferArchives: true, onProgress });
}

export function hasDropboxSaveConnection() {
  return Boolean(session());
}

export function dropboxSaveAccount() {
  return connection()?.accountId ?? null;
}

async function knownCloudOnlySaves(account, destinations) {
  const prefix = recordKey(account, "evicted", "");
  const receipts = await syncStore.all(prefix);
  const keys = new Set(receipts.map(({ id }) => id.slice(prefix.length)));
  for (const { key } of destinations) if (cloudSaveStatus(key)?.needsRestore) keys.add(key);
  return Promise.all([...keys].map(async key => {
    const destination = destinations.find(item => item.key === key);
    const profile = destination && await saveProfileId({ destination });
    return { key, destination, profile };
  }));
}

export async function hasEvictedDropboxSaves() {
  const account = connection()?.accountId;
  return Boolean(account && (await syncStore.all(recordKey(account, "evicted", ""))).length);
}

function recentSaveProfiles(profilesByDestination) {
  const recent = readRecentGameStorage().map(({ destination, key }) => destination || key);
  for (const target of getRecentGameTargets()) {
    const key = target.startsWith("source:") ? readVersionSaveNamespace(target.slice(7))
      : target === "dreamweb" ? "catalog:dreamweb-cd" : `catalog:${target}`;
    if (key) recent.push(key);
  }
  return new Set([...new Set(recent)].slice(0, maxLocalGames).map(key => profilesByDestination.get(key) ?? key));
}

const sameQueuedSave = (record, previous) => record.importGeneration === previous.importGeneration
  && record.set.hash === previous.set.hash && record.set.files.every(({ path, modifiedAt }, index) => {
    const old = previous.set.files[index];
    return old?.path === path && old.modifiedAt === modifiedAt;
  });

async function acknowledgePending({ pending }) {
  if (pending) await syncStore.removeIf(pending.id, latest => sameQueuedSave(latest, pending));
}

export async function collectSaveExport(readBrowser, {
  localOnly = false, includeRecovery = true, destination = null, requireDropbox = false, onStage, onProgress, onOverallProgress, writeSet, signal,
} = {}) {
  const selectedProfile = destination && await saveProfileId({ destination });
  const selected = set => !destination || Boolean(matchDestination(set, [destination]));
  let readingProfile, completed = 0, total = 0;
  const reportActivity = activity => {
    onProgress?.(activity);
    if (readingProfile && activity?.name?.startsWith(readingProfile) && activity.direction === "download"
      && Number.isInteger(activity.percentage)) {
      // Leave room for verification and writing the verified files to ZIP.
      onOverallProgress?.(completed + activity.percentage / 200, total);
    }
  };
  async function collect(client, account = connection()?.accountId, check = () => signal?.throwIfAborted()) {
    onStage?.("read-device");
    // Read tracking before capturing the active tree. A cloud restore commits
    // the tree before advancing its baseline, so a newer baseline cannot be
    // paired with an older browser snapshot and misclassified as a local edit.
    const prefix = recordKey(account, "base", "");
    const [tracked, queued = [], preserved = []] = account ? await syncStore.allPrefixes([
      prefix, recordKey(account, "pending", ""), ...(includeRecovery ? [recordKey(account, "preserved", "")] : []),
    ]) : [[], [], []];
    const baselines = new Map(tracked.map(record => [record.id.slice(prefix.length), record]));
    const { sets, stored = [], destinations, incomplete = [], imports = new Map() } = await readBrowser();
    const pending = new Set();
    const active = new Map(), recovery = new Map();
    const writtenCurrent = new Set(), writtenDestinations = new Set();
    const pendingIssues = new Map(), issues = new Set();
    const titles = new Map(await Promise.all(destinations.map(async destination => [await saveProfileId({ destination }), destination.title])));
    const retain = set => {
      if (!includeRecovery || !selected(set)) return;
      const key = `${set.destination.fingerprint || set.destination.key}:${set.hash}`;
      if (set.files.length && !recovery.has(key)) recovery.set(key, { ...set, id: set.hash });
    };
    async function writeRecovery(set) {
      if (writeSet) {
        check();
        if (set.files.length && selected(set)) await writeSet({ ...set, id: set.hash });
      } else retain(set);
    }
    async function writeCurrent(profile, set) {
      if (writeSet) {
        active.delete(profile);
        if (!set?.files.length) return;
        check();
        await writeSet(set);
        writtenCurrent.add(profile);
        writtenDestinations.add(set.destination.key);
      } else if (set) active.set(profile, set);
      else active.delete(profile);
    }
    const readArchive = async (profile, hash, role) => {
      try { return await client.snapshot(profile, hash); }
      catch (error) {
        if (error.kind !== "integrity" && error.kind !== "changed") throw error;
        issues.add(`A Dropbox ${role} ZIP for ${titles.get(profile) ?? "an unrecognized game"} could not be verified.`);
      }
    };
    for (const set of [...stored, ...preserved.map(item => item.set)]) retain(set);
    for (const entry of incomplete) {
      if (destination && entry.destinationKey !== destination.key) continue;
      const interruptedDestination = destinations.find(item => item.key === entry.destinationKey);
      const message = `An interrupted write for ${entry.title} was excluded.`;
      if (interruptedDestination) pendingIssues.set(await saveProfileId({ destination: interruptedDestination }), message);
      else issues.add(message);
    }
    for (const set of sets) {
      if (!selected(set)) continue;
      const profile = await saveProfileId(set);
      if (pendingIssues.has(profile) || incomplete.some(entry => entry.destinationKey === set.destination.key)) {
        if (includeRecovery) retain(await withoutIncompleteFiles(set, incomplete));
      } else if (active.has(profile)) retain(set);
      else active.set(profile, set);
    }
    for (const item of queued) {
      const { profile, set } = item;
      if (!selected(set)) continue;
      const browser = active.get(profile);
      const imported = browser && imports.get(browser.destination.key);
      if (browser && browser.hash !== set.hash && client) await client.loadProfile(profile, { title: browser.destination.title });
      const head = client?.head(profile);
      if (browser && browser.hash !== set.hash && (imported && item.importGeneration !== imported.generation
          || head?.active === browser.hash && head.alternatives.includes(set.hash))) {
        retain(set);
        continue;
      }
      if (browser && browser.hash !== baselines.get(profile)?.hash && browser.hash !== set.hash) retain(browser);
      active.set(profile, set);
      pending.add(profile);
    }
    const cloudProfiles = client ? new Set(client.profiles()) : new Set();
    total = writeSet ? cloudProfiles.size + [...active.keys()].filter(profile => !cloudProfiles.has(profile)).length : 0;
    onOverallProgress?.(0, total);
    if (client) {
      onStage?.("collect-dropbox");
      for (const profile of cloudProfiles) {
        check();
        readingProfile = profile;
        const local = active.get(profile);
        const title = titles.get(profile) ?? "Dropbox saves";
        await client.loadProfile(profile, { includeRecovery, title });
        const cloudHash = client.head(profile).active;
        if (!includeRecovery && local && cloudHash && local.hash !== cloudHash) await client.loadProfile(profile, { title });
        for (const { current } of client.damagedArchives(profile)) {
          if (!current && !includeRecovery) continue;
          issues.add(`A Dropbox ${current ? "current" : "recovery"} ZIP for ${titles.get(profile) ?? "an unrecognized game"} could not be verified.`);
        }
        const { active: hash, times, fileCount, alternatives } = client.head(profile);
        let current = local;
        let cloudRecovery = false;
        const sameContent = local?.hash === hash;
        if (hash && !(sameContent && await identifySaveTimes(local) === times)) {
          const backedUp = local && !pending.has(profile) && alternatives.includes(local.hash);
          const base = baselines.get(profile);
          const changed = local && (local.hash !== base?.hash || base?.times && await identifySaveTimes(local) !== base.times);
          if (local && (pending.has(profile) || changed) && !backedUp) {
            cloudRecovery = Boolean((writeSet || includeRecovery) && fileCount && !sameContent);
          } else if (fileCount) {
            const set = await readArchive(profile, hash, "current");
            if (set) {
              if (backedUp) retain(local);
              current = set;
            }
          } else {
            if (backedUp) retain(local);
            current = undefined;
          }
        }
        await writeCurrent(profile, current);
        if (cloudRecovery) {
          const set = await readArchive(profile, hash, "current");
          if (set) await writeRecovery(set);
        }
        for (const other of includeRecovery ? alternatives : []) {
          const set = await readArchive(profile, other, "recovery");
          if (set) await writeRecovery(set);
        }
        if (writeSet) {
          client.releaseProfile(profile);
          onOverallProgress?.(++completed, total);
        }
      }
      readingProfile = undefined;
    }
    for (const message of pendingIssues.values()) issues.add(message);
    if (account && !localOnly) for (const { key, destination, profile } of await knownCloudOnlySaves(account, destinations)) {
      if (selectedProfile && profile !== selectedProfile) continue;
      if (profile && (writtenCurrent.has(profile) || active.get(profile)?.files.length || client?.head(profile).fileCount)
        || writtenDestinations.has(key)
        || [...active.values()].some(set => set.destination.key === key && set.files.length)) continue;
      issues.add(`No current save was found for ${destination?.title ?? "a previously evicted game"}.`);
    }
    if (writeSet) {
      for (const [profile, set] of active) {
        await writeCurrent(profile, set);
        onOverallProgress?.(++completed, total);
      }
      for (const set of recovery.values()) await writeRecovery(set);
    }
    return { sets: [...active.values(), ...(!writeSet ? recovery.values() : [])], issues: [...issues] };
  }
  if (!localOnly && (requireDropbox || hasDropboxSaveConnection())) {
    onStage?.("check-dropbox");
    return withBackupCollection(collect, { signal, timeout: writeSet ? null : 900_000,
      profile: selectedProfile || undefined, deferArchives: true, onProgress: onProgress || onOverallProgress ? reportActivity : undefined });
  }
  return collect();
}
async function pendingSave(account, destinationKey) {
  if (!account || !destinationKey) return;
  if (destinationKey.startsWith("catalog:")) {
    const profile = await saveProfileId({ destination: { key: destinationKey } });
    return syncStore.get(recordKey(account, "pending", profile));
  }
  return (await syncStore.all(recordKey(account, "pending", ""))).find(item => item.set.destination.key === destinationKey);
}

export async function restorePendingForLaunch(destinationKey, { signal, check = () => {} } = {}) {
  const auth = connection();
  const account = auth?.accountId;
  const pending = await pendingSave(account, destinationKey);
  if (!Array.isArray(pending?.set.files) || pending.set.destination.key !== destinationKey
    || await identifySet(pending.set) !== pending.set.hash) return false;
  const { destination } = pending.set;
  const destinations = [destination];
  const guard = () => {
    signal?.throwIfAborted();
    check();
    const current = connection();
    if (current?.accountId !== account || current?.connectionId !== auth.connectionId) {
      throw new DropboxError("Dropbox disconnected.", "cancelled");
    }
  };
  return await lockedSaves(async (storage, scoped) => {
    guard();
    const active = await getActiveSaveSets(storage, destinations, { includeDeleted: true });
    if (readIncompleteSaveWrites(storage, destinations, active.sets)
      .some(entry => entry.destinationKey === destinationKey)) return false;
    const local = active.sets.filter(set => matchDestination(set, destinations));
    if (local[0]?.hash === pending.set.hash) return true;
    const imported = readSaveImportStamp(storage, destinationKey);
    if (imported && pending.importGeneration !== imported.generation && local.length) return false;
    const baseline = await syncStore.get(recordKey(account, "base", pending.profile));
    if (local.some(set => set.hash !== baseline?.hash)) return false;
    let initialConfig;
    if (!active.hasRoot) {
      const response = await fetch("/scummvm.ini", { signal: AbortSignal.timeout(15000) });
      if (!response.ok) return false;
      initialConfig = await response.text();
    }
    const latest = await syncStore.get(pending.id);
    if (!latest || !sameQueuedSave(latest, pending)) return false;
    await applyImport({ storage, destinations, revision: active.revision, initialConfig, scoped: scoped ? destinationKey : undefined,
      rows: [{ set: pending.set, destinationKey, choice: "imported" }], preserve: () => {}, check: guard });
    window.dispatchEvent(new Event("scummweb:saves-changed"));
    return true;
  }, { destination }) === true;
}
function update(next) {
  if (next.phase && next.phase !== "syncing") next = { transferProgress: null, overallProgress: null, ...next };
  state = { ...state, ...next }; for (const listener of listeners) listener();
}
export function markWaiting(message = "Your latest saves are on this device and waiting to sync.") {
  update({ phase: "waiting", message, verified: false });
}
function connection() {
  try { return JSON.parse(localStorage.getItem(connectionKey)); } catch { return null; }
}
function session() {
  const current = connection();
  return current?.enabled === true ? current : null;
}
function failure(error) {
  if (error.kind === "cancelled" || error.kind === "priority") return;
  const connected = Boolean(session());
  update({ phase: !connected ? "disconnected" : error.kind === "auth" ? "reconnect" : "waiting",
    dropboxFull: connected && (state.dropboxFull || error.kind === "dropbox-full"),
    message: error instanceof DropboxError ? error.message : isQuotaError(error) ? "Browser storage is full. Free space to sync new saves."
      : "Could not sync saves. Your local copies are retained.", verified: false });
}
async function context() {
  if (!contextPromise) {
    const loading = (async () => {
      const response = await fetch("/games.json", { cache: "no-cache", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new DropboxError("Could not identify the saved games. Try again shortly.");
      const { games } = await response.json();
      if (!Array.isArray(games)) throw new DropboxError("Could not read game information.");
      return games.map((game) => ({ ...game, displayTitle: game.displayTitle || game.title || game.target }));
    })().catch((error) => { if (contextPromise === loading) contextPromise = null; throw error; });
    contextPromise = loading;
  }
  const catalog = await contextPromise;
  const sources = await readGameSources(catalog);
  return { destinations: await getSaveDestinations(catalog, sources), sources };
}

function syncAccountActivity(client, auth, sources) {
  if (!client || activityController) return;
  const controller = new AbortController();
  activityController = controller;
  const check = () => {
    controller.signal.throwIfAborted();
    const current = session();
    if (!current || current.accountId !== auth.accountId || current.connectionId !== auth.connectionId) {
      throw new DropboxError("Dropbox disconnected.", "cancelled");
    }
  };
  // The separate lock and lifecycle keep activity out of save and launch gates.
  void navigator.locks.request("scummweb-dropbox-activity", { ifAvailable: true, signal: controller.signal }, async (lock) => {
    if (!lock) return;
    try {
      await syncPlayActivity({ client, scope: window, account: auth.accountId, sources, check, signal: controller.signal });
      check();
      if (state.activityWaiting) update({ activityWaiting: false });
    } catch {
      try { check(); } catch { return; }
      if (!state.activityWaiting) update({ activityWaiting: true });
    }
  }).catch(() => {}).finally(() => {
    if (activityController === controller) activityController = null;
  });
}

function stopAccountActivity() {
  activityController?.abort();
  activityController = null;
  if (state.activityWaiting) update({ activityWaiting: false });
}
async function lockedSaves(action, { readOnly = false, destination } = {}) {
  if (!navigator.locks) throw new DropboxError("This browser cannot safely coordinate cloud saves.");
  const db = await ensureSaveStorage().catch(error => {
    if (error.name !== "SaveSessionBusyError") throw error;
    return null;
  });
  const busy = { busy: true };
  if (!db) return busy;
  const locks = navigator.locks;
  // IndexedDB returns a committed snapshot even while an isolated player is
  // running. Reading it must not take the exclusive lock used to restore saves.
  if (readOnly) return locks.request(saveLockName, { mode: "shared", ifAvailable: true },
    async lock => lock ? action(await openSaveStorage(db)) : busy);
  const edition = destination?.key !== "shared" && editionKey(destination?.namespace, destination?.family);
  if (!edition) return locks.request(saveLockName, { mode: "exclusive", ifAvailable: true },
    async lock => lock ? action(await openSaveStorage(db), false) : busy);
  // An edition restore or eviction must leave other games' launch actions and
  // save indexes alone, even when there are no running players.
  return locks.request(saveLockName, { mode: "shared", ifAvailable: true }, async root => {
    if (!root) return busy;
    return locks.request(editionLockName(edition), { mode: "exclusive", ifAvailable: true }, editionLock => {
      if (!editionLock) return { busy: true, playing: true };
      // Taking the same setup lock as the native player serializes changes to
      // the shared root. Running players write only beneath their own roots.
      return locks.request(saveLockName + ":setup", { mode: "exclusive", ifAvailable: true },
        async setup => setup ? action(await openSaveStorage(db), true) : busy);
    });
  });
}

async function evictVerifiedSave({ account, client, profile, set, head, destinations, isProtected, check }) {
  const destination = set.destination;
  const { key: destinationKey, namespace, family, isolated } = destination;
  if (!set.files.length || destinationKey === "shared" || head?.active !== set.hash
    || isProtected(profile) || matchDestination(set, destinations) !== destinationKey) return;
  check();
  const remote = await client.verifySnapshot(profile, head.active);
  if (remote.hash !== head.active || await identifySaveTimes(remote) !== head.times
    || !matchDestination(remote, [destination])) return;

  await withSaveAccess(destinationKey, () => lockedSaves(async storage => {
    check();
    if (await syncStore.get(recordKey(account, "pending", profile))) return;
    const current = await getActiveSaveSets(storage, destinations);
    if (readIncompleteSaveWrites(storage, destinations, current.sets).length) return;
    const copies = current.sets.filter(item => matchDestination(item, [destination]));
    if (copies.length !== 1 || copies[0].destination.key !== destinationKey || copies[0].hash !== remote.hash
      || await identifySaveTimes(copies[0]) !== head.times || isProtected(profile)) return;

    // Write the account-bound receipt first. If the browser stops before the
    // filesystem commits, the local copy still exists and can be reopened.
    const id = recordKey(account, "evicted", destinationKey);
    const previous = await syncStore.get(id);
    const previousStatus = cloudSaveStatus(destinationKey);
    await syncStore.put({ id, hash: head.active, revision: head.tips[0] });
    const checkpoint = storage.checkpoint();
    try {
      rememberCloudSave(destinationKey, { hash: head.active, needsRestore: true });
      check();
      const edition = editionKey(namespace, family);
      restoreSaveGroups(storage, [{
        edition: isolated || current.editionKeys.has(edition) ? edition : "",
        namespace, matches: name => destinationMatches(destination, name), files: [],
      }], current.revision);
      // Unlike a deletion in the game, removing the local cache must never
      // leave an empty-save index that would be uploaded as a cloud deletion.
      storage.removeItem(saveIndexPrefix + destinationKey);
      storage.removeItem(saveImportKey(destinationKey));
      await storage.commit(check);
    } catch (error) {
      storage.rollback(checkpoint);
      if (previous) await syncStore.put(previous).catch(() => {});
      else await syncStore.remove(id).catch(() => {});
      try { rememberCloudSave(destinationKey, previousStatus); } catch { /* Local saves still exist. */ }
      throw error;
    }
    window.dispatchEvent(new Event("scummweb:saves-changed"));
  }), { ifAvailable: true });
}

async function restoreVerifiedFallback(client, profile, destination, destinations, check) {
  for await (const candidate of client.verifiedFallbacks(profile)) {
    if (matchDestination(candidate, destinations) !== destination.key) continue;
    const installed = await lockedSaves(async (storage, scoped) => {
      check();
      const active = await getActiveSaveSets(storage, destinations, { includeDeleted: true });
      if (active.sets.some(set => set.destination.key === destination.key)) return true;
      if (readIncompleteSaveWrites(storage, destinations).some(entry => entry.destinationKey === destination.key)) return false;
      let initialConfig;
      if (!active.hasRoot) {
        const response = await fetch("/scummvm.ini", { signal: AbortSignal.timeout(15000) });
        if (!response.ok) return false;
        initialConfig = await response.text();
      }
      await applyImport({ storage, destinations, revision: active.revision, initialConfig, check,
        scoped: scoped ? destination.key : undefined, rows: [{ set: candidate, destinationKey: destination.key, choice: "imported" }] });
      window.dispatchEvent(new Event("scummweb:saves-changed"));
      return true;
    }, { destination });
    if (installed === true) return true;
  }
  return false;
}
function baseballRepairs(storage, destinations, active, incomplete) {
  const repairs = [];
  for (const entry of incomplete) {
    if (entry.engineId !== "scumm" || entry.gameId !== "baseball" || entry.files.length !== 1
      || entry.files[0].name !== baseballRecordsPath || entry.files[0].size !== 0) continue;
    const destination = destinations.find(({ key }) => key !== "shared" && key === entry.destinationKey);
    if (!destination) continue;
    const index = JSON.parse(storage.getItem(entry.key));
    if (index.pending.length !== 1 || index.pending[0] !== baseballRecordsPath) continue;
    const editionSets = active.sets.filter(set => set.destination.key === destination.key);
    const damaged = editionSets.filter(hasEmptyBaseballRecords);
    if (damaged.length !== 1) continue;
    repairs.push({ entry, destination, index, editionSets, damaged: damaged[0] });
  }
  return repairs;
}

async function recoverInterruptedBaseballRecords(storage, destination, client, check) {
  const destinations = [destination];
  let active = await getActiveSaveSets(storage, destinations, { includeDeleted: true });
  const incomplete = readIncompleteSaveWrites(storage, destinations, active.sets);
  let repaired = false;
  for (const { entry, index, editionSets, damaged } of baseballRepairs(storage, destinations, active, incomplete)) {
    const copy = { destination: damaged.destination, files: damaged.files.filter(file => file.path === baseballRecordsPath && !file.data.length) };
    copy.hash = await identifySet(copy);
    // Strictly commit the recovery copy before touching the working file.
    await preserveSets([copy]);
    check();
    const stored = await readStoredSets();
    const local = newestBaseballRecords([...editionSets, ...stored.filter(set => matchDestination(set, [destination]))]);
    const replacement = await client.recoverBaseballRecords(await saveProfileId({ destination }), local, check);
    check();
    if (!replaceEmptySaveFile(storage, { edition: editionKey(destination.namespace, destination.family),
      namespace: destination.namespace, path: baseballRecordsPath, replacement, revision: active.revision })) continue;
    storage.setItem(entry.key, JSON.stringify({ ...index, pending: [], revision: null,
      saves: Array.isArray(index.saves) ? index.saves.filter(save => save?.name !== baseballRecordsPath) : [] }));
    await storage.commit(check);
    repaired = true;
    // The updated tree and cleared marker are one IndexedDB transaction.
    window.dispatchEvent(new Event("scummweb:saves-changed"));
    active = await getActiveSaveSets(storage, destinations, { includeDeleted: true });
  }
  return repaired;
}

async function scanLocalSaves(destinations, client, check) {
  // Release the shared lock after the snapshot, before hashing saves or
  // touching the separate Dropbox outbox and recovery databases.
  let snapshot = await lockedSaves(storage => storage, { readOnly: true });
  if (snapshot.busy) return snapshot;
  check();
  let active = await getActiveSaveSets(snapshot, destinations, { includeDeleted: true });
  let incomplete = readIncompleteSaveWrites(snapshot, destinations, active.sets);
  let repaired = false;
  const repairs = new Set(baseballRepairs(snapshot, destinations, active, incomplete).map(({ destination }) => destination));
  for (const destination of repairs) {
    const changed = await lockedSaves(storage => recoverInterruptedBaseballRecords(storage, destination, client, check), { destination });
    if (changed === true) repaired = true;
  }
  if (repaired) {
    snapshot = await lockedSaves(storage => storage, { readOnly: true });
    if (snapshot.busy) return snapshot;
    check();
    active = await getActiveSaveSets(snapshot, destinations, { includeDeleted: true });
    incomplete = readIncompleteSaveWrites(snapshot, destinations, active.sets);
  }
  const imports = new Map(active.sets.map(({ destination }) => [destination.key, readSaveImportStamp(snapshot, destination.key)]));
  return { active, incomplete, imports };
}

async function withoutEmptyRecords(set) {
  if (!hasEmptyBaseballRecords(set)) return set;
  const files = set.files.filter(file => file.path !== baseballRecordsPath || file.data.length);
  if (!files.length) return null;
  const clean = { ...set, files };
  return { ...clean, hash: await identifySet(clean) };
}

async function enqueue(account, set, passive) {
  const original = { ...set, hash: await identifySet(set) };
  const usable = await withoutEmptyRecords(original);
  if (usable !== original) await preserveSets([original]);
  if (!usable) return;
  const profile = await saveProfileId(usable);
  const record = { id: recordKey(account, "pending", profile), set: usable, profile, importGeneration: set.importGeneration };
  if (!passive) await syncStore.put(record);
  else if (usable.hash !== (await syncStore.get(recordKey(account, "base", profile)))?.hash) {
    await syncStore.putIfAbsent(record);
  }
}
export function queuePlayerSave(set, { passive = false } = {}) {
  const account = session()?.accountId;
  if (!account) return Promise.resolve();
  editionGenerations.set(set.destination.key, ++localGeneration);
  update({ phase: "preparing", message: "", verified: false });
  queue = queue.catch(() => {}).then(async () => {
    const { destinations } = await context();
    const destination = destinations.find(({ key }) => key === set.destination.key);
    if (destination) set.destination = { ...destination, ...(set.destination.isolated && { isolated: true }) };
    // Preserve the last complete bytes in IndexedDB before attempting network IO.
    await enqueue(account, set, passive);
  }).catch((error) => { failure(error); throw error; });
  void queue.then(async () => {
    if (playing?.destination === set.destination.key && flight && !flightPriority?.waiting
      && (flightPlayback?.destination !== playing.destination || flightPlayback.background)) {
      flightController?.abort(new DropboxError("Prioritizing the latest save from the running game.", "priority"));
      await flight.catch(() => {});
    }
    await syncDropbox();
  }).catch(() => {});
  return queue;
}

export function prioritizeDropboxGameplay(destination) {
  if (!session()) return () => {};
  const active = { destination };
  playing = active;
  void syncDropbox();
  return () => {
    if (playing !== active) return;
    playing = null;
    void (async () => {
      if (flight) await flight.catch(() => {});
      if (!playing) await syncDropbox();
    })();
  };
}

function* trackEditions(editions, completeEdition) {
  for (const edition of editions) {
    yield edition;
    completeEdition();
  }
}

async function syncAccount(auth, epoch, signal, progress, priority, playback) {
  if (playback) playback.background = false;
  const account = auth.accountId;
  const check = () => {
    signal.throwIfAborted();
    if (epoch !== generation || session()?.accountId !== account || session()?.connectionId !== auth.connectionId) {
      throw new DropboxError("Dropbox disconnected.", "cancelled");
    }
  };
  check();
  await queue.catch(() => {});
  const overall = trackSaveOperation(overallProgress => {
    if (state.phase === "syncing") update({ overallProgress });
  });
  let workDone = 0, workTotal = 0;
  const activity = (transferProgress) => {
    check();
    if (Number.isInteger(transferProgress?.percentage)) {
      overall.update(workDone + Math.min(transferProgress.percentage, 99) / 100, workTotal);
    }
    update({ phase: "syncing", message: "", verified: false,
      transferProgress: transferProgress ?? state.transferProgress, overallProgress: overall.current });
  };
  const transport = await createNativeCloudClient(auth, { signal, progress });
  try {
    const { destinations, sources } = await context();
    const profiles = await Promise.all(destinations.map(async destination => [await saveProfileId({ destination }), destination]));
    const destinationsByProfile = new Map(profiles);
    const profilesByDestination = new Map(profiles.map(([profile, { key }]) => [key, profile]));
    const launchDestination = destinations.find(({ key }) => key === priority?.destination);
    const launchProfile = profilesByDestination.get(priority?.destination);
    const playingProfile = profilesByDestination.get(playback?.destination);
    const focusProfile = launchProfile ?? playingProfile;
    check();
    syncAccountActivity(transport.activityClient(), auth, sources);
    const launchOnly = Boolean(priority?.waiting && launchProfile);
    const heroProfiles = new Set();
    if (!launchOnly) for (const version of readHeroSaveOrder()) {
      const key = version.startsWith("source:") ? readVersionSaveNamespace(version.slice("source:".length))
        : version === "catalog:dreamweb" ? "catalog:dreamweb-cd" : version;
      const profile = profilesByDestination.get(key);
      if (profile) heroProfiles.add(profile);
    }
    const orderedByHero = heroProfiles.size > 0;
    const client = await createEditionCollection(trackCloudTransfers(transport.editionTransport(), activity),
      await openHistoryCache(account), { profile: launchOnly ? launchProfile : undefined, deferArchives: orderedByHero });
    check();
    const sameHead = (profile, head) => {
      const current = client.head(profile);
      return current.active === head.active && current.times === head.times && current.tips.join() === head.tips.join();
    };
    function checkPrepared(profile) {
      const prepared = preparedFeaturedLaunch;
      if (prepared && (!profile || prepared.profile === profile)
        && (client.currentDamaged(prepared.profile) || !sameHead(prepared.profile, prepared.head))) {
        preparedFeaturedLaunch = undefined;
      }
    }
    if (!orderedByHero) checkPrepared(launchOnly ? launchProfile : undefined);
    const launchKeys = launchOnly ? destinations.filter(({ key, fingerprint }) => key === launchDestination.key
      || fingerprint && fingerprint === launchDestination.fingerprint).map(({ key }) => key) : [];
    const scanGeneration = editionGeneration(launchKeys);
    const scanned = await scanLocalSaves(destinations, client, check);
    check();
    const blockedProfiles = new Set();
    const deferredIssues = new Set();
    let dropboxFull = false;
    function noteDamagedArchives(edition) {
      for (const { profile, current } of client.damagedArchives(edition)) {
        if (current) blockedProfiles.add(profile);
        const title = destinationsByProfile.get(profile)?.title ?? "an unrecognized game";
        deferredIssues.add(`A Dropbox ${current ? "current" : "recovery"} ZIP for ${title} could not be verified.`);
      }
    }
    if (!orderedByHero) noteDamagedArchives();
    if (launchOnly && !priority?.featured && client.currentDamaged(launchProfile)) {
      const available = !scanned.busy && scanned.active.sets.some(set => set.destination.key === launchDestination.key && set.files.length)
        || await restorePendingForLaunch(launchDestination.key, { check });
      if (!available && !await restoreVerifiedFallback(client, launchProfile, launchDestination, destinations, check)) {
        throw new DropboxError(`Dropbox could not verify the current saves for ${launchDestination.title}. Restore a known backup before playing.`, "unavailable");
      }
      update({ phase: "waiting", verified: false, message: [...deferredIssues][0] });
      priority.ready(available ? "Using saves on this device. The current Dropbox copy could not be verified."
        : "The current Dropbox save could not be verified. This game opened with a verified recovery copy.");
      return { retry: true };
    }
    const cloudOnly = await knownCloudOnlySaves(account, destinations);
    const baselinePrefix = recordKey(account, "base", "");
    const baselines = new Map((await syncStore.all(baselinePrefix)).map(record => [record.id.slice(baselinePrefix.length), record]));
    const recoveries = new Map();
    const keepRecovery = (profile, set, remove) => {
      if (!recoveries.has(profile)) recoveries.set(profile, []);
      recoveries.get(profile).push({ set, remove });
    };
    const groups = new Map();
    let otherLocalProfiles = false;
    const inScope = (profile) => {
      if (!launchOnly || profile === launchProfile) return true;
      otherLocalProfiles = true;
      return false;
    };
    const collected = scanned.busy ? scanned : await (async () => {
      const { active, incomplete } = scanned;
      const blocked = new Set();
      for (const entry of incomplete) {
        const destination = destinations.find(({ key }) => key === entry.destinationKey && key !== "shared");
        if (!destination) return { busy: true, incomplete: true };
        const profile = await saveProfileId({ destination });
        blocked.add(profile);
      }
      const stored = await readStoredSets();
      check();
      for (const set of active.sets) {
        const profile = await saveProfileId(set);
        if (!inScope(profile) || blocked.has(profile)) continue;
        const usable = await withoutEmptyRecords(set);
        if (!usable) continue;
        let group = groups.get(profile);
        if (!group) groups.set(profile, group = { local: null, alternatives: [] });
        // An isolated edition is authoritative over a leftover legacy root copy.
        if (group.local && !set.destination.isolated) group.alternatives.push(usable);
        else { if (group.local) group.alternatives.push(group.local); group.local = usable; }
      }
      for (const set of stored) {
        const profile = await saveProfileId(set);
        if (!inScope(profile) || blocked.has(profile)) continue;
        const usable = await withoutEmptyRecords(set);
        if (!usable) continue;
        if (!groups.has(profile)) groups.set(profile, { local: null, alternatives: [] });
        groups.get(profile).alternatives.push(usable);
      }
      for (const [profile, group] of groups) {
        check();
        group.browserSet = group.local;
        if (!group.local) continue;
        group.browserTimes = await identifySaveTimes(group.local);
        group.importStamp = scanned.imports?.get(group.local.destination.key);
        // A killed browser can flush IndexedDB and BrowserFS at different times.
        // Never replace a durable outbox with an older browser working copy.
        const baseline = baselines.get(profile);
        if (group.local.hash !== baseline?.hash || baseline?.times && group.browserTimes !== baseline.times) {
          await syncStore.putIfAbsent({ id: recordKey(account, "pending", profile), profile, set: group.local,
            importGeneration: group.importStamp?.generation });
        }
      }
      return { busy: false, blocked, revision: active.revision };
    })();
    check();
    for (const item of await syncStore.all(recordKey(account, "pending", ""))) {
      if (!inScope(item.profile) || collected.blocked?.has(item.profile) || collected.incomplete) continue;
      const set = await withoutEmptyRecords(item.set);
      if (set !== item.set) {
        await preserveSets([item.set]);
        check();
        const stillPending = pending => pending.set.hash === item.set.hash;
        if (set) await syncStore.putIf({ ...item, set }, stillPending);
        else await syncStore.removeIf(item.id, stillPending);
      }
      if (!set) continue;
      if (!groups.has(item.profile)) groups.set(item.profile, { local: null, alternatives: [] });
      const group = groups.get(item.profile);
      const { importStamp, browserSet } = group;
      group.pending = item;
      if (browserSet && importStamp && item.importGeneration !== importStamp.generation && set.hash !== browserSet.hash) {
        // A confirmed import is committed with its own generation beside the active tree.
        // An older queued copy remains recoverable until Dropbox acknowledges the new copy.
        group.alternatives.push(set);
        group.superseded = true;
      } else group.local = set;
    }
    for (const item of await syncStore.all(recordKey(account, "preserved", ""))) {
      if (!inScope(item.profile)) continue;
      const set = await withoutEmptyRecords(item.set);
      if (!set) continue;
      if (!groups.has(item.profile)) groups.set(item.profile, { local: null, alternatives: [] });
      groups.get(item.profile).alternatives.push(set);
      if (set === item.set) keepRecovery(item.profile, set, () => syncStore.remove(item.id));
    }
    for (const profile of client.profiles()) {
      if (!groups.has(profile)) groups.set(profile, { local: null, alternatives: [] });
    }
    const ordered = new Map();
    if (focusProfile) ordered.set(focusProfile, groups.get(focusProfile) ?? { local: null, alternatives: [] });
    for (const profile of heroProfiles) if (groups.has(profile)) ordered.set(profile, groups.get(profile));
    if (!launchOnly) for (const [profile, group] of groups) ordered.set(profile, group);
    const hasIncomplete = Boolean(collected.incomplete || collected.blocked?.size);
    const background = orderedByHero ? [] : [...ordered].filter(([profile]) => profile !== focusProfile);
    const evictionCandidates = !launchOnly && !collected.busy && !hasIncomplete
      ? [...groups].filter(([, { browserSet }]) => browserSet) : [];
    workTotal = ordered.size + background.length + evictionCandidates.length + 1;
    const completeWork = () => { check(); overall.update(++workDone, workTotal); };
    overall.update(0, workTotal);
    const inputFor = (profile, group) => {
      const baseline = baselines.get(profile);
      const explicitImport = group.local?.hash === group.importStamp?.hash && group.importStamp?.account === account
        && (group.superseded || group.local.hash !== baseline?.hash);
      return { profile, ...group, base: baseline?.hash ?? null, baseTimes: baseline?.times,
        baseTips: baseline?.tips ?? [], explicitImport, check };
    };
    async function rememberBaseline(profile, head) {
      const current = baselines.get(profile);
      if (current?.hash === head.active && current.times === head.times && current.tips?.join() === head.tips.join()) return;
      await syncStore.put({ id: recordKey(account, "base", profile), hash: head.active, times: head.times, tips: head.tips });
    }
    const hasIndependentWorkingCopy = (input) => input.browserSet && input.browserSet.hash !== input.local?.hash
      && input.browserSet.hash !== input.base;
    function editionFailure(profile, error) {
      if (error.kind !== "edition" && error.kind !== "integrity" && error.kind !== "dropbox-full") throw error;
      blockedProfiles.add(profile);
      if (error.kind === "dropbox-full") {
        dropboxFull = true;
        deferredIssues.add(error.message);
        return;
      }
      const title = destinationsByProfile.get(profile)?.title ?? "Unrecognized game";
      deferredIssues.add(`${title}: ${error.message}`);
    }
    async function stageBackground() {
      let wrote = false;
      for (const [profile, group] of trackEditions(background, completeWork)) {
        check();
        if (collected.blocked?.has(profile) || blockedProfiles.has(profile)) continue;
        const input = inputFor(profile, group);
        try { if (!hasIndependentWorkingCopy(input)) wrote = await client.stage(input) || wrote; }
        catch (error) { editionFailure(profile, error); }
      }
      if (wrote) await client.refresh();
    }
    const readyProfiles = new Set();
    const committedHeads = new Map();
    const spaceBlocked = new Set();
    let deferred = false, changedDuringRestore = false;
    let deferredMessage = "";
    let stagedBackground = false;
    for (const [profile, group] of trackEditions(ordered, completeWork)) {
      check();
      // Load and publish this edition before reading the next one's archives.
      if (orderedByHero) {
        await client.loadProfile(profile);
        check();
        checkPrepared(profile);
        noteDamagedArchives(profile);
      }
      if (collected.blocked?.has(profile) || blockedProfiles.has(profile)) continue;
      const focused = profile === focusProfile;
      const restoreOnLaunch = profile === launchProfile && !priority?.featured;
      if (!focused && !stagedBackground) {
        if (playback) playback.background = true;
        if (!orderedByHero) await stageBackground();
        stagedBackground = true;
      }
      const input = inputFor(profile, group);
      const baseline = baselines.get(profile);
      const independent = hasIndependentWorkingCopy(input);
      if (blockedProfiles.has(profile)) continue;
      let result;
      try {
        result = focused || orderedByHero || independent
          ? await client.publish({ ...input, refreshUnchanged: false }) : await client.reconcile(input);
        if (independent) {
          // Keep the separately committed browser copy recoverable alongside the outbox.
          result = await publishProfile({ client, profile, local: group.browserSet, base: baseline?.hash ?? null,
            baseTimes: baseline?.times, baseTips: baseline?.tips ?? [], refreshUnchanged: false, check });
        }
      } catch (error) { editionFailure(profile, error); continue; }
      check();
      const verifiedRecoveries = new Set();
      for (const { set, remove } of recoveries.get(profile) ?? []) {
        if (!result.head.snapshots.includes(set.hash)) continue;
        if (!verifiedRecoveries.has(set.hash)) {
          try { await client.verifySnapshot(profile, set.hash); }
          catch (error) { editionFailure(profile, error); break; }
          verifiedRecoveries.add(set.hash);
        }
        check();
        await remove();
      }
      if (blockedProfiles.has(profile)) continue;
      const remoteHash = result.head.active;
      const destination = destinationsByProfile.get(profile);
      const destinationKey = destination?.key;
      const hasLocal = Boolean(group.browserSet?.files.length);
      const needsRestore = Boolean(remoteHash && (remoteHash !== group.browserSet?.hash
        || result.head.times !== group.browserTimes));
      if (destinationKey && destinationKey !== "shared") {
        if (result.head.fileCount) {
          try { rememberCloudSave(destinationKey, { hash: remoteHash, needsRestore }); } catch { /* Discovery is optional. */ }
        } else if (!collected.busy && !await syncStore.get(recordKey(account, "evicted", destinationKey))) {
          try { rememberCloudSave(destinationKey, null); } catch { /* An earlier receipt still prevents a blank launch. */ }
        }
      }
      if (!remoteHash && restoreOnLaunch && !hasLocal && await requiresDropboxRestore(destinationKey)) {
        throw new DropboxError("This game’s Dropbox saves could not be verified. Reconnect Dropbox or try again.");
      }
      if (needsRestore && !restoreOnLaunch) {
        if (group.local && result.head.snapshots.includes(group.local.hash)) {
          await acknowledgePending(group);
        }
        // Keep the baseline of the existing working copy until launch actually
        // restores the reconciled set. A stale copy must not look like a new edit.
        if (!hasLocal && !collected.busy && !group.local) {
          await rememberBaseline(profile, result.head);
        }
        if (profile === launchProfile && priority?.featured) readyProfiles.add(profile);
        committedHeads.set(profile, result.head);
        continue;
      }
      if (needsRestore) {
        if (collected.busy) {
          deferred = true;
          deferredMessage ||= "Close games in other ScummWEB tabs before restoring cloud saves.";
          continue; // Never replace a running game's files.
        }
        const restoreKey = recordKey(account, "restore-space", profile);
        const previous = restoreSpaceWait.get(restoreKey);
        if (previous?.hash === remoteHash && previous.revision === collected.revision && Date.now() < previous.retryAt) {
          spaceBlocked.add(profile);
          continue;
        }
        let remote;
        try { remote = await readSnapshot(client, profile, remoteHash); }
        catch (error) { editionFailure(profile, error); continue; }
        check();
        if (matchDestination(remote, destinations) !== destinationKey) continue;
        if (hasEmptyBaseballRecords(remote)) {
          await client.recoverBaseballRecords(profile, newestBaseballRecords([group.browserSet, group.local].filter(Boolean)), check);
          return { retry: true };
        }
        const verified = new Set([remoteHash, ...verifiedRecoveries]);
        // Dropbox version history already holds the last synced working copy.
        // Only keep another ZIP when the displaced bytes were local changes.
        if (baseline?.tips.length && group.browserSet?.hash === baseline.hash) verified.add(baseline.hash);
        for (const set of [group.browserSet, ...group.alternatives].filter(Boolean)) {
          if (verified.has(set.hash) || !result.head.snapshots.includes(set.hash)) continue;
          try { await readSnapshot(client, profile, set.hash); }
          catch (error) { editionFailure(profile, error); break; }
          verified.add(set.hash);
        }
        if (blockedProfiles.has(profile)) continue;
        check();
        let restoreRevision;
        const restoration = lockedSaves(async (storage, scoped) => {
          check();
          for (const entry of readIncompleteSaveWrites(storage, destinations)) {
            const destination = destinations.find(({ key }) => key === entry.destinationKey && key !== "shared");
            if (!destination || await saveProfileId({ destination }) === profile) return { changed: true };
          }
          const current = await getActiveSaveSets(storage, destinations, { includeDeleted: true });
          restoreRevision = current.revision;
          const local = current.sets.find((set) => matchDestination(remote, [set.destination]));
          const usable = local && await withoutEmptyRecords(local);
          if (usable?.hash !== group.browserSet?.hash || usable && await identifySaveTimes(usable) !== group.browserTimes
            || readSaveImportStamp(storage, destinationKey)?.generation !== group.importStamp?.generation) return { changed: true };
          let initialConfig;
          if (destinationKey && !current.hasRoot) {
            const response = await fetch("/scummvm.ini", { signal: AbortSignal.timeout(15000) });
            if (!response.ok) throw new DropboxError("Could not initialize restored saves.");
            initialConfig = await response.text();
          }
          check();
          activity({ stage: "restore", title: remote.destination.title, percentage: 100 });
          await applyImport({ storage, destinations, revision: current.revision, initialConfig, check, restoreTimes: true, scoped: scoped ? destinationKey : undefined,
            rows: [{ set: remote, destinationKey, choice: "imported" }],
            preserve: async (sets) => {
              const unverified = sets.filter(set => !verified.has(set.hash));
              if (unverified.length) await preserveSets(unverified);
            } });
          activity({ stage: "verify", title: remote.destination.title, percentage: 100 });
          return { changed: false, restored: Boolean(destinationKey) && local?.hash !== remote.hash };
        }, { destination }).catch((error) => {
          if (!isQuotaError(error)) throw error;
          restoreSpaceWait.set(restoreKey, { hash: remoteHash, revision: restoreRevision, retryAt: Date.now() + 120000 });
          return { quota: true };
        });
        // Continue can wait for a downloaded save of its own edition to
        // commit before the player takes that edition's lock.
        if (destination) downloadedRestores.set(destination.key, restoration);
        let restored;
        try { restored = await restoration; }
        finally {
          if (destination && downloadedRestores.get(destination.key) === restoration) downloadedRestores.delete(destination.key);
        }
        if (restored.quota) {
          spaceBlocked.add(profile);
          continue;
        }
        if (restored.busy || restored.changed) {
          deferred = true;
          changedDuringRestore ||= Boolean(restored.changed);
          deferredMessage ||= restored.busy ? "Close games in other ScummWEB tabs before restoring cloud saves."
            : "Saves changed on this device during sync. They will be checked again shortly.";
          continue;
        }
        restoreSpaceWait.delete(restoreKey);
        if (destinationKey) await syncStore.remove(recordKey(account, "evicted", destinationKey));
        if (restored.restored) window.dispatchEvent(new Event("scummweb:saves-changed"));
        try { rememberCloudSave(destinationKey, result.head.fileCount ? { hash: remoteHash, needsRestore: false } : null); }
        catch { /* Files are committed. */ }
      }
      if (hasLocal && !needsRestore && cloudOnly.some(({ key }) => key === destinationKey)) {
        await syncStore.remove(recordKey(account, "evicted", destinationKey));
      }
      await rememberBaseline(profile, result.head);
      await acknowledgePending(group);
      readyProfiles.add(profile);
      committedHeads.set(profile, result.head);
    }
    for (const { destination, profile } of cloudOnly) {
      if (launchOnly && profile !== launchProfile) continue;
      if (profile && client.head(profile).active || !scanned.busy && destination && scanned.active.sets.some(set =>
        set.destination.key === destination.key && set.files.length)) continue;
      deferredIssues.add(`No current Dropbox saves were found for ${destination?.title ?? "a previously evicted game"}.`);
    }
    if (spaceBlocked.size) {
      deferred = true;
      deferredMessage ||= restoreSpaceMessage;
    }
    check();
    // Both scoped launches and account-wide sync use this final fresh listing
    // to fence remote arrivals and deletions.
    const cloudChanged = await client.refresh();
    check();
    const reconciliationChanged = client.profiles().some(profile => !ordered.has(profile))
      || [...committedHeads].some(([profile, head]) => !sameHead(profile, head));
    if (cloudChanged || reconciliationChanged) {
      launchSyncSnapshot = null;
      update({ phase: "waiting", conflicts: [], message: cloudChangedMessage });
      return { retry: true };
    }
    completeWork();
    const observedGeneration = localGeneration;
    await queue.catch(() => {});
    const pending = await syncStore.all(recordKey(account, "pending", ""));
    if (observedGeneration !== localGeneration) {
      deferred = true;
      deferredMessage ||= "New saves are waiting for the next sync.";
    }
    check();
    // Keep incomplete scans and every pending profile blocked.
    const pendingProfiles = new Set(pending.map((item) => item.profile));
    if (evictionCandidates.length && !dropboxFull && recentSaveProfiles(profilesByDestination).size) {
      const isProtected = profile => navigator.onLine === false || blockedProfiles.has(profile) || pendingProfiles.has(profile)
        || profile === playingProfile || profile === launchProfile && !priority?.featured
        || recentSaveProfiles(profilesByDestination).has(profile);
      for (const [profile, { browserSet }] of trackEditions(evictionCandidates, completeWork)) {
        try {
          await evictVerifiedSave({ account, client, profile, set: browserSet, head: committedHeads.get(profile),
            destinations, isProtected, check });
        } catch (error) {
          check();
          if (error.kind === "changed") {
            markWaiting(cloudChangedMessage);
            return { retry: true };
          }
          if (error.kind === "auth") throw error;
          if (error.kind === "integrity") editionFailure(profile, error);
          // A local eviction failure leaves the working copy eligible for a later pass.
        }
      }
    }
    if (launchOnly && !collected.busy && !collected.incomplete && readyProfiles.has(launchProfile)) {
      if (scanGeneration !== editionGeneration(launchKeys) || pendingProfiles.has(launchProfile)) return { retry: true };
      if (priority.featured && !priority.signal?.aborted) {
        preparedFeaturedLaunch = {
          destination: launchDestination.key, profile: launchProfile, head: committedHeads.get(launchProfile),
          account, connectionId: auth.connectionId, epoch, launchKeys, editionGeneration: scanGeneration, flight, checkedAt: Date.now(),
        };
      }
      if (client.hasOutsideScope() || otherLocalProfiles || pending.some(({ profile }) => profile !== launchProfile)) {
        priority.ready();
        return { retry: true };
      }
    }
    const scanComplete = !collected.incomplete && observedGeneration === localGeneration;
    launchSyncSnapshot = { epoch, account, localGeneration: observedGeneration,
      complete: !collected.busy && scanComplete, checkEmptyEdition: Boolean(collected.busy && scanComplete),
      incomplete: collected.incomplete, blocked: collected.blocked,
      blockedMessage: !collected.incomplete && collected.busy ? "Finish syncing saved progress and close other ScummWEB games before playing." : "",
      scanned: new Set(groups.keys()), ready: new Set([...readyProfiles].filter((profile) => !pendingProfiles.has(profile))) };
    const pendingOther = pending.some(item => !collected.incomplete && !collected.blocked?.has(item.profile));
    const verified = !pending.length && !deferred && !collected.busy && !hasIncomplete && !deferredIssues.size;
    const showCompletion = verified && state.phase === "syncing";
    if (showCompletion) overall.finish();
    update({ phase: pendingOther || deferred || deferredIssues.size ? "waiting" : "connected", conflicts: [],
      dropboxFull: dropboxFull || (launchOnly && state.dropboxFull),
      verified, overallProgress: showCompletion ? overall.current : null,
      message: deferredIssues.size ? [...deferredIssues].join(" ") : deferred ? deferredMessage || "Saved progress is waiting to be checked again."
        : pendingOther ? "Your latest saves are waiting to sync." : "" });
    return { retry: !collected.busy && !collected.incomplete
      && (changedDuringRestore || pending.some((item) => !collected.blocked?.has(item.profile) && !spaceBlocked.has(item.profile) && !blockedProfiles.has(item.profile))
        || observedGeneration !== localGeneration) };

  } finally { transport.close(); }
}

async function emptyCatalogEdition(destination) {
  if (destination.namespace || destination.key !== `catalog:${destination.family}` || !navigator.locks) return false;
  const edition = editionKey("", destination.family);
  if (!edition) return false;
  const db = await ensureSaveStorage().catch(() => null);
  if (!db) return false;
  // Other isolated players hold a shared root lock. Read only this edition,
  // excluding legacy-wide operations and a player using this same edition.
  return navigator.locks.request(saveLockName, { mode: "shared", ifAvailable: true }, async (rootLock) => {
    if (!rootLock) return false;
    return navigator.locks.request(editionLockName(edition), { mode: "exclusive", ifAvailable: true }, async (lock) => {
      if (!lock) return false;
      try {
        const storage = await openSaveStorage(db);
        if (readIncompleteSaveWrites(storage).length) return false;
        const { root } = captureFilesystem(storage, true);
        const editions = root.children.get(editionDirectory);
        if (editions && (!editions.children || editions.children.has(edition))) return false;
        let legacy = root;
        for (const part of saveDirectory) {
          if (!legacy) break;
          if (!legacy.children) return false;
          legacy = legacy.children.get(part);
        }
        return !legacy || Boolean(legacy.children)
          && ![...legacy.children.keys()].some((name) => matchesLegacySave(destination.family, name));
      } catch { return false; }
    });
  });
}

async function launchIsVerified(destinationKey) {
  const snapshot = launchSyncSnapshot;
  if (!destinationKey || state.phase !== "waiting" || !snapshot) return false;
  if (snapshot.incomplete) return true;
  const { destinations } = await context();
  const destination = destinations.find((item) => item.key === destinationKey);
  if (!destination) return false;
  const profile = await saveProfileId({ destination });
  const editionPaused = snapshot.blocked?.has(profile);
  // An interrupted write must not prevent loading an intact local checkpoint.
  // The affected edition remains fenced from cloud restore and publication.
  if (editionPaused) return true;
  if (!snapshot.complete && (!snapshot.checkEmptyEdition || snapshot.scanned.has(profile) || !await emptyCatalogEdition(destination))) return false;
  return snapshot === launchSyncSnapshot && snapshot.epoch === generation && snapshot.account === session()?.accountId
    && snapshot.localGeneration === localGeneration
    && (!snapshot.scanned.has(profile) || snapshot.ready.has(profile));
}

export async function syncDropbox({ beforeLaunch = false, launchDestinationKey = null, featured = false, signal } = {}) {
  signal?.throwIfAborted();
  const auth = session();
  if (!auth) { update({ phase: "disconnected", message: "", conflicts: [], dropboxFull: false }); return; }
  // Use the featured game's verified check while its sync pass finishes
  // other editions. On an idle connection it lasts one background interval.
  const prepared = preparedFeaturedLaunch;
  if (beforeLaunch && launchDestinationKey && prepared?.destination === launchDestinationKey
    && prepared.account === auth.accountId && prepared.connectionId === auth.connectionId
    && prepared.epoch === generation && prepared.editionGeneration === editionGeneration(prepared.launchKeys)
    && (flight && prepared.flight === flight || Date.now() - prepared.checkedAt < backgroundSyncIntervalMs)
    && !cloudSaveStatus(launchDestinationKey)?.needsRestore) return;
  if (beforeLaunch && launchDestinationKey && flight
    && (!flightPriority?.waiting || flightPriority.signal?.aborted || !featured && flightPriority.featured)) {
    // Outbox entries remain durable until acknowledged. Restart background
    // work or an abandoned featured-game check with this game first.
    flightController?.abort(new DropboxError("Prioritizing the game being launched.", "priority"));
    await flight.catch(() => {});
    return syncDropbox({ beforeLaunch, launchDestinationKey, featured, signal });
  }
  if (beforeLaunch && launchDestinationKey && flightPriority && launchDestinationKey !== flightPriority.destination) {
    await Promise.race([flight, flightPriority.promise]).catch(() => {});
    return syncDropbox({ beforeLaunch, launchDestinationKey, featured, signal });
  }
  if (!flight) {
    launchSyncSnapshot = null;
    const epoch = generation;
    const controller = new AbortController();
    flightController = controller;
    const priority = beforeLaunch && launchDestinationKey ? { destination: launchDestinationKey, featured, signal } : null;
    if (priority) {
      priority.waiting = true;
      priority.promise = new Promise(resolve => {
        priority.ready = (notice) => { priority.waiting = false; resolve({ notice }); };
      });
    }
    flightPriority = priority;
    const playback = playing && { destination: playing.destination, background: false };
    flightPlayback = playback;
    let yieldBackground = false;
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(syncLockName) : null;
    if (channel) channel.onmessage = ({ data }) => {
      if (data !== "launch" || controller.signal.aborted) return;
      if (priority?.waiting && !priority.signal?.aborted) {
        yieldBackground = true;
        return;
      }
      // The requesting tab is already queued for the lock. Release background
      // work so it can check its edition, even if a transfer is in progress.
      controller.abort(new DropboxError("Prioritizing a game in another tab.", "priority"));
      if (state.phase === "syncing") markWaiting("Save sync will continue shortly.");
    };
    let deadline;
    const progress = () => {
      if (controller.signal.aborted) return;
      clearTimeout(deadline);
      deadline = setTimeout(() => controller.abort(new DropboxError("Save sync stopped responding. Your copies are retained and will retry automatically.")), 180000);
    };
    progress();
    const aborted = new Promise((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }));
    // A check is not a transfer. Keep the last useful connected/error
    // status while listing metadata; beforeLaunch still awaits the full flight.
    update({ checking: true, overallProgress: null,
      ...(state.phase === "disconnected" ? { phase: "connected", verified: false } : {}) });
    const work = (async () => {
      if (!navigator.locks) throw new DropboxError("This browser cannot safely coordinate cloud saves.");
      await navigator.locks.request(syncLockName, { mode: "exclusive", signal: controller.signal }, async (lock) => {
        if (!lock) throw new DropboxError("Another ScummWEB tab is syncing. Try again shortly.");
        controller.signal.throwIfAborted();
        for (let attempt = 0; attempt < 3; attempt++) {
          const result = await Promise.race([syncAccount(auth, epoch, controller.signal, progress, priority, playback), aborted])
            .catch(error => {
              if (error.kind !== "changed") throw error;
              update({ phase: "waiting", message: error.message, verified: false });
              return { retry: true };
            });
          if (!result?.retry || attempt === 2 || yieldBackground && !priority?.waiting) break;
          controller.signal.throwIfAborted();
          update({ conflicts: [] });
        }
      });
    })();
    if (priority) channel?.postMessage("launch");
    flight = Promise.race([work, aborted]).catch((error) => {
      if (controller.signal.aborted) contextPromise = null;
      if (epoch === generation) failure(error);
      throw error;
    })
      .finally(() => {
        channel?.close();
        clearTimeout(deadline); flight = null; flightPriority = null; flightPlayback = null;
        if (flightController === controller) flightController = null;
        if (epoch === generation) update({ checking: false });
      });
  }
  try {
    const priority = beforeLaunch && launchDestinationKey === flightPriority?.destination ? flightPriority : null;
    const ready = priority && await Promise.race([flight, priority.promise]);
    if (ready) return ready.notice;
    await flight;
    if (!session()) return;
    if (beforeLaunch && state.phase !== "connected" && !await launchIsVerified(launchDestinationKey)) {
      const message = launchDestinationKey && state.phase === "waiting" && !launchSyncSnapshot?.complete
        ? launchSyncSnapshot?.blockedMessage || state.message : state.message;
      throw new DropboxError(message || "Finish syncing before playing.");
    }
  } catch (error) {
    if (beforeLaunch && session() && error.kind !== "integrity") throw error;
  }
}

export async function connectDropbox() {
  if (connecting) return;
  if (!appKey()) throw new DropboxError("Dropbox sync has not been configured for this site yet.");
  // Open during the click gesture; populate it after asynchronous PKCE hashing.
  const popup = window.open("about:blank", "scummweb-dropbox", "popup,width=600,height=720");
  if (!popup) throw new DropboxError("Allow the Dropbox sign-in window, then try again.");
  connecting = true;
  update({ phase: "connecting", message: "", dropboxFull: false });
  try {
    const transaction = await authorizationRequest(appKey(), window.location.origin);
    const code = await new Promise((resolve, reject) => {
      const finish = (error, value) => {
        clearInterval(timer); window.removeEventListener("message", receive);
        if (!popup.closed) popup.close();
        if (error) reject(error); else resolve(value);
      };
      const receive = (event) => {
        if (event.origin !== window.location.origin || event.source !== popup
          || event.data?.type !== "scummweb:dropbox-authorization" || event.data.state !== transaction.state) return;
        finish(event.data.denied || typeof event.data.code !== "string"
          ? new DropboxError("Dropbox connection was cancelled.") : null, event.data.code);
      };
      const expires = Date.now() + 300000;
      const timer = setInterval(() => {
        if (popup.closed || Date.now() > expires) finish(new DropboxError("Dropbox connection was cancelled. Try connecting again."));
      }, 500);
      window.addEventListener("message", receive);
      popup.location.replace(transaction.url);
    });
    const auth = await exchangeCode(appKey(), transaction, code);
    const account = { account_id: auth.accountId };
    const owner = localStorage.getItem(ownerKey);
    if (owner && owner !== account.account_id) throw new DropboxError("These browser saves belong to another Dropbox account. Reconnect that account or use a separate browser profile.");
    localStorage.setItem(ownerKey, account.account_id);
    generation++;
    stopAccountActivity();
    flightController?.abort(new DropboxError("Dropbox connection replaced.", "cancelled"));
    if (flight) await flight.catch(() => {});
    const connectionId = crypto.randomUUID();
    await syncStore.put({ id: credentialKey("dropbox", auth.accountId), config: dropboxNativeConfig(auth, appKey()), connectionId });
    sessionStorage.removeItem(sessionKey);
    localStorage.setItem(connectionKey, JSON.stringify({ enabled: true, accountId: account.account_id, connectionId }));
    window.dispatchEvent(new Event("scummweb:dropbox-connection"));
    await syncDropbox();
  } catch (error) { failure(error); throw error; }
  finally { connecting = false; if (!popup.closed) popup.close(); }
}
export async function disconnectDropbox() {
  generation++;
  stopAccountActivity();
  flightController?.abort(new DropboxError("Dropbox disconnected.", "cancelled"));
  sessionStorage.removeItem(sessionKey);
  const previous = connection();
  localStorage.setItem(connectionKey, JSON.stringify({ ...previous, enabled: false }));
  update({ phase: "disconnected", message: "", conflicts: [], checking: false, verified: false, dropboxFull: false });
  window.dispatchEvent(new Event("scummweb:dropbox-connection"));
  if (previous?.accountId) await syncStore.removeIf(credentialKey("dropbox", previous.accountId),
    (record) => record.connectionId === previous.connectionId);
}

export function startDropboxSync() {
  const retry = () => { if (!document.hidden) void syncDropbox(); };
  let debounce;
  const changed = () => { clearTimeout(debounce); debounce = setTimeout(retry, 750); };
  const storageChanged = (event) => {
    if (event.key === connectionKey) stopAccountActivity();
    if (event.key !== activityCacheKey && !event.key?.startsWith(dropboxRetryPrefix)) changed();
  };
  const timer = setInterval(retry, backgroundSyncIntervalMs);
  window.addEventListener("online", retry);
  window.addEventListener("focus", retry);
  document.addEventListener("visibilitychange", retry);
  window.addEventListener("storage", storageChanged);
  window.addEventListener("scummweb:saves-changed", changed);
  retry();
  return () => {
    clearInterval(timer); clearTimeout(debounce);
    window.removeEventListener("online", retry); window.removeEventListener("focus", retry);
    document.removeEventListener("visibilitychange", retry);
    window.removeEventListener("storage", storageChanged); window.removeEventListener("scummweb:saves-changed", changed);
  };
}
