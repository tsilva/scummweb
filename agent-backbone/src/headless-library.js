import { selectionFile } from '../../app/scummbench-library.mjs';
import { openAsBlob } from 'node:fs';
import { lstat, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, relative, sep } from 'node:path';
import { scanLocalGameArchive, readLocalGameArchive, maxLocalGameSize, localGameArchiveKind } from '../../app/local-game-archive.mjs';
import { gameFileFingerprint } from '../../app/local-game-matching.mjs';
import { isExcludedGameArchive } from '../../app/excluded-game-archives.mjs';
import { findBundledGame } from '../../app/bundled-game-matching.mjs';
import { getRecognizedGameLibrary } from '../../app/game-library.js';
import { getSourceGamePresentation } from '../../app/game-play-source.mjs';

const catalog = getRecognizedGameLibrary();
const indexName = '.scummbench-library.json';
const syncCache = '.scummbench-sync.json';
const format = 'scummweb-library-v1';
const maxBytes = 4 * 1024 * 1024;
const fingerprint = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

async function metadata(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > maxBytes) throw Error('Invalid library metadata');
  return JSON.parse(await readFile(path, 'utf8'));
}

async function index(root, file = indexName) {
  const data = await metadata(join(root, file)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!data) return [];
  if (data.format !== format || !Array.isArray(data.entries)) throw Error('Invalid library index');
  return data.entries;
}

// Paths come only from the operator's directory walk. Treat the saved index
// as untrusted too, including when re-opening an archive for replay.
async function locate(root, name) {
  if (typeof name !== 'string' || !/\.(zip|iso)$/i.test(name) || /[\\:\x00-\x1f]/.test(name) ||
      name.split('/').some(part => !part || part.startsWith('.'))) throw Error('Invalid archive name');
  const path = join(root, name);
  if (await realpath(path) !== path) throw Error('Linked archive');
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > maxLocalGameSize) throw Error('Unavailable archive');
  return { path, size: stat.size, modified: stat.mtimeMs };
}

async function inspect(path) {
  const file = await openAsBlob(path);
  const name = path.split(sep).at(-1);
  Object.defineProperty(file, 'name', { value: name });
  const archiveFiles = await scanLocalGameArchive(file);
  if (isExcludedGameArchive(name, archiveFiles)) throw Error('Unsupported archive');
  const hash = await gameFileFingerprint(localGameArchiveKind(file), archiveFiles);
  const game = findBundledGame({ archiveFiles }, catalog) ?? getSourceGamePresentation({ name }, catalog, catalog);
  return { file, hash, game };
}

async function* archives(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* archives(path);
    else if (entry.isFile() && /\.(zip|iso)$/i.test(entry.name)) yield path;
  }
}

async function readSelection(path) {
  const data = await metadata(path);
  if (data.format !== 'scummweb-selection-v1' || !Array.isArray(data.fingerprints) ||
      !data.fingerprints.every(fingerprint)) throw Error('Invalid selection');
  return new Set(data.fingerprints);
}

// A selected file may be on a disconnected drive. During repeated searches
// keep the other candidates' metadata in memory only, never their contents.
const inspected = new Map();
async function scan(root, selection, previous = [], automatic = false) {
  const entries = [], seen = new Set();
  const cached = new Map(previous.map(entry => [entry.name, entry]));
  let unreadable = 0;
  if (!selection || selection.size) for await (const path of archives(root)) {
    const name = relative(root, path).split(sep).join('/');
    try {
      const { size, modified } = await locate(root, name);
      let entry = cached.get(name) ?? (automatic && inspected.get(path));
      if (!entry || entry.size !== size || entry.modified !== modified || !fingerprint(entry.hash)) {
        const { hash, game } = await inspect(path);
        entry = { name, hash, size, modified, slug: game.slug };
        if (automatic) {
          inspected.set(path, entry);
          if (inspected.size > 4096) inspected.delete(inspected.keys().next().value);
        }
      }
      if (seen.has(entry.hash) || (selection && !selection.has(entry.hash))) continue;
      seen.add(entry.hash);
      entries.push(entry);
      if (automatic && seen.size === selection.size) break;
    } catch { unreadable++; }
  }
  return { entries, missing: selection ? selection.size - seen.size : 0, unreadable };
}

async function saveIndex(root, file, entries) {
  const bytes = JSON.stringify({ format, entries });
  if (Buffer.byteLength(bytes) > maxBytes) throw Error('Library index too large');
  const temp = join(root, file + '.' + randomUUID());
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    await rename(temp, join(root, file));
  } finally { await rm(temp, { force: true }); }
}

export async function indexLibrary(directory, selectionPath) {
  const root = await realpath(directory);
  await index(root); // Never replace an unrelated file or symlink.
  const selection = selectionPath === undefined ? undefined : await readSelection(selectionPath);
  const { entries, ...report } = await scan(root, selection);
  await saveIndex(root, indexName, entries);
  return report;
}

// The selection is authoritative, even when it is empty. The private cache
// only accelerates lookup. A removed fingerprint can never authorize a launch.
async function currentEntries(root, wanted) {
  const selected = await readSelection(join(root, selectionFile)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!selected) return index(root);
  if (!selected.size || (wanted && !selected.has(wanted))) return [];
  const previous = await index(root, syncCache);
  const matches = [];
  for (const entry of previous) {
    if (!selected.has(entry?.hash) || (wanted && entry.hash !== wanted)) continue;
    const stat = await locate(root, entry.name).catch(() => null);
    if (stat && stat.size === entry.size && stat.modified === entry.modified) {
      if (wanted) return [entry];
      matches.push(entry);
    }
  }
  if (matches.length === selected.size) return matches;
  const { entries } = await scan(root, selected, previous, true);
  if (JSON.stringify(entries) !== JSON.stringify(previous)) await saveIndex(root, syncCache, entries);
  return entries;
}

export async function listLibrary(directory) {
  const root = await realpath(directory);
  const result = [];
  for (const entry of await currentEntries(root)) {
    if (!fingerprint(entry?.hash)) continue;
    const stat = await locate(root, entry.name).catch(() => null);
    if (!stat || stat.size !== entry.size || stat.modified !== entry.modified) continue;
    const game = catalog.find(g => g.slug === entry.slug);
    result.push({ target: 'local-' + entry.hash, slug: game?.slug });
  }
  return result;
}

export async function openLibraryGame(directory, target) {
  const root = await realpath(directory);
  if (!/^local-[a-f0-9]{64}$/.test(target)) throw Error('Unknown local edition');
  const hashId = target.slice(6);
  const entry = (await currentEntries(root, hashId)).find(item => item?.hash === hashId);
  if (!entry) throw Error('Unknown local edition');
  const { path } = await locate(root, entry.name);
  const { file, hash, game } = await inspect(path);
  if (hash !== entry.hash || game.slug !== entry.slug) throw Error('Local edition changed');
  const entries = await readLocalGameArchive(file, { archiveLimit: maxLocalGameSize, expandedLimit: maxLocalGameSize });
  const files = [];
  for (const { path, data, blob } of entries) {
    files.push(['/local-game/' + path, data ?? new Uint8Array(await blob.arrayBuffer())]);
  }
  return { files, engine: game.engineId, slug: game.slug };
}
