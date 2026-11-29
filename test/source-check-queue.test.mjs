import assert from "node:assert/strict";
import test from "node:test";
import { createSourceCheckQueue } from "../app/home-shell/source-check-queue.mjs";

test("restoring a large library caps concurrent file checks and coalesces focus refreshes", async () => {
  const sources = Array.from({ length: 259 }, (_, index) => ({ index }));
  const started = [];
  const outstanding = new Map();
  let maximum = 0;
  const queue = createSourceCheckQueue(source => {
    started.push(source);
    const check = Promise.withResolvers();
    outstanding.set(source, check);
    maximum = Math.max(maximum, outstanding.size);
    return check.promise;
  }, () => true);

  queue.refresh(sources);
  assert.deepEqual(started, sources.slice(0, 4));
  queue.refresh(sources);
  for (const source of sources) {
    const check = outstanding.get(source);
    assert.ok(check, `source ${source.index} was checked in order`);
    outstanding.delete(source);
    check.resolve();
    await new Promise(setImmediate);
  }
  assert.equal(maximum, 4);
  assert.deepEqual(started, sources);
});

test("closing or removing queued files stops reads that have yet to start", async () => {
  const firstBatch = Promise.withResolvers();
  const sources = Array.from({ length: 8 }, () => ({}));
  const started = [];
  let visible = false;
  const queue = createSourceCheckQueue(source => {
    started.push(source);
    return firstBatch.promise;
  }, () => visible);

  queue.refresh(sources);
  assert.equal(started.length, 0);
  queue.remove(sources[0]);
  visible = true;
  queue.resume();
  assert.deepEqual(started, sources.slice(1, 5));
  queue.stop();
  firstBatch.resolve();
  await new Promise(setImmediate);
  assert.deepEqual(started, sources.slice(1, 5));
});
