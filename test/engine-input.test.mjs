import { test } from "node:test";
import assert from "node:assert/strict";
import { createEngineInput } from "../web-shell/engine-input.mjs";

import { validate } from "../scripts/replay/validate.mjs";

const identity = "fixture-v1";
const empty = () => new Int32Array(10);
const key = [1, 32, 32, 0, 0, 0, 0, 0, 0, 0];
const move = [3, 0, 0, 0, 0, 50, 30, -20, 1, 0];

function record() {
  const recorder = createEngineInput({ identity });
  for (const packet of [empty(), key, empty(), move]) {
    const view = Int32Array.from(packet);
    assert.equal(recorder.poll(view), false);
    assert.deepEqual([...view], [...packet]);
    view.fill(99);
  }
  for (const ms of [0, 5, 5]) assert.equal(recorder.millis(ms), ms);
  return recorder.snapshot();
}

test("sparse mapped inputs preserve empty polls and repeated clock reads", () => {
  const trace = record();
  assert.deepEqual(trace.events, [[2, ...key], [4, ...move]]);
  assert.deepEqual(trace.clock, [[0, 1], [5, 2]]);
  const r = createEngineInput({ identity, replay: trace });
  const packet = Int32Array.from(move);
  assert.equal(r.poll(packet), true);
  assert.deepEqual(packet, empty());
  assert.equal(r.poll(packet), true);
  assert.deepEqual([...packet], key);
  assert.equal(r.poll(empty()), false);
  assert.equal(r.poll(packet), true);
  assert.deepEqual([...packet], move);
  assert.throws(r.verify, /Incomplete/);
  assert.deepEqual([r.millis(4), r.millis(6), r.millis(7)], [0, 5, 5]);
  r.verify();
  assert.throws(r.millis, /beyond/);
  assert.throws(() => r.poll(empty()), /beyond/);
});

test("incompatible, malformed and ambiguous traces fail closed", () => {
  for (const fields of [
    { identity: "other-game" }, { version: 2 }, { error: "unsupported" },
    { polls: 1 }, { clock: [[0, 0]] }, { clock: [[5, 1], [4, 1]] },
    { events: [[1, ...key], [1, ...move]] }, { events: [[0, ...key]] },
    { events: [[1, 10, ...key.slice(1)]] }, { events: [[1, ...move.slice(0, 9)]] },
    { events: [[1, ...move.slice(0, 5), 50000, ...move.slice(6)]] }
  ]) assert.throws(() => createEngineInput({ identity, replay: { ...record(), ...fields } }));
  const r = createEngineInput({ identity, replay: record() });
  r.poll(empty());
  assert.throws(() => r.poll(Int32Array.from([11, ...key.slice(1)])), /System event/);
});

test("recording unsupported inputs or backwards time never interrupts live play", () => {
  const r = createEngineInput({ identity });
  assert.equal(r.poll(Int32Array.from([23, ...key.slice(1)])), false);
  assert.match(r.snapshot().error, /unsupported event/);
  const c = createEngineInput({ identity });
  c.millis(2);
  assert.equal(c.millis(1), 1);
  assert.match(c.snapshot().error, /invalid clock/);
});


test("a headless trial may end before any input while retaining its complete clock and checkpoints", () => {
  const trace = { source: "headless-v1", digest: "a".repeat(64), input: { ...record(), events: [] },
    tick: 1, commands: [], checks: [[1, 5, 4, 3, 5, 0, 0, 0, 0]] };
  validate(trace, identity);
  validate({ ...trace, input: { ...trace.input, events: [[1, ...move]] } }, identity);
  for (const change of [
    { source: undefined }, { commands: [[1, "key", 44, 1]] }, { input: record() },
    { input: { ...trace.input, events: [[1, 4, ...move.slice(1)]] } },
    { input: { ...trace.input, clock: [] } }, { checks: [] }
  ]) assert.throws(() => validate({ ...trace, ...change }, identity));
});

test("the SDL verifier rejects malformed drive commands before invoking Wasm", () => {
  const valid = {
    digest: "a".repeat(64), input: record(), tick: 1,
    commands: [[1, "key", 44, 1], [1, "move", 104, 35], [3, "button", 1, 0]],
    checks: [[1, 5, 4, 3, 5, 0, 0, 0, 0]],
    display: { width: 1440, height: 900, innerWidth: 1300, innerHeight: 830,
      cssWidth: 640, cssHeight: 480, ratio: 2 }
  };
  validate(valid, identity);
  for (const change of [
    { tick: 2 }, { checks: [[1, 2]] }, { display: { ...valid.display, ratio: -1 } },
    { commands: [] }, { commands: [[3, "move", -1, 0]] },
    { commands: [[1, "key", 600, 1]] }, { commands: [[1, "button", 0, 1]] },
    { commands: [[2, "key", 4, 1], [1, "key", 4, 0]] },
    { commands: [[1, "quit", 1, 0]] }, { digest: "" }
  ]) assert.throws(() => validate({ ...valid, ...change }, identity));
});
