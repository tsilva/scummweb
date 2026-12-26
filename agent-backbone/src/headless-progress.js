import { GameProgress } from '../../lib/game-progress/tracker.mjs';

// Keep native state, future rules and labels inside the engine worker.
// Report the first tick of each new high, including an observed zero.
export function storyTracker({ map, revision }) {
  const tracker = new GameProgress(map);
  const points = [];
  let previous, tick = 0;
  return {
    sample(host) {
      tick++;
      const identity = host.__scummwebEvaluationGame;
      const snapshot = host.__scummwebGameTelemetry;
      if (!identity || !snapshot || snapshot === previous || points.at(-1)?.progress === 100) return;
      previous = snapshot;
      tracker.acceptSnapshot(identity, snapshot);
      const report = tracker.report();
      if (report.state === 'tracked' && report.percent > (points.at(-1)?.progress ?? -1))
        points.push({ tick, progress: report.percent });
    },
    read() {
      if (points.length) return { game: map.game, revision, points: points.slice() };
    }
  };
}

export async function headlessProgress(game) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(game ?? '')) return;
  try {
    const { loadGameProgress } = await import('../../scripts/generate-game-progress.mjs');
    return storyTracker(await loadGameProgress(game));
  } catch (error) {
    // Diagnostic progress is optional. A missing map cannot block play.
    if (error.code !== 'ENOENT') console.warn('Story progress unavailable for', game);
  }
}
