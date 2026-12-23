import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { indexedFrame, sampleFrames } from '../src/headless-frame.js';
import { checkpointAtYields, scheduleActions, stepPreviews } from '../src/headless-control.js';

test('indexed frames retain dirty strips and fade colors independently of cursor palettes', () => {
  const frame = indexedFrame();
  assert.throws(() => frame.capture(), /No indexed frame/);
  const texture = {}, palette = {};
  const upload = (y, h, color) => frame.upload(texture, 0, 0, 0, y, 320, h, 6406, 5121, Buffer.alloc(320 * h, color));
  const paint = (id, color) => frame.upload(id, 0, 0, 0, 0, 256, 1, 6408, 5121, Buffer.alloc(1024, color));
  upload(0, 200, 1);
  paint(palette, 128);
  const original = frame.capture().png;
  paint({}, 0);
  assert.deepEqual(frame.capture().png, original);
  paint(palette, 42);
  assert.notDeepEqual(frame.capture().png, original);
  upload(16, 2, 7);
  const { png } = frame.capture();
  assert.equal(png[png.indexOf('PLTE') + 4], 42);
  const offset = png.indexOf('IDAT');
  const rows = inflateSync(png.subarray(offset + 4, offset + 4 + png.readUInt32BE(offset - 4)));
  assert.equal(rows[16 * 321 - 1], 1);
  assert.equal(rows[16 * 321 + 1], 7);
  assert.equal(rows[18 * 321 + 1], 1);
});

test('native coordinates, right-click, wait and key-up form a timed sequence', () => {
  const frame = { width: 320, height: 200 }, canvas = { width: 1280, height: 960 };
  const batch = scheduleActions([{ type: 'click', button: 'right', x: 100, y: 100 },
    { type: 'wait', ms: 500 }, { type: 'key', key: 'a' }], frame, canvas, 2);
  assert.deepEqual(batch.queue.map(item => [item.ms, ...item.input]), [
    [0, 'move', 200, 240], [16, 'button', 3, 1], [96, 'button', 3, 0],
    [646, 'key', 4, 1], [726, 'key', 4, 0]
  ]);
  assert.equal(batch.ms, 776);
  assert.throws(() => scheduleActions([{ type: 'key', key: 'Control' }], frame, canvas, 2));
  assert.throws(() => scheduleActions([{ type: 'load' }], frame, canvas, 2));
});

test('a cutscene waiting for input checkpoints only after a native tick and 250ms of silence', () => {
  let now = 0, ticks = 0, callbacks = 0;
  const host = { performance: { now: () => now }, __scummwebAgentBoundary(done) {
    if (done) ticks++;
    return ticks === 4 ? -1 : 0;
  } };
  const M = { schedule(fn, delay) { now += delay; fn(); } };
  checkpointAtYields(M, host);
  const advance = ms => M.schedule(() => callbacks++, ms);
  advance(1000);
  assert.equal(ticks, 0);
  host.__scummwebAgentFrameBoundary(true);
  advance(240);
  host.__scummwebAgentBoundary(true);
  advance(249);
  assert.equal(ticks, 2);
  advance(1);
  assert.equal(ticks, 3);
  advance(250);
  assert.equal(ticks, 4);
  assert.equal(callbacks, 4);
});

test('video sampling holds frames over gaps and includes the final observation', () => {
  const values = [];
  const sample = sampleFrames(125, frame => values.push(frame));
  const frame = png => ({ capture: () => ({ png }) });
  sample(0, indexedFrame(), false);
  sample(150, frame('first'), false);
  sample(175, frame('skip'), false);
  sample(510, frame('second'), false);
  sample(530, frame('last'), true);
  assert.deepEqual(values, ['first', 'first', 'first', 'first', 'second', 'last']);
});

test('spectator previews are bounded, skip missing surfaces and never replace the final observation', () => {
  const sent = [];
  let captures = 0;
  const surface = { capture() {
    if (!captures++) throw Error('Unavailable');
    return { png: captures };
  } };
  const publish = stepPreviews(7000, surface, { postMessage: row => sent.push(row.preview) });
  for (let ms = 0; ms <= 7000; ms += 10) publish(ms);
  assert.equal(captures, 6);
  assert.deepEqual(sent, [2, 3, 4, 5, 6]);
  const short = stepPreviews(125, surface, { postMessage: () => assert.fail() });
  short(120);
  short(125);
  assert.equal(captures, 6);
});

test('continuous native replay digests bind input timing, polls and telemetry across freezes', async () => {
  const { replayWitness } = await import('../src/replay-witness.js');
  const run = (clock = 9, event = 1, value = 3) => {
    const witness = replayWitness('fixture');
    witness.step([]);
    witness.step([['button', 1, 1]]);
    witness.clock(clock);
    witness.clock(9);
    const packet = new Int32Array([event, 1, 2]);
    witness.poll(packet);
    packet.fill(0);
    witness.tick({ performance: { now: () => 10 }, __scummwebGameTelemetry: { value } });
    const first = witness.freeze();
    witness.step([['button', 1, 0]]);
    return [first, witness.freeze()];
  };
  const baseline = run();
  assert.deepEqual(run(), baseline);
  assert.deepEqual(baseline.map(point => point.commands), [[[2, 'button', 1, 1]], [[3, 'button', 1, 0]]]);
  for (const other of [run(8), run(9, 2), run(9, 1, 4)]) {
    assert.notEqual(other[0].digest, baseline[0].digest);
    assert.notEqual(other[1].digest, baseline[1].digest);
  }
});
