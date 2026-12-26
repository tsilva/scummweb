import test from 'node:test';
import assert from 'node:assert/strict';
import { headlessProgress, storyTracker } from '../src/headless-progress.js';

const map = {
  game: 'synthetic', engine_id: 'test', telemetry: 'snapshot',
  edition: { game_id: 'sample', index_md5: 'a'.repeat(32) },
  completion_milestone: 'win',
  milestones: [
    { id: 'start', label: 'Private label', when: { bank: 'flags', index: 0, equals: true } },
    { id: 'win', label: 'Private ending', when: { bank: 'flags', index: 1, equals: true } }
  ]
};
test('live native progress requires the right edition and counts new highs at the original ticks', () => {
  const revision = 'a'.repeat(64);
  const tracker = storyTracker({ map, revision });
  const host = { __scummwebEvaluationGame: { engine_id: 'test', ...map.edition, index_md5: 'wrong' } };
  const sample = flags => {
    host.__scummwebGameTelemetry = { banks: { flags } };
    tracker.sample(host);
  };
  sample([true, true]);
  assert.equal(tracker.read(), undefined);
  host.__scummwebEvaluationGame.index_md5 = map.edition.index_md5;
  sample([false]);
  assert.equal(tracker.read(), undefined);
  sample([false, false]);
  const opening = tracker.read();
  tracker.sample(host);
  sample([true, false]);
  sample([false, false]);
  sample([false, true]);
  sample([false, false]);
  assert.deepEqual(opening.points, [{ tick: 3, progress: 0 }]);
  assert.deepEqual(tracker.read(), { game: map.game, revision, points: [
    { tick: 3, progress: 0 }, { tick: 5, progress: 50 }, { tick: 7, progress: 100 }
  ] });
});

test('missing or unsafe map names leave progress unavailable', async () => {
  for (const slug of [null, '../sky', '', 'missing-synthetic-map']) assert.equal(await headlessProgress(slug), undefined);
});
