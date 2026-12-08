import { captureFilesystem, rejectOverlappingSavePaths, restoreSaveGroups, safePath } from "./filesystem.mjs";
import { getVersionSaveNamespace } from "../game-versions.mjs";
import { introCleanupPrefix, saveIndexPrefix } from "../../web-shell/continue-saves.mjs";
import { editionKey, saveLockName } from "../../web-shell/save-editions.mjs";
import { ensureSaveStorage, openLegacyRecoveryStorage } from "../../web-shell/save-storage.mjs";
import { withGameDownloadRecovery } from "../../web-shell/game-download-storage.mjs";
import { readIncompleteSaveWrites } from "./incomplete-writes.mjs";

export { saveLockName };
export const maxSaveZipBytes = 64 * 1024 * 1024;
export const maxSaveFiles = 4096;
const rootFamilies = [
  ["sky", /^SKY-VM\./i], ["queen", /^queen\./i], ["lure", /^lure\./i],
  ["drascula", /^drascula\./i], ["dreamweb-cd", /^DREAMWEB\./i],
];
function rootFamily(name) {
  if (/^version-[a-f0-9]{64}$/.test(name)) return "namespace";
  return rootFamilies.find(([, pattern]) => pattern.test(name))?.[0] || "shared";
}
export function destinationMatches(destination, name) { return rootFamily(name) === destination.family; }

async function digest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export async function identifySet(set, { manifestOrder = false } = {}) {
  const parts = await Promise.all(set.files.map(async (file) => [file.path, await digest(file.data)]));
  if (!manifestOrder) parts.sort(([a], [b]) => a.localeCompare(b));
  return digest(new TextEncoder().encode(JSON.stringify(parts)));
}

export function identifySaveTimes({ files }) {
  const times = files.map(({ path, modifiedAt }) => [path, modifiedAt]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return digest(new TextEncoder().encode(JSON.stringify(times)));
}

export const saveImportKey = (destinationKey) => `scummweb.save-import.v1:${destinationKey}`;

export function readSaveImportStamp(storage, destinationKey) {
  try { return JSON.parse(storage.getItem(saveImportKey(destinationKey))); }
  catch { return null; }
}

export async function withoutIncompleteFiles(set, incomplete) {
  const pending = new Set(incomplete.filter(entry => entry.destinationKey === set.destination.key)
    .flatMap(entry => entry.files.map(({ name }) => name.toLowerCase())));
  if (!pending.size) return set;
  const files = set.files.filter(({ path }) => !pending.has(path.toLowerCase()));
  if (files.length === set.files.length) return set;
  const safe = { ...set, files };
  return { ...safe, hash: await identifySet(safe) };
}

export async function getSaveDestinations(catalog, sources) {
  const included = catalog.flatMap((game) => {
    const family = game.target === "dreamweb" ? "dreamweb-cd" : game.target;
    return editionKey("", family) ? [{ key: `catalog:${family}`, title: game.displayTitle, family, namespace: "" }] : [];
  });
  const imported = await Promise.all(sources.map(async (source) => ({
    key: await getVersionSaveNamespace(source.id), namespace: await getVersionSaveNamespace(source.id),
    title: source.name.replace(/\.zip$/i, ""), fingerprint: source.fingerprint || null,
  })));
  return [...included, ...imported, { key: "shared", title: "Other shared saves", namespace: "", family: "shared" }];
}

export async function getActiveSaveSets(storage, destinations, { includeDeleted = false } = {}) {
  const snapshot = captureFilesystem(storage);
  const groups = new Map();
  for (const file of snapshot.files) {
    if (file.path.split("/").at(-1) === "timestamps") continue; // Native cloud bookkeeping, not saved progress.
    const [first, ...rest] = file.path.split("/");
    const namespace = /^version-[a-f0-9]{64}$/.test(first) ? first : "";
    const family = namespace ? null : rootFamily(first);
    const destination = destinations.find((item) => namespace ? item.namespace === namespace : item.family === family)
      || { key: namespace || "shared", namespace, family, title: "Unmatched imported game" };
    if (!groups.has(destination.key)) groups.set(destination.key, { destination, files: [] });
    groups.get(destination.key).files.push({ ...file, path: namespace ? rest.join("/") : file.path });
  }
  const isolatedSets = [];
  for (const [edition, contents] of snapshot.editions) {
    const files = contents.filter((file) => file.path.split("/").at(-1) !== "timestamps");
    if (!files.length) continue;
    const catalog = edition.startsWith("catalog-");
    const family = catalog ? edition.slice("catalog-".length) : null;
    const key = catalog ? `catalog:${family}` : edition;
    const destination = destinations.find((item) => item.key === key)
      || { key, family, namespace: catalog ? "" : edition, title: family || "Unmatched imported game" };
    isolatedSets.push({ destination: catalog ? { ...destination, isolated: true } : destination, files });
  }
  if (includeDeleted) {
    const keys = storage.keys?.() || Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (!key?.startsWith(saveIndexPrefix)) continue;
      let index;
      try { index = JSON.parse(storage.getItem(key)); } catch { continue; }
      if (index?.schemaVersion !== 1 || index.emptyAfterDelete !== true || index.pending?.length) continue;
      const destination = destinations.find(item => item.key === index.destinationKey && item.key !== "shared");
      if (!destination || groups.has(destination.key) || isolatedSets.some(set => set.destination.key === destination.key)) continue;
      isolatedSets.push({ destination: destination.namespace ? destination : { ...destination, isolated: true }, files: [] });
    }
  }
  const sets = await Promise.all([...isolatedSets, ...groups.values()].map(async (set) => ({ ...set, hash: await identifySet(set) })));
  return { sets, editionKeys: new Set(snapshot.editions.keys()), revision: snapshot.revision, hasRoot: Boolean(snapshot.root.key) };
}

export async function exportBackup(sets, { cloud } = {}) {
  if (!sets.length) throw new Error("There are no saved games to export yet.");
  const files = sets.flatMap((set) => set.files);
  if (sets.length > 1000 || files.length > maxSaveFiles || files.reduce((total, file) => total + file.data.length, 0) > maxSaveZipBytes - 1024 * 1024) {
    throw new Error("This collection exceeds the 64 MiB save-backup limit.");
  }
  const { ZipWriter, BlobWriter, Uint8ArrayReader, TextReader } = await import("@zip.js/zip.js");
  const writer = new ZipWriter(new BlobWriter("application/zip"), { useWebWorkers: false, level: 0 });
  const manifest = { format: "scummweb-save-backup", version: 1, createdAt: new Date().toISOString(), sets: [] };
  if (cloud) manifest.cloud = cloud;
  for (const [index, set] of sets.entries()) {
    const files = [];
    for (const [number, file] of set.files.entries()) {
      const entry = cloud?.format === "scummweb-edition" ? `current/${file.path}` : `saves/${index}/${number}`;
      if (!safePath(entry)) throw new Error("Invalid save filename in backup.");
      await writer.add(entry, new Uint8ArrayReader(file.data));
      files.push({ path: file.path, entry, modifiedAt: file.modifiedAt, sha256: await digest(file.data) });
    }
    manifest.sets.push({ destination: set.destination, files });
  }
  await writer.add("manifest.json", new TextReader(JSON.stringify(manifest)));
  return writer.close();
}

function validateDestination(value) {
  if (!value || typeof value.key !== "string" || value.key.length > 100 || typeof value.title !== "string"
    || value.title.length > 200 || /[\x00-\x1f]/.test(value.title)) throw new Error("Invalid game information in backup.");
  if (value.namespace) {
    if (!/^version-[a-f0-9]{64}$/.test(value.namespace) || value.key !== value.namespace) throw new Error("Invalid imported-game identity.");
  } else if (value.isolated === true) {
    if (!editionKey("", value.family) || value.key !== `catalog:${value.family}`) throw new Error("Invalid catalog edition.");
  } else if (!(value.key === "shared" && value.family === "shared")
    && !rootFamilies.some(([family]) => value.key === `catalog:${family}` && value.family === family)) {
    throw new Error("Invalid shared-save identity.");
  }
  if (value.fingerprint != null && !/^[a-f0-9]{64}$/.test(value.fingerprint)) throw new Error("Invalid game fingerprint.");
  return { key: value.key, title: value.title, namespace: value.namespace || "", family: value.family || null,
    fingerprint: value.fingerprint || null, ...(!value.namespace && value.isolated === true && { isolated: true }) };
}

export async function withSaveZip(file, inspect) {
  const { ZipReader, BlobReader, Uint8ArrayWriter } = await import("@zip.js/zip.js");
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  async function read(entry, invalidSize) {
    const data = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true,
      onprogress: (loaded) => { if (loaded > maxSaveZipBytes) throw new Error("Save file is too large."); } });
    if (data.length !== entry.uncompressedSize) throw new Error(invalidSize);
    return data;
  }
  try { return await inspect(reader.getEntriesGenerator(), read); }
  finally { await reader.close(); }
}

export async function readBackup(file, { withManifest = false } = {}) {
  if (!file || file.size > maxSaveZipBytes) throw new Error("Choose a save backup ZIP of 64 MiB or less.");
  return withSaveZip(file, (entries, read) => readBackupEntries(entries, read, withManifest));
}

export async function readBackupEntries(archiveEntries, read, withManifest = false) {
  try {
    const entries = new Map();
    let total = 0;
    for await (const entry of archiveEntries) {
      if (entries.size > maxSaveFiles) throw new Error("This backup contains too many files.");
      if (!safePath(entry.filename) || entries.has(entry.filename) || entry.directory || entry.encrypted || entry.symlink) {
        throw new Error("This backup contains unsupported or duplicate entries.");
      }
      total += entry.uncompressedSize;
      if (!Number.isSafeInteger(total) || total > maxSaveZipBytes) throw new Error("This backup exceeds 64 MiB when unpacked.");
      entries.set(entry.filename, entry);
    }
    const manifestEntry = entries.get("manifest.json");
    if (!manifestEntry || manifestEntry.uncompressedSize > 1024 * 1024) throw new Error("Choose a ScummWEB save backup ZIP.");
    const readBackupFile = (entry) => read(entry, "A backup file has an invalid size.");
    const manifest = JSON.parse(new TextDecoder().decode(await readBackupFile(manifestEntry)));
    if (manifest.format !== "scummweb-save-backup" || manifest.version !== 1) throw new Error("This save backup format is not supported.");
    if (!Array.isArray(manifest.sets) || !manifest.sets.length || manifest.sets.length > 1000) throw new Error("Invalid save sets in backup.");
    const referenced = new Set(["manifest.json"]);
    const sets = [];
    for (const item of manifest.sets) {
      const destination = validateDestination(item.destination);
      // Cloud history can record deletion of the last file after a merge.
      const cloudSnapshot = ["scummweb-cloud-snapshot", "scummweb-edition"].includes(manifest.cloud?.format)
        && manifest.cloud.version === 1;
      if (!Array.isArray(item.files) || (!item.files.length && !cloudSnapshot) || item.files.length > maxSaveFiles) throw new Error("Invalid files in backup.");
      const names = new Set();
      const files = [];
      for (const fileInfo of item.files) {
        const path = fileInfo.path;
        const entry = entries.get(fileInfo.entry);
        if (!safePath(path) || names.has(path.toLowerCase()) || !entry || referenced.has(fileInfo.entry)
          || !Number.isFinite(fileInfo.modifiedAt) || fileInfo.modifiedAt < 0 || !/^[a-f0-9]{64}$/.test(fileInfo.sha256)) {
          throw new Error("Invalid or duplicate save filename in backup.");
        }
        // A shared bundle must never overwrite another game's files or a namespace.
        if (!destination.namespace && !destination.isolated && !destinationMatches(destination, path.split("/")[0])) {
          throw new Error("A save file does not belong to its game.");
        }
        names.add(path.toLowerCase());
        referenced.add(fileInfo.entry);
        const data = await readBackupFile(entry);
        if (await digest(data) !== fileInfo.sha256) throw new Error("A save file failed its integrity check.");
        files.push({ path, data, modifiedAt: fileInfo.modifiedAt });
      }
      rejectOverlappingSavePaths(names);
      const set = { destination, files };
      sets.push({ ...set, hash: await identifySet(set) });
    }
    if (referenced.size !== entries.size) throw new Error("This backup contains unexpected files.");
    return withManifest ? { sets, manifest } : sets;
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("This backup has an invalid manifest.");
    throw error;
  }
}

export function matchDestination(set, destinations) {
  if (set.destination.fingerprint) {
    const matches = destinations.filter((item) => item.fingerprint === set.destination.fingerprint);
    if (matches.length === 1) return matches[0].key;
  }
  return destinations.find((item) => item.key === set.destination.key)?.key || "";
}

async function withSetStore(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("scummweb.save-backups", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("sets", { keyPath: "id" });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      let transaction;
      try { transaction = db.transaction("sets", mode, mode === "readwrite" ? { durability: "strict" } : undefined); }
      catch (error) { if (!(error instanceof TypeError)) throw error; transaction = db.transaction("sets", mode); }
      let result;
      transaction.oncomplete = () => resolve(result?.result);
      transaction.onabort = () => reject(transaction.error || new Error("Could not preserve the save sets."));
      result = operation(transaction.objectStore("sets"));
    });
  } finally { db.close(); }
}
export async function readStoredSets(destinations) {
  const matches = (set) => !destinations || Boolean(matchDestination(set, destinations));
  const [stored, legacy] = await Promise.all([
    withSetStore("readonly", (store) => {
      if (!destinations) return store.getAll();
      const sets = [];
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        if (!cursor.result) return;
        if (matches(cursor.result.value)) sets.push(cursor.result.value);
        cursor.result.continue();
      };
      return { result: sets };
    }), openLegacyRecoveryStorage(),
  ]);
  const copies = await Promise.all(legacy.map(async storage => {
    const blocked = new Set(readIncompleteSaveWrites(storage).map(entry => entry.destinationKey));
    const { sets } = await getActiveSaveSets(storage, []);
    return sets.filter(set => !blocked.has(set.destination.key) && matches(set));
  }));
  const unique = new Map(stored.map(set => [`${set.destination.key}:${set.hash}`, set]));
  for (const sets of copies) {
    for (const set of sets) {
      const id = `${set.destination.key}:${set.hash}`;
      if (!unique.has(id)) unique.set(id, { ...set, id, legacyMigration: true });
    }
  }
  return [...unique.values()];
}
export async function preserveSets(sets) {
  return withGameDownloadRecovery(() => withSetStore("readwrite", (store) => {
    for (const set of sets) store.put({ ...set, id: `${set.destination.key}:${set.hash}`, preservedAt: Date.now() });
  }));
}

export function removePreservedSet(set) {
  return withSetStore("readwrite", (store) => store.delete(`${set.destination.key}:${set.hash}`));
}

export async function withSaveLock(action) {
  if (!navigator.locks) throw new Error("This browser cannot safely restore saves. Use a browser with Web Locks support.");
  const db = globalThis.indexedDB ? await ensureSaveStorage() : undefined;
  const busy = {};
  // A short cloud restore or save-metadata check is not a running game. Let
  // those finish, without queuing an unbounded lock behind a real player.
  for (let attempt = 0; attempt <= 20; attempt++) {
    const result = await navigator.locks.request(saveLockName, { mode: "exclusive", ifAvailable: true },
      (lock) => lock ? action(db) : busy);
    if (result !== busy) return result;
    if (attempt < 20) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Saved games are busy. Close games in other ScummWEB tabs or wait for syncing to finish, then try again.");
}

export async function applyImport({ storage, rows, destinations, revision, initialConfig, scoped, explicit = false,
  importAccount = null, restoreTimes = false, preserve = preserveSets, check = () => {} }) {
  if (scoped && (scoped === "shared" || rows.length !== 1 || rows[0].destinationKey !== scoped)) {
    throw new Error("A running player requires an isolated save restore.");
  }
  const current = await getActiveSaveSets(storage, destinations);
  check();
  if (current.revision !== revision) throw new Error("Saves changed during import. Select the backup again.");
  const archived = [];
  const updates = [];
  const updated = new Set();
  const selected = new Map();
  const incomplete = explicit ? readIncompleteSaveWrites(storage, destinations, current.sets) : [];
  const confirmedCatalogSaves = new Set();
  for (const row of rows) {
    const destination = destinations.find(({ key }) => key === row.destinationKey);
    const isolated = row.set.destination.isolated === true;
    const imported = { ...row.set, destination: destination ? { ...destination, ...(isolated && { isolated }) } : row.set.destination };
    if (!destination) { archived.push(imported); continue; }
    const activeSets = current.sets.filter((set) => set.destination.key === destination.key);
    const [active] = activeSets;
    if (imported.files.length && destination.key.startsWith("catalog:") && row.choice !== "stored"
      && (!active || active.hash === imported.hash || row.choice === "imported")) confirmedCatalogSaves.add(destination.key);
    if (row.choice === "stored" || active && row.choice !== "imported") {
      if (!activeSets.some(({ hash }) => hash === imported.hash)) archived.push(imported);
      continue;
    }
    if (explicit) selected.set(destination.key, imported.hash);
    if (active?.hash === imported.hash && (!restoreTimes || await identifySaveTimes(active) === await identifySaveTimes(imported))) continue;
    if (updated.has(destination.key)) throw new Error("Activate only one save set per game. Keep the others as separate sets.");
    updated.add(destination.key);
    for (const old of activeSets) {
      const safe = await withoutIncompleteFiles(old, incomplete);
      if (safe.files.length && safe.hash !== imported.hash) archived.push(safe);
    }
    if (!destination.namespace && !isolated && imported.files.some(({ path }) => !destinationMatches(destination, path.split("/")[0]))) {
      throw new Error("These files cannot be restored to that shared game. Choose the matching imported version instead.");
    }
    const edition = destination.key === "shared" ? "" : editionKey(destination.namespace, destination.family);
    if (scoped && !edition) throw new Error("This save cannot be restored while a player is running.");
    updates.push({ edition: scoped || isolated || current.editionKeys.has(edition) ? edition : "",
      namespace: destination.namespace, matches: (name) => destinationMatches(destination, name), files: imported.files });
  }
  // Validate an explicit restore before creating any lasting recovery copies.
  if (explicit && archived.length && updates.length) restoreSaveGroups(storage, updates, revision, initialConfig, true);
  if (archived.length) await preserve(archived);
  check();
  const beforeRoot = storage.getItem("/");
  const checkpoint = storage.checkpoint?.();
  const invalidated = new Map();
  try {
    if ((updates.length || selected.size) && typeof storage.key === "function") {
      // Native save metadata belongs to the old bytes, even if sizes/times match.
      // Invalidate before the root swap so interruption cannot leave a positive
      // record attached to replacement bytes. Keep unfinished-write markers.
      const keys = storage.keys?.() || Array.from({ length: storage.length }, (_, index) => storage.key(index));
      for (const key of keys) {
        if (!key?.startsWith(saveIndexPrefix) || key.startsWith(introCleanupPrefix)) continue;
        const value = storage.getItem(key);
        if (value === null) continue;
        let index;
        try { index = JSON.parse(value); } catch { /* Invalid metadata has no usable index. */ }
        if (scoped && key !== saveIndexPrefix + scoped && index?.destinationKey !== scoped) continue;
        const indexDestination = index?.destinationKey ?? key.slice(saveIndexPrefix.length);
        if (!updated.has(indexDestination) && !selected.has(indexDestination) && !updates.length) continue;
        if (index?.emptyAfterDelete === true && !updated.has(indexDestination) && !selected.has(indexDestination)) continue;
        invalidated.set(key, value);
        if (Array.isArray(index?.pending) && index.pending.length && !selected.has(indexDestination)) {
          storage.setItem(key, JSON.stringify({ ...index, saves: [], revision: null }));
        } else storage.removeItem(key);
      }
    }
    restoreSaveGroups(storage, updates, revision, initialConfig);
    for (const key of updated) if (!selected.has(key)) storage.removeItem(saveImportKey(key));
    for (const [key, hash] of selected) {
      const record = JSON.stringify({ hash, generation: crypto.randomUUID(), account: importAccount });
      if (storage.setValue) storage.setValue(saveImportKey(key), record);
      else storage.setItem(saveImportKey(key), record);
    }
    for (const key of confirmedCatalogSaves) storage.setItem(introCleanupPrefix + key, "1");
    await storage.commit?.(check);
  } catch (error) {
    // A staged restore that never swapped the root left the old save index valid.
    if (checkpoint) storage.rollback(checkpoint);
    else if (storage.getItem("/") === beforeRoot) {
      for (const [key, value] of invalidated) {
        try { storage.setItem(key, value); } catch { /* A later native scan can rebuild this index. */ }
      }
    }
    throw error;
  }
}
