import assert from "node:assert/strict";
import test from "node:test";
import { estimatingSaveProgress, formatSaveTimeRemaining, trackSaveOperation } from "../app/save-backups/operation-progress.mjs";

test("overall progress waits for a meaningful sample and stays below 100 until completion", () => {
  const events = [];
  let time = 0;
  const progress = trackSaveOperation(event => events.push(event), () => time);
  assert.equal(progress.current, estimatingSaveProgress);
  progress.update(0, 0);
  assert.deepEqual(events, []);
  progress.update(0, 20);
  progress.update(1, 20);
  assert.deepEqual(progress.current, { percentage: 5, remainingSeconds: null });
  time = 5000;
  progress.update(5, 20);
  assert.deepEqual(progress.current, { percentage: 25, remainingSeconds: 15 });
  progress.update(2, 20);
  assert.equal(progress.current.percentage, 25);
  progress.update(20, 20);
  assert.deepEqual(progress.current, { percentage: 99, remainingSeconds: null });
  progress.finish();
  progress.update(21, 21);
  assert.deepEqual(progress.current, { percentage: 100, remainingSeconds: null });
  assert.equal(formatSaveTimeRemaining(null), "");
  assert.equal(formatSaveTimeRemaining(5), "A few seconds left");
  assert.equal(formatSaveTimeRemaining(15), "About 15 sec left");
  assert.equal(formatSaveTimeRemaining(120), "About 2 min left");
});
