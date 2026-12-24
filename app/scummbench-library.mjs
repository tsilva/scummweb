// A selection only. Never serialize a source, URL, handle, save or filename.
export function scummbenchSelection(items) {
  const fingerprints = new Set();
  for (const { versions } of items) {
    for (const { source } of versions) {
      if (source && !source.url && /\.(zip|iso)$/i.test(source.name) &&
          typeof source.fingerprint === "string" && /^[a-f0-9]{64}$/.test(source.fingerprint)) {
        fingerprints.add(source.fingerprint);
      }
    }
  }
  return { format: "scummweb-selection-v1", fingerprints: [...fingerprints].sort() };
}

export function downloadSelection(selection) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(selection)], { type: "application/json" }));
  link.download = "scummweb-selection.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export const catalogKey = "scummweb.scummbench.catalog.v1";
export const selectionFile = "scummweb-library.json";

// Read committed sources again instead of copying a possibly stale tab, an
// in-progress folder import or the temporary empty state during hydration.
export async function savedLibrary(catalog, read) {
  const [{ storedGameSources }, { getRecognizedGames }, { getSourceGamePresentation }, { libraryItems }] = await Promise.all([
    import("./game-sources.mjs"), import("./recognized-games.mjs"),
    import("./game-play-source.mjs"), import("./home-shell/library-items.mjs"),
  ]);
  const sources = await (read ?? storedGameSources)();
  const recognized = getRecognizedGames(catalog);
  const items = libraryItems(catalog, sources.map(source => ({
    source, game: getSourceGamePresentation(source, catalog, recognized),
  })));
  const ids = new Set(items.flatMap(item => item.versions.map(({ game }) => game.slug)).filter(Boolean));
  return { ids: [...ids].sort(), selection: scummbenchSelection(items) };
}

// Keep the two opt-in local transports separate in browser storage.
export const selectionHandle = value => setting("file", value);
export const playerLink = value => setting("player", value);

async function setting(key, value) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("scummweb.scummbench", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("settings");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("settings", value === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("settings");
      const request = value === undefined ? store.get(key) : value ? store.put(value, key) : store.delete(key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export async function writeSelection(handle, selection, initial = false) {
  if (handle.name !== selectionFile) throw Error("Unexpected filename");
  const file = await handle.getFile();
  if (file.size > 4 * 1024 * 1024) throw Error("Unexpected file");
  const text = await file.text();
  const next = JSON.stringify(selection);
  if (next.length > 4 * 1024 * 1024) throw Error("Selection too large");
  if (text === next) return;
  if (!initial || text) {
    const previous = JSON.parse(text);
    if (previous.format !== selection.format || !Array.isArray(previous.fingerprints)) throw Error("Unexpected file");
  }
  const stream = await handle.createWritable();
  try {
    await stream.write(next);
    await stream.close();
  } catch (error) {
    await stream.abort().catch(() => {});
    throw error;
  }
}

export function newPlayerLink(input) {
  const match = /^([1-9]\d{0,4})-([a-f0-9]{24})$/.exec(input.trim());
  if (!match || Number(match[1]) > 65535) throw Error("Invalid pairing code");
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
  return { link: { port: Number(match[1]), token }, code: match[2] };
}

export async function sendSelection({ port, token, disconnect }, selection, code) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/.test(token))
    throw Error("Invalid local player");
  const response = await fetch(`http://127.0.0.1:${port}/api/library/sync`, {
    method: "POST", mode: "cors", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(code ? 60000 : 8000),
    headers: {
      "Content-Type": "application/json", Authorization: `Bearer ${token}`,
      ...(code && { "X-ScummBench-Pair": code }),
    },
    body: JSON.stringify(disconnect ? { disconnect: true } :
      { format: selection.format, fingerprints: selection.fingerprints }),
  });
  if (response.status === 403) return false;
  if (response.status !== 204) throw Error("Local player unavailable");
  return true;
}
