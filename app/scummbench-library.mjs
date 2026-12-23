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

// Store just the file handle. No folder grant, save data or game archive.
export async function selectionHandle(value) {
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
      const request = value === undefined ? store.get("file") : value ? store.put(value, "file") : store.delete("file");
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
