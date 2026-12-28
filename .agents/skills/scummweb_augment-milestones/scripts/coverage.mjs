import { readdir } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { GameProgress } from '../../../../lib/game-progress/tracker.mjs';
import { loadGameProgress } from '../../../../scripts/generate-game-progress.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true, options: { ids: { type: 'boolean' } },
});
const directory = new URL('../../../../data/game-internals/', import.meta.url);
const games = positionals.length ? [...new Set(positionals)] :
  (await readdir(directory)).filter(name => name.endsWith('.yaml')).map(name => name.slice(0, -5)).sort();

const totals = { games: games.length, scored: 0, endings: 0, observations: 0 };
for (const game of games) {
  const { map, revision } = await loadGameProgress(game);
  const { counted, ending } = new GameProgress(map);
  const scored = map.milestones.map(m => m.id);
  const observations = (map.observations ?? []).map(m => m.id);
  if (scored.length !== counted.size || scored.some(id => !counted.has(id))) {
    throw new Error(`${game}: scoring coverage differs from the published milestones. Run the catalog audit.`);
  }
  totals.scored += counted.size;
  totals.endings += Number(ending !== null);
  totals.observations += observations.length;
  console.log(JSON.stringify({ game, engine: map.engine_id, scored: counted.size, ending,
    observations: observations.length, ...(values.ids && { revision, scoredIds: scored, observationIds: observations }) }));
}
console.log(JSON.stringify(totals));
