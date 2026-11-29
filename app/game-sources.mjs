import { bucketStorageKey, bucketZipUrl, checkGameZip, readSavedBucket } from "./game-bucket-sources.mjs";
import { localGameArchiveKind, validateLocalGameArchive } from "./local-game-selection.mjs";

const libraryReadTimeoutMs = 8000;
const localFileCheckTimeoutMs = 12000;

export function remoteGame(url, game) {
  const name = decodeURIComponent(new URL(url).pathname.split("/").at(-1));
  if (!name.toLowerCase().endsWith(".zip")) throw new Error("Enter a public HTTPS link to a game ZIP.");
  return { id: url, url, name, ...(game && { target: game.target }) };
}

export function localGame(handle, file, id = crypto.randomUUID()) {
  if (!isLocalArchiveSource({ name: file.name, kind: file.kind, handle })) throw new Error("Choose a ZIP or ISO containing one ScummVM game.");
  validateLocalGameArchive(file);
  return { id, name: file.name, ...(localGameArchiveKind(file) === "iso" && { kind: "iso" }), ...(handle && { handle }),
    ...(handle && file.archiveFolderId && { archiveFolderId: file.archiveFolderId }),
    ...(file.fingerprint && { fingerprint: file.fingerprint }),
    ...(file.archiveFiles && { archiveFiles: file.archiveFiles }) };
}

export function isLocalArchiveSource(source) {
  return (!source.kind || source.kind === localGameArchiveKind(source)) && source.handle?.kind !== "directory" && /\.(zip|iso)$/i.test(source.name);
}

export function bucketGames(url, targets, catalog) {
  return targets.map((target) => ({
    ...remoteGame(bucketZipUrl(url, target), catalog.find((game) => game.target === target)),
    bucket: url,
  }));
}

export function checkRemoteGame(source) {
  return checkGameZip(source.url, AbortSignal.timeout(12_000));
}

function localArchiveErrorStatus(error) {
  if (["NotAllowedError", "SecurityError"].includes(error?.name)) return "permission";
  return error?.name === "NotFoundError" ? "missing" : "unverified";
}

async function checkLocalArchive(handle, { onFile, onLateResult }) {
  let timer;
  let file;
  let timedOut = false;
  const result = (async () => {
    const permission = await handle.queryPermission({ mode: "read" });
    if (timedOut && !onLateResult) return "delayed";
    if (permission !== "granted") return "permission";
    file = await handle.getFile();
    validateLocalGameArchive(file);
    return "available";
  })().catch(localArchiveErrorStatus);
  try {
    const status = await Promise.race([
      result,
      new Promise(resolve => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve("delayed");
        }, localFileCheckTimeoutMs);
      }),
    ]);
    if (timedOut && onLateResult) void result.then(status => onLateResult(status, file));
    if (status === "available") onFile?.(file);
    return status;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkGameSource(source, options = {}) {
  try {
    if (source.url) return await checkRemoteGame(source) ? "available" : "missing";
    // Keep old folder entries reconnectable without accessing their contents.
    if (!isLocalArchiveSource(source)) return "locate";
    if (!source.handle) return "locate";
    return await checkLocalArchive(source.handle, options);
  } catch (error) {
    return source.url ? "unverified" : localArchiveErrorStatus(error);
  }
}

export async function requestGameSourceAccess(source) {
  try {
    if (await source.handle.requestPermission({ mode: "read" }) !== "granted") return "permission";
    return await checkGameSource(source);
  } catch (error) {
    if (["NotAllowedError", "SecurityError"].includes(error?.name)) return "permission";
    throw error;
  }
}

async function withGameStore(mode, operation) {
  let db, transaction, timer, expired = false;
  try {
    return await new Promise((resolve, reject) => {
      const open = indexedDB.open("scummweb.game-library", 1);
      open.onerror = () => reject(open.error);
      open.onupgradeneeded = () => {
        if (expired) open.transaction.abort();
        else open.result.createObjectStore("games", { keyPath: "id" });
      };
      open.onsuccess = () => {
        if (expired) { open.result.close(); return; }
        db = open.result;
        try {
          transaction = db.transaction("games", mode);
          let request;
          transaction.onabort = () => reject(transaction.error);
          transaction.oncomplete = () => resolve(request?.result);
          request = operation(transaction.objectStore("games"));
        } catch (error) {
          // A synchronous clone/write failure must not commit earlier operations.
          reject(error);
          transaction?.abort();
        }
      };
      if (mode === "readonly") {
        timer = setTimeout(() => {
          expired = true;
          reject(new DOMException("Reading the game library timed out.", "TimeoutError"));
          try { transaction?.abort(); } catch { /* The read may have just finished. */ }
        }, libraryReadTimeoutMs);
      }
    });
  } finally {
    clearTimeout(timer);
    db?.close();
  }
}

export function saveGameSources(sources) {
  return withGameStore("readwrite", (store) => {
    for (const source of sources) store.put(source);
  });
}

export function removeGameSources(ids) {
  return withGameStore("readwrite", (store) => {
    for (const id of ids) store.delete(id);
  });
}

export async function readGameSources(catalog, officialUrl) {
  let legacy;
  try {
    legacy = readSavedBucket(localStorage.getItem(bucketStorageKey), catalog);
  } catch {
    // Ignore an invalid or inaccessible legacy preference.
  }

  const migrated = legacy && legacy.url !== officialUrl ? bucketGames(legacy.url, legacy.targets, catalog) : [];
  try {
    if (migrated.length) {
      await saveGameSources(migrated);
      try {
        localStorage.removeItem(bucketStorageKey);
      } catch {
        // The converted entries are already saved.
      }
    }
    return await withGameStore("readonly", (store) => store.getAll());
  } catch (error) {
    if (migrated.length) return migrated;
    throw error;
  }
}
