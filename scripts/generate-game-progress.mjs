import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileGameProgress } from '../lib/game-progress/compile.mjs';

const mapsDir = new URL('../data/game-internals/', import.meta.url);
const trackerFile = new URL('../lib/game-progress/tracker.mjs', import.meta.url);

// Both the browser bundle and headless workers use the same compiled map
// and revision. Never accept a path supplied by a recording.
export async function loadGameProgress(game, tracker) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(game)) throw Error('Invalid game slug');
  const map = compileGameProgress(game, await readFile(new URL(game + '.yaml', mapsDir), 'utf8'));
  const revision = createHash('sha256').update(tracker ?? await readFile(trackerFile, 'utf8'))
    .update(JSON.stringify(map)).digest('hex');
  return { map, revision };
}

export async function generateGameProgress(outputDir) {
  const tracker = await readFile(trackerFile, 'utf8');
  const games = {};
  const maps = {};
  for (const file of (await readdir(mapsDir)).sort()) {
    if (!file.endsWith('.yaml')) continue;
    const game = file.slice(0, -5);
    const { map, revision } = await loadGameProgress(game, tracker);
    games[game] = { revision, telemetry: map.telemetry, edition_specific: Boolean(map.edition) };
    maps[game] = { revision, map };
  }
  const module = `${tracker}
const maps = ${JSON.stringify(maps)};

export function createTracker(game, revision) {
  const entry = Object.hasOwn(maps, game) && maps[game];
  if (!entry || entry.revision !== revision) throw new Error('ScummWEB story progress map revision is unavailable');
  return new GameProgress(entry.map);
}
`;
  await mkdir(outputDir, { recursive: true });
  await writeFile(path.join(outputDir, 'v1.mjs'), module);
  await writeFile(path.join(outputDir, 'index.json'), JSON.stringify({ schema_version: 1, games }) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await generateGameProgress(fileURLToPath(new URL('../public/game-progress/', import.meta.url)));
}
