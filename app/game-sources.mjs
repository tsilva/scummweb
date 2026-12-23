import { bucketStorageKey, bucketZipUrl, checkGameZip, readSavedBucket } from "./game-bucket-sources.mjs";
import { localGameArchiveKind, validateLocalGameArchive } from "./local-game-selection.mjs";

const libraryReadTimeoutMs = 8000;
const localFileCheckTimeoutMs = 12000;
const localFileRetryGraceMs = 3000;
const verifiedFileLifetimeMs = 30000;
const localFileReads = new WeakMap();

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

function readLocalArchive(handle, abandonedStatus) {
  const read = { pendingCall: "queryPermission" };
  read.result = open();
  return read;

  async function open() {
    try {
      const permission = await handle.queryPermission({ mode: "read" });
      const abandoned = abandonedStatus?.();
      if (abandoned) return { status: abandoned };
      if (permission !== "granted") return { status: "permission" };
      read.pendingCall = "getFile";
      const file = await handle.getFile();
      validateLocalGameArchive(file);
      return { status: "available", file };
    } catch (error) {
      return { status: localArchiveErrorStatus(error) };
    } finally {
      read.pendingCall = null;
    }
  }
}

function readSharedLocalArchive(handle, { reuseVerified, refresh }) {
  let record = localFileReads.get(handle);
  if (!record) {
    record = {};
    localFileReads.set(handle, record);
  }
  // A File is a browser-managed snapshot. Reuse recent permission and file
  // verification for Play, while keeping ordinary library probes fresh.
  if (reuseVerified && record.verified && performance.now() < record.verified.until) {
    return { result: Promise.resolve(record.verified.result) };
  }
  if (!refresh && record.pending) return record.pending;
  if (refresh) record.verified = null;
  const pending = readLocalArchive(handle);
  record.pending = pending;
  void pending.result.then((result) => finishSharedLocalRead(record, pending, result));
  return pending;
}

function finishSharedLocalRead(record, pending, result) {
  if (record.pending !== pending) return;
  record.pending = null;
  record.verified = result?.file ? { result, until: performance.now() + verifiedFileLifetimeMs } : null;
}

async function checkLocalArchive(handle, { onFile, onLateResult, onDelay, signal, sharedRead, traceContinue }) {
  if (signal?.aborted) return;
  const startedAt = traceContinue ? performance.now() : 0;
  let timer;
  let timedOut = false;
  let outcome, retry;
  const delayed = { status: "delayed" };
  let cancel;
  const cancelled = signal && new Promise((resolve) => {
    cancel = () => resolve(undefined);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
  });
  const initial = sharedRead ? readSharedLocalArchive(handle, sharedRead) : readLocalArchive(handle, () => {
    if (signal?.aborted) return "cancelled";
    if (timedOut && !onLateResult && !onDelay) return "delayed";
  });

  function reportContinueCheck(event, status) {
    if (!traceContinue) return;
    // Log fixed states only. A File, handle, or error may expose a private path.
    console.warn("[scummweb:file-check] Continue " + JSON.stringify({
      event,
      status,
      elapsedMs: Math.round(performance.now() - startedAt),
      initial: initial.pendingCall ?? "settled",
      retry: retry ? retry.pendingCall ?? "settled" : "not-started",
    }));
  }

  function waitForRead(read, timeoutMs) {
    return Promise.race([
      read,
      ...(cancelled ? [cancelled] : []),
      new Promise(resolve => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve(delayed);
        }, timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  try {
    outcome = await waitForRead(initial.result, localFileCheckTimeoutMs);
    if (signal?.aborted) return;
    if (outcome === delayed && onDelay) {
      reportContinueCheck("slow", outcome.status);
      onDelay();
      outcome = await waitForRead(initial.result, localFileRetryGraceMs);
      if (signal?.aborted) return;
      if (outcome === delayed) {
        // Chrome cannot cancel the original file open. Keep accepting its
        // result and give one fresh attempt a bounded window to respond.
        retry = sharedRead ? readSharedLocalArchive(handle, { refresh: true }) : readLocalArchive(handle);
        outcome = await waitForRead(Promise.race([initial.result, retry.result]), localFileCheckTimeoutMs);
        const record = sharedRead && localFileReads.get(handle);
        if (record && outcome?.file && !signal?.aborted) finishSharedLocalRead(record, retry, outcome);
      }
      if (!signal?.aborted) reportContinueCheck(outcome === delayed ? "timeout" : "finished", outcome.status);
    } else if (outcome === delayed && onLateResult) {
      void initial.result.then(({ status, file }) => onLateResult(status, file));
    }
    if (signal?.aborted) return;
    if (outcome.status === "available") onFile?.(outcome.file);
    return outcome.status;
  } finally {
    signal?.removeEventListener("abort", cancel);
    // A subsequent Play can try again after this launch stops waiting.
    if (onDelay && sharedRead && (outcome === delayed || (timedOut && signal?.aborted))) {
      const record = localFileReads.get(handle);
      if (record && (record.pending === initial || record.pending === retry)) {
        finishSharedLocalRead(record, record.pending);
      }
    }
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

export async function requestGameSourceAccess(source, options) {
  try {
    if (await source.handle.requestPermission({ mode: "read" }) !== "granted") return "permission";
    return await checkGameSource(source, options);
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

export function storedGameSources() {
  return withGameStore("readonly", (store) => store.getAll());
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
    return await storedGameSources();
  } catch (error) {
    if (migrated.length) return migrated;
    throw error;
  }
}
