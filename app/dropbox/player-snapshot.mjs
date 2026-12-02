import { saveIndexKey, defaultSavePath } from "../../web-shell/continue-saves.mjs";
import { safePath } from "../save-backups/filesystem.mjs";
import { readSaveImportStamp } from "../save-backups/backups.mjs";

// Called synchronously from the host's save-list message. Same-origin frames
// share this thread; the native writer cannot interleave another task here.
export function capturePlayerSaveSet(player, game, change) {
  const url = new URL(player.location.href);
  const params = url.searchParams;
  if (params.has("agentSaveScope") || params.has("saveQuery") || params.get("hostPlayer") !== "1") return null;
  const status = player.__scummwebSaveStatus;
  if (!status?.target || player.__scummwebScanningSaves) return null;
  const namespace = params.get("saveNamespace") || "";
  const target = params.get("catalogSaveTarget");
  if (namespace ? !/^version-[a-f0-9]{64}$/.test(namespace) : !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(target || "")) return null;
  const storage = player.__scummwebSaveStorage || player.localStorage;
  if (storage.isCommitted && !storage.isCommitted()) return null;
  const index = storage.getItem(saveIndexKey(namespace, status.target));
  const parsed = index && JSON.parse(index);
  // The pending marker is published before opening/truncating a native file.
  // Failed/incomplete writes must never replace the last verified cloud set.
  if (!parsed || parsed.pending?.length) return null;
  const path = defaultSavePath + (namespace ? "/" + namespace : "");
  const FS = player.FS;
  const files = [];
  let total = 0;
  function walk(directory, prefix = "") {
    for (const name of FS.readdir(directory)) {
      if (name === "." || name === ".." || name === "timestamps") continue;
      const relative = prefix + name;
      if (!safePath(relative)) throw new Error("A save has an unsupported filename.");
      const full = directory + "/" + name;
      const stat = FS.lstat(full);
      if (FS.isDir(stat.mode)) { walk(full, relative + "/"); continue; }
      if (!FS.isFile(stat.mode)) throw new Error("A save contains an unsupported file type.");
      // A filename or missing native-list entry cannot identify a bundled
      // checkpoint. Preserve every file left in the save folder; the shell
      // removes legacy checkpoints only after comparing their exact bytes.
      total += stat.size;
      if (total > 63 * 1024 * 1024 || files.length >= 4096) throw new Error("These saves exceed the backup limit.");
      const data = new Uint8Array(FS.readFile(full));
      if (data.length !== stat.size) throw new Error("Browser save storage contains an incomplete file.");
      files.push({ path: relative, modifiedAt: Number(stat.mtime), data });
    }
  }
  walk(path);
  if (storage.getItem(saveIndexKey(namespace, status.target)) !== index) return null;
  if (!files.length && parsed.emptyAfterDelete !== true) return null;
  const changed = Number.isSafeInteger(change) && status.saveChange === change && parsed.saveChange === change;
  const importGeneration = readSaveImportStamp(storage, namespace || `catalog:${target}`)?.generation;
  return { ...(changed && { changed }), importGeneration, destination: namespace
    ? { key: namespace, namespace, title: game?.displayTitle || status.target, fingerprint: null }
    : { key: `catalog:${target}`, namespace: "", family: target, title: game?.displayTitle || target, isolated: true }, files };
}
