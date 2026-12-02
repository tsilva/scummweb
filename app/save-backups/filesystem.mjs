// BrowserFS 2's inode format. Publish a changed tree by swapping only
// the root inode, so quota failures cannot leave half an imported save set.
import { editionDirectory, matchesLegacySave, readSaveTree, saveDirectory } from "../../web-shell/save-editions.mjs";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const directoryNode = () => ({ children: new Map(), mode: 0x41ff, modifiedAt: Date.now() });

function getNode(root, parts) {
  return parts.reduce((node, part) => node?.children?.get(part), root);
}

export function encodeBytes(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

export function decodeBytes(value) {
  return Uint8Array.from(atob(value), (byte) => byte.charCodeAt(0));
}

export function safePath(path) {
  return typeof path === "string" && path.length <= 512 && !/[\\\x00-\x1f\x7f]/.test(path)
    && path.split("/").length <= 24
    && path.split("/").every((part) => part && ![".", "..", "__proto__", "constructor", "prototype", "hasOwnProperty"].includes(part) && !part.includes(":"));
}

export function rejectOverlappingSavePaths(paths) {
  for (const path of paths) {
    const parts = path.split("/");
    if (parts.slice(0, -1).some((_, index) => paths.has(parts.slice(0, index + 1).join("/")))) {
      throw new Error("A save filename overlaps a folder.");
    }
  }
}

export function captureFilesystem(storage, skipEditionContents = false) {
  const values = new Map();
  const seen = new Set();
  const raw = key => storage.getBytes ? storage.getBytes(key) ?? null : storage.getItem(key);
  function value(key) {
    const data = raw(key);
    if (data === null) throw new Error("Browser save storage is incomplete. Export your existing data before repairing it.");
    values.set(key, data);
    return typeof data === "string" ? decodeBytes(data) : data;
  }
  function read(key, depth = 0, name = "") {
    if (depth > 32 || seen.has(key) || seen.size > 20000) throw new Error("Browser save storage contains an invalid directory.");
    seen.add(key);
    const bytes = value(key);
    if (bytes.length <= 30) throw new Error("Browser save storage contains an invalid file.");
    const meta = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const mode = meta.getUint16(4, true);
    const dataKey = decoder.decode(bytes.subarray(30));
    const data = value(dataKey);
    const node = { key, dataKey, mode, modifiedAt: meta.getFloat64(14, true) };
    if ((mode & 0xf000) === 0x4000) {
      node.children = new Map();
      for (const [childName, child] of Object.entries(JSON.parse(decoder.decode(data)))) {
        if (!safePath(childName) || childName.includes("/")) throw new Error("Browser save storage contains an invalid name.");
        // Running editions have independent roots. A new edition must never
        // read or rewrite another edition's inodes while it is saving.
        node.children.set(childName, skipEditionContents && depth === 1 && name === editionDirectory
          ? { key: child } : read(child, depth + 1, childName));
      }
    } else if ((mode & 0xf000) === 0x8000) {
      if (data.length !== meta.getUint32(0, true)) throw new Error("Browser save storage contains an incomplete file.");
      node.data = data;
    } else throw new Error("Unsupported file type in browser save storage.");
    return node;
  }
  const rootValue = raw("/");
  const root = rootValue === null ? { children: new Map(), mode: 0x41ff } : read("/");
  values.set("/", rootValue);
  const revision = storage.revision ?? JSON.stringify([...values].sort(([a], [b]) => a.localeCompare(b)));
  function saveFiles(home, namespace) {
    const files = [];
    function walk(node, prefix = "") {
      for (const [name, child] of node?.children || []) {
        const path = prefix + name;
        if (child.children) walk(child, path + "/");
        else files.push({ path, data: child.data, modifiedAt: child.modifiedAt });
      }
    }
    walk(getNode(home, namespace ? [...saveDirectory, namespace] : saveDirectory));
    return files;
  }
  const editions = new Map();
  if (!skipEditionContents) {
    for (const [key, edition] of getNode(root, [editionDirectory])?.children || []) {
      editions.set(key, saveFiles(edition, /^version-[a-f0-9]{64}$/.test(key) ? key : ""));
    }
  }
  return { root, files: skipEditionContents ? [] : saveFiles(root), editions, values, revision };
}

function editFilesystem(storage, snapshot, initialConfig, edit, skipEditionContents = false, validateOnly = false) {
  const { root } = snapshot;
  const dirty = new Set([root]);
  function descend(node, parts) {
    dirty.add(node);
    for (const part of parts) {
      let child = node.children.get(part);
      if (!child) node.children.set(part, child = directoryNode());
      if (!child.children) throw new Error("A file blocks the save directory.");
      dirty.add(child);
      node = child;
    }
    return node;
  }
  if (!root.key) {
    if (!initialConfig) throw new Error("Could not initialize save storage. Try again when online.");
    root.children.set("scummvm.ini", { data: encoder.encode(initialConfig), mode: 0x81b6, modifiedAt: Date.now() });
  }
  edit(root, descend);
  const staged = [];
  const now = Date.now();
  let nodeCount = 0;
  function validateTree(node, depth = 0) {
    if (++nodeCount > 20000 || depth > 32) throw new Error("This backup would create too many save directories.");
    for (const child of node.children?.values() || []) validateTree(child, depth + 1);
  }
  validateTree(snapshot.root);
  if (validateOnly) return;
  function put(key, value) {
    staged.push(key);
    if (storage.setValue) storage.setValue(key, value);
    else storage.setItem(key, encodeBytes(value));
  }
  function persist(node, isRoot = false) {
    if (node.key && !dirty.has(node)) return node.key;
    const key = isRoot ? "/" : crypto.randomUUID();
    const dataKey = crypto.randomUUID();
    const data = node.children ? encoder.encode(JSON.stringify(Object.fromEntries(
      [...node.children].map(([name, child]) => [name, persist(child)])
    ))) : node.data;
    put(dataKey, data);
    const inode = new Uint8Array(30 + dataKey.length);
    const view = new DataView(inode.buffer);
    view.setUint32(0, node.children ? 4096 : data.length, true);
    view.setUint16(4, node.mode, true);
    view.setFloat64(6, now, true);
    view.setFloat64(14, Number.isFinite(node.modifiedAt) ? node.modifiedAt : now, true);
    view.setFloat64(22, now, true);
    inode.set(encoder.encode(dataKey), 30);
    if (isRoot) return inode;
    put(key, inode);
    return key;
  }
  try {
    const rootInode = persist(snapshot.root, true);
    for (const [key, oldValue] of snapshot.values) {
      const current = storage.getBytes ? storage.getBytes(key) ?? null : storage.getItem(key);
      if (current !== oldValue) throw new Error("Saves changed during import. Close other games and retry.");
    }
    // Every new data block is durable before the only visible pointer changes.
    if (storage.setValue) storage.setValue("/", rootInode);
    else storage.setItem("/", encodeBytes(rootInode));
  } catch (error) {
    for (const key of staged) storage.removeItem(key);
    if (error.name === "QuotaExceededError") {
      throw new Error("Not enough browser storage to restore safely. Your current saves are unchanged.", { cause: error });
    }
    throw error;
  }
  // Remove only nodes made unreachable by this root swap, never other app data.
  if (skipEditionContents) {
    // The new edition reuses the moved file blocks. Only rewritten directory
    // metadata is unreachable, and other running editions were never read.
    for (const node of dirty) {
      if (node.key && node.key !== "/") storage.removeItem(node.key);
      if (node.dataKey) storage.removeItem(node.dataKey);
    }
    return;
  }
  const retained = captureFilesystem(storage).values;
  for (const key of snapshot.values.keys()) if (!retained.has(key)) storage.removeItem(key);
}

function addEdition(root, descend, edition) {
  const home = descend(root, [editionDirectory, edition]);
  if (!home.children.has("scummvm.ini")) {
    const config = root.children.get("scummvm.ini");
    if (!config?.data) throw new Error("Could not read the existing ScummVM configuration.");
    home.children.set("scummvm.ini", { data: config.data, mode: config.mode, modifiedAt: config.modifiedAt });
  }
  return home;
}

export function initializeSaveEdition(storage, edition, initialConfig) {
  const current = readSaveTree(storage, edition).editionRoot;
  if (current) return current;
  const namespace = edition.startsWith("version-") ? edition : "";
  const target = edition.slice("catalog-".length);
  const indexed = new Set();
  if (!namespace) {
    try {
      const index = JSON.parse(storage.getItem(`scummweb.continue.v1:catalog:${target}`));
      for (const { name } of index?.saves || []) indexed.add(name.toLowerCase());
      for (const name of index?.pending || []) indexed.add(name.toLowerCase());
    } catch { /* Filenames still identify saves when the old index is missing. */ }
  }
  editFilesystem(storage, captureFilesystem(storage, true), initialConfig, (root, descend) => {
    const home = addEdition(root, descend, edition);
    const source = getNode(root, saveDirectory);
    if (!source) return;
    const legacy = descend(root, saveDirectory);
    const saves = descend(home, saveDirectory);
    for (const [name, file] of legacy.children) {
      if (namespace ? name !== namespace : !matchesLegacySave(target, name, indexed)) continue;
      saves.children.set(name, file);
      legacy.children.delete(name);
    }
  }, true);
  return readSaveTree(storage, edition).editionRoot;
}

export function initializeSaveRoot(storage, initialConfig) {
  if (storage.getItem("/") === null) editFilesystem(storage, captureFilesystem(storage, true), initialConfig, () => {}, true);
}

export function replaceEmptySaveFile(storage, { edition, namespace, path, replacement, revision }) {
  const snapshot = captureFilesystem(storage);
  if (snapshot.revision !== revision) throw new Error("Saves changed while recovering the interrupted write.");
  if (!safePath(path) || path.includes("/")) throw new Error("Invalid save filename.");
  const saveParts = namespace ? [...saveDirectory, namespace] : saveDirectory;
  const locations = edition ? [[editionDirectory, edition, ...saveParts], saveParts] : [saveParts];
  const matching = locations.filter(parts => getNode(snapshot.root, [...parts, path])?.data?.length === 0);
  if (matching.length !== 1) return false;
  editFilesystem(storage, snapshot, undefined, (root, descend) => {
    const directory = descend(root, matching[0]);
    if (replacement) directory.children.set(path, { data: replacement.data, modifiedAt: replacement.modifiedAt, mode: 0x81b6 });
    else directory.children.delete(path);
  });
  return true;
}

export function restoreSaveGroups(storage, updates, expectedRevision, initialConfig, validateOnly = false) {
  const snapshot = captureFilesystem(storage);
  if (snapshot.revision !== expectedRevision) throw new Error("Saves changed after the review opened. Review the backup again.");
  if (!updates.length) return;
  editFilesystem(storage, snapshot, initialConfig, (root, descend) => {
    for (const { edition, namespace, matches, files } of updates) {
      if (namespace && !/^version-[a-f0-9]{64}$/.test(namespace)) throw new Error("Invalid save destination.");
      const home = edition ? addEdition(root, descend, edition) : root;
      if (edition && getNode(root, saveDirectory)) {
        const legacy = descend(root, saveDirectory);
        for (const name of legacy.children.keys()) {
          if (namespace ? name === namespace : matches(name)) legacy.children.delete(name);
        }
      }
      const target = descend(home, namespace ? [...saveDirectory, namespace] : saveDirectory);
      const previous = { children: new Map(target.children) };
      for (const name of target.children.keys()) if (edition || namespace || matches(name)) target.children.delete(name);
      for (const file of files) {
        if (!safePath(file.path)) throw new Error("Invalid save filename.");
        const parts = file.path.split("/");
        const existing = getNode(previous, parts);
        const reusable = existing?.data?.length === file.data.length && existing.modifiedAt === file.modifiedAt
          && (existing.mode & 0o200) && existing.data.every((byte, index) => byte === file.data[index]);
        const parent = descend(target, parts.slice(0, -1));
        parent.children.set(parts.at(-1), reusable ? existing : { data: file.data, mode: 0x81b6, modifiedAt: file.modifiedAt });
      }
    }
  }, false, validateOnly);
}
