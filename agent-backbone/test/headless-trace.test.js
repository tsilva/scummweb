import test from 'node:test';
import assert from 'node:assert/strict';
import { constants } from 'node:buffer';
import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';
import { headlessTrace, historyDigest } from '../../scripts/replay/headless-trace.mjs';
import { validate } from '../../scripts/replay/validate.mjs';

const identity = 'fixture';
const key = Int32Array.from([1, 32, 32, 0, 0, 0, 0, 0, 0, 0]);
const trace = input => ({ source: 'headless-v1', digest: 'a'.repeat(64), input, tick: 1,
  commands: [[1, 'key', 44, 1]], checks: [[1, 5, input.polls, input.reads, 5, 0, 0, 0, 0]] });

test('telemetry hash preserves separators and passes the single-string limit', () => {
  const short = historyDigest();
  const lines = ['', 'café', '⛵', ''];
  for (const line of lines) short.push(line);
  assert.equal(short.digest(), createHash('sha256').update(lines.join('\n')).digest('hex'));

  const long = historyDigest(), expected = createHash('sha256');
  const line = 'a'.repeat(1024 * 1024);
  const bytes = Buffer.from(line + '\n');
  const count = Math.floor(constants.MAX_STRING_LENGTH / line.length) + 1;
  for (let i = 0; i < count; i++) {
    long.push(line);
    expected.update(i === count - 1 ? bytes.subarray(0, -1) : bytes);
  }
  assert.equal(long.digest(), expected.digest('hex'));
});

test('over a million distinct timestamps preserve late input and durable prefixes', () => {
  function run(expected) {
    const recorder = headlessTrace(identity, expected);
    const saved = [];
    recorder.poll(new Int32Array(10));
    for (let i = 0; i <= 1000001; i++) {
      recorder.millis(i);
      if (i % 5000 === 0) saved.push(...recorder.checkpoint().blocks);
    }
    recorder.poll(key);
    recorder.millis(1000001);
    const input = recorder.snapshot();
    assert.equal(input.reads, 1000003);
    assert.equal(input.eventCount, 1);
    assert.equal(input.polls, 2);
    assert.ok(saved.length > 50);
    assert.deepEqual(saved, input.blocks.slice(0, -1));
    const [polls, clock, events] = JSON.parse(inflateSync(Buffer.from(input.blocks.at(-1), 'base64')));
    assert.equal(polls, 1);
    assert.deepEqual(clock.at(-1), [1000001, 2]);
    assert.deepEqual(events, [[1, ...key]]);
    return input;
  }
  const input = run();
  validate(trace(input), identity);
  assert.deepEqual(run(input), input);
  assert.throws(() => validate(trace({ ...input, blocks: input.blocks.slice(0, -1) }), identity));
  assert.throws(() => validate(trace({ ...input, blocks: [input.blocks[1], ...input.blocks] }), identity));
});

test('malformed, incomplete and divergent native data fail closed', () => {
  const recorder = headlessTrace(identity);
  recorder.poll(key);
  recorder.millis(5);
  const input = recorder.snapshot();
  const pack = value => deflateSync(JSON.stringify(value)).toString('base64');
  for (const change of [
    { identity: 'other' }, { error: 'clock limit' }, { blocks: [] }, { blocks: ['!'] },
    { blocks: [pack([1, [[5, 1]], [[1, 999, ...key.slice(1)]]])] },
    { blocks: [pack([1, [[5, 16384]], [[1, ...key]]])] },
    { blocks: [deflateSync(Buffer.alloc(2 * 1024 * 1024 + 1)).toString('base64')] }
  ]) assert.throws(() => validate(trace({ ...input, ...change }), identity));
  assert.throws(() => validate({ ...trace(input), commands: [] }, identity));
  assert.throws(() => validate({ ...trace(input), checks: [[1, 5, 2, 1, 5, 0, 0, 0, 0]] }, identity));
  const other = headlessTrace(identity, input);
  other.millis(4);
  other.poll(key);
  assert.throws(() => other.snapshot(), /mismatch/);
  const failed = headlessTrace(identity);
  failed.poll(Int32Array.from([23, ...key.slice(1)]));
  for (let i = 0; i < 16384; i++) failed.millis(i);
  assert.equal(failed.checkpoint().traceFailed, true);
  assert.throws(() => failed.snapshot(), /unsupported event/);
});
