import { identifySet, maxSaveFiles, maxSaveZipBytes, readBackupEntries, withSaveZip } from "./backups.mjs";
import { rejectOverlappingSavePaths, safePath } from "./filesystem.mjs";
import { editionKey, matchesLegacySave } from "../../web-shell/save-editions.mjs";
import { parseAutosave } from "../../web-shell/rotating-autosaves.mjs";

const ignored = /^(?:timestamps|scummvm\.ini|desktop\.ini|thumbs\.db|\.ds_store)$/i;
const maxLibraryZipBytes = 512 * 1024 * 1024;
const maxLibraryFiles = 32_768;
const slug = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "game";
const identity = (destination) => destination.fingerprint ? `edition-${destination.fingerprint}` : destination.key.replace(":", "-");
const exportCopy = /^(?:current|recovery-[a-f0-9]{64})$/;
const desktopCheckpoints = "Desktop ScummVM checkpoints";

// Every entry keeps its native name and bytes. Separate edition and copy
// folders prevent saves and companion files from overwriting one another.
function* exportFiles(set, folder, includeDesktopCheckpoints) {
  for (const file of set.files) {
    yield { ...file, path: `${folder}/${file.path}` };
    if (!includeDesktopCheckpoints) continue;
    const checkpoint = /^\.scummweb-autosave\.([0-2])$/.exec(file.path);
    if (!checkpoint) continue;
    const record = parseAutosave(new TextDecoder().decode(file.data));
    if (!record) continue;
    for (const { name, contents } of record.files) {
      yield { path: `${desktopCheckpoints}/${folder}/autosave-${checkpoint[1]}/${name}`,
        data: Uint8Array.from(atob(contents), char => char.charCodeAt(0)), modifiedAt: record.savedAt };
    }
  }
}

async function saveZip({ writable, includeDesktopCheckpoints = true, signal, onProgress } = {}) {
  const { ZipWriter, BlobWriter, Uint8ArrayReader } = await import("@zip.js/zip.js");
  const zip = new ZipWriter(writable ?? new BlobWriter("application/zip"), { useWebWorkers: false, level: 0 });
  const entries = new Set(), copies = new Set(), current = new Set();
  let bytes = 0;
  return {
    async add(set) {
      signal?.throwIfAborted();
      const game = identity(set.destination);
      const key = `${game}:${set.hash}`;
      if (!set.files.length || copies.has(key)) return false;
      copies.add(key);
      const copy = set.id || current.has(game) ? `recovery-${set.hash}` : "current";
      if (copy === "current") current.add(game);
      const folder = `${slug(set.destination.title)}--${game}/${copy}`;
      const total = onProgress && !includeDesktopCheckpoints ? set.files.reduce((sum, { data }) => sum + data.length, 0) : 0;
      let written = 0, percentage;
      const report = loaded => {
        const next = total ? Math.floor(100 * loaded / total) : null;
        if (next === percentage) return;
        percentage = next;
        onProgress?.({ stage: "write", title: set.destination.title, percentage });
      };
      if (onProgress) report(0);
      for (const { path, data, modifiedAt } of exportFiles(set, folder, includeDesktopCheckpoints)) {
        if (!safePath(path) || entries.has(path.toLowerCase())) throw new Error("Save filenames overlap. Export each game separately.");
        if (data.length > maxSaveZipBytes) throw new Error("An individual save file exceeds 64 MiB.");
        entries.add(path.toLowerCase());
        bytes += data.length;
        if (!writable && (entries.size > maxLibraryFiles || bytes > maxLibraryZipBytes)) {
          throw new Error("This collection exceeds the browser export limit of 512 MiB or 32,768 files.");
        }
        const date = new Date(modifiedAt);
        await zip.add(path, new Uint8ArrayReader(data), {
          signal,
          ...(total && { onprogress: loaded => report(written + loaded) }),
          ...(Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1980 && date.getUTCFullYear() <= 2107 && { lastModDate: date }),
        });
        written += data.length;
        if (total) report(written);
      }
      return true;
    },
    async close() {
      signal?.throwIfAborted();
      if (!entries.size) throw new Error("There are no saved games to export yet.");
      const output = await zip.close();
      if (!writable && output.size > maxLibraryZipBytes) throw new Error("The finished ZIP exceeds the 512 MiB browser export limit.");
      return output;
    },
  };
}

export async function exportScummvmSaves(sets, { onOverallProgress, includeDesktopCheckpoints = true, ...options } = {}) {
  const unique = new Map();
  for (const set of sets) {
    const key = `${identity(set.destination)}:${set.hash}`;
    if (set.files.length && (!unique.has(key) || !set.id)) unique.set(key, set);
  }
  const sizes = onOverallProgress && !includeDesktopCheckpoints
    ? new Map([...unique.values()].map(set => [set, set.files.reduce((sum, { data }) => sum + data.length, 0)])) : null;
  const total = sizes && [...sizes.values()].reduce((sum, size) => sum + size, 0);
  let written = 0, currentSize = 0;
  const zip = await saveZip({ ...options, includeDesktopCheckpoints, onProgress: sizes ? activity => {
    options.onProgress?.(activity);
    if (activity.percentage !== null) onOverallProgress(written + currentSize * activity.percentage / 100, total);
  } : options.onProgress });
  if (sizes) onOverallProgress(0, total);
  for (const set of unique.values()) {
    currentSize = sizes?.get(set) ?? 0;
    await zip.add(set);
    written += currentSize;
  }
  return zip.close();
}

export async function streamScummvmSaves(file, collect, options = {}) {
  const output = await file.createWritable();
  try {
    // Let ZIP finalization finish before committing the destination file.
    const writable = new WritableStream({ write: chunk => output.write(chunk) });
    const zip = await saveZip({ ...options, writable });
    await collect(zip.add);
    await zip.close();
    options.signal?.throwIfAborted();
    await output.close();
  } catch (error) {
    await output.abort().catch(() => {});
    throw error;
  }
}

function exportedDestination(folder, destinations) {
  const match = /^(.*)--(catalog-[a-z0-9-]+|version-[a-f0-9]{64}|edition-[a-f0-9]{64}|shared)$/.exec(folder);
  if (!match) return null;
  const [, title, id] = match;
  const destination = destinations.find((item) => identity(item) === id);
  if (destination) return { ...destination, ...(!destination.namespace && destination.key !== "shared" && { isolated: true }) };
  if (id.startsWith("catalog-")) {
    const family = id.slice(8);
    if (!editionKey("", family)) throw new Error("Unknown game edition in exported saves.");
    return { key: `catalog:${family}`, family, namespace: "", title, isolated: true };
  }
  if (id === "shared") return { key: "shared", family: "shared", namespace: "", title };
  const namespace = `version-${id.slice(id.indexOf("-") + 1)}`;
  return { key: namespace, namespace, title, ...(id.startsWith("edition-") && { fingerprint: id.slice(8) }) };
}

// Accept either a selection of ordinary saves or a ZIP. An explicit game is
// needed only when filenames cannot identify an edition safely.
export async function readSaveImport(inputs, destinations, destinationKey = "", { onOverallProgress } = {}) {
  const choice = destinations.find(({ key }) => key === destinationKey);
  const selected = choice && { ...choice, ...(!choice.namespace && choice.key !== "shared" && { isolated: true }) };
  const files = [], names = new Set(), backupSets = [];
  let total = 0, expanded = 0, entriesSeen = 0;
  const accountBytes = size => {
    expanded += size;
    if (!Number.isSafeInteger(expanded) || expanded > maxLibraryZipBytes) throw new Error("This collection exceeds 512 MiB when unpacked.");
  };
  function add(path, data, modifiedAt) {
    if (!safePath(path) || names.has(path.toLowerCase())) throw new Error("Invalid or duplicate save filename.");
    names.add(path.toLowerCase());
    if (ignored.test(path.split("/").at(-1)) || path.split("/").some((part) => part === "__MACOSX")) return;
    const [folder, copy, ...rest] = path.split("/");
    if (!data.length && !(rest.length && exportCopy.test(copy) && exportedDestination(folder, destinations))) {
      throw new Error("Choose nonempty save files.");
    }
    if (files.length >= maxLibraryFiles || (total += data.length) > maxLibraryZipBytes) {
      throw new Error("This collection contains too many save files or exceeds 512 MiB.");
    }
    files.push({ path, data, modifiedAt: Number.isFinite(modifiedAt) && modifiedAt >= 0 ? modifiedAt : 0 });
  }
  inputs = Array.from(inputs);
  const inputBytes = inputs.reduce((sum, file) => sum + file.size, 0);
  if (!inputs.length || inputs.length > maxSaveFiles || inputBytes > maxLibraryZipBytes) {
    throw new Error("Choose up to 4,096 files or ZIPs totaling 512 MiB or less.");
  }
  let readBytes = 0;
  onOverallProgress?.(0, inputBytes);
  for (const input of inputs) {
    const signature = new Uint8Array(await input.slice(0, 4).arrayBuffer());
    if (signature[0] === 0x50 && signature[1] === 0x4b && signature[2] === 3 && signature[3] === 4) {
      const backup = await withSaveZip(input, async (archiveEntries, read) => {
        const entries = [];
        for await (const entry of archiveEntries) {
          if (++entriesSeen > maxLibraryFiles * 2 || entry.encrypted || entry.symlink || !safePath(entry.filename.replace(/\/$/, ""))) {
            throw new Error("This ZIP contains unsupported entries.");
          }
          if (entry.uncompressedSize > maxSaveZipBytes) throw new Error("An individual save file exceeds 64 MiB.");
          accountBytes(entry.uncompressedSize);
          entries.push(entry);
        }
        let archiveBytes = 0;
        const readEntry = onOverallProgress ? async (entry, message) => {
          const bytes = await read(entry, message);
          archiveBytes += entry.compressedSize;
          onOverallProgress(readBytes + Math.min(archiveBytes, input.size), inputBytes);
          return bytes;
        } : read;
        // Cloud archives remain usable for deliberate recovery. Desktop exports
        // use native filenames and require no application manifest.
        if (entries.some(({ filename, directory }) => filename === "manifest.json" && !directory)) {
          return readBackupEntries(entries, readEntry, true);
        }
        for (const entry of entries) {
          if (entry.directory || entry.filename.startsWith(`${desktopCheckpoints}/`)) continue;
          add(entry.filename, await readEntry(entry, "A save file has an invalid size."), entry.lastModDate?.getTime() || 0);
        }
      });
      if (backup) backupSets.push(...backup.sets.filter(set => set.files.length).map(set => ({ ...set,
        ...(backup.manifest.cloud?.role === "recovery" && { recovery: true }),
      })));
    } else {
      if (input.size > maxSaveZipBytes) throw new Error("An individual save file exceeds 64 MiB.");
      accountBytes(input.size);
      add(input.name, new Uint8Array(await input.arrayBuffer()), input.lastModified || 0);
    }
    readBytes += input.size;
    onOverallProgress?.(readBytes, inputBytes);
  }
  if (!files.length && !backupSets.length) throw new Error("No save files were found.");
  const groups = new Map();
  for (const file of files) {
    const parts = file.path.split("/");
    const exported = parts.length >= 3 && exportCopy.test(parts[1])
      ? exportedDestination(parts[0], destinations) : null;
    const basename = parts.at(-1);
    const matches = destinations.filter((item) => item.key.startsWith("catalog:") && matchesLegacySave(item.family, basename));
    const destination = exported || selected || (matches.length === 1 ? { ...matches[0], isolated: true } : null);
    if (!destination) {
      const error = new Error("Choose the game these saves belong to.");
      error.kind = "choose-game";
      throw error;
    }
    const directory = parts.slice(0, -1).join("/");
    const groupKey = `${destination.key}:${exported ? parts.slice(0, 2).join("/") : directory}`;
    if (!groups.has(groupKey)) groups.set(groupKey, { destination, files: [], exported: Boolean(exported), recovery: Boolean(exported && parts[1].startsWith("recovery-")) });
    groups.get(groupKey).files.push({ ...file, path: exported ? parts.slice(2).join("/") : basename });
  }
  const sets = backupSets;
  for (const { recovery, exported, ...set } of groups.values()) {
    const paths = new Set();
    for (const { path } of set.files) {
      if (paths.has(path.toLowerCase())) throw new Error("Duplicate save filename for the same game.");
      paths.add(path.toLowerCase());
    }
    rejectOverlappingSavePaths(paths);
    if (!exported && set.destination.family === "sky" && !paths.has("sky-vm.sav")) throw new Error("Include SKY-VM.SAV together with the Beneath a Steel Sky save slots.");
    sets.push({ ...set, hash: await identifySet(set), ...(recovery && { recovery: true }) });
  }
  return sets.sort((a, b) => Number(Boolean(a.recovery)) - Number(Boolean(b.recovery)));
}
