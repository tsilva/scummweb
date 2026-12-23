import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedFrame } from '../src/headless-frame.js';
import { frameHistory } from '../src/headless-history.js';

function indexed() {
  const surface = indexedFrame();
  const paint = n => surface.upload(2, 0, 0, 0, 0, 256, 1, 6408, 5121, Buffer.alloc(1024, n));
  const strip = n => surface.upload(1, 0, 0, 0, 0, 320, 1, 6406, 5121, Buffer.alloc(320, n));
  surface.upload(1, 0, 0, 0, 0, 320, 200, 6406, 5121, Buffer.alloc(64000, 1));
  paint(22);
  return { surface, strip, paint };
}

test('rolling history samples virtual boundaries and preserves palettes, holds and dirty strips', () => {
  const history = frameHistory(2 * (64000 + 1024));
  const { surface, paint, strip } = indexed();
  const opening = surface.capture().png;
  history.sample(0, surface);
  history.sample(125, surface);
  paint(5);
  history.sample(240, surface);
  history.sample(270, surface);
  const fade = surface.capture().png;
  assert.notDeepEqual(fade, opening);
  assert.deepEqual(history.read([0, 124, 269, 270]), [
    { ms: 0, png: opening }, { ms: 0, png: opening }, { ms: 125, png: opening }, { ms: 270, png: fade }
  ]);
  strip(88);
  history.sample(500, surface);
  assert.deepEqual(history.bounds(), { earliest_ms: 270, now_ms: 500, fps: 8 });
  assert.throws(() => history.read([269]));
  assert.throws(() => history.read([501]));
  assert.deepEqual(history.read([499, 500]), [{ ms: 270, png: fade }, { ms: 500, png: surface.capture().png }]);
});

test('history wraps repeatedly, preserves the left edge and stays independent of PNG capture', () => {
  const { surface, strip } = indexed();
  const history = frameHistory();
  let first;
  for (let i = 0; i <= 1050; i++) {
    strip(i % 256);
    if (i === 570) first = surface.capture().png;
    history.sample(i * 125, { raw: surface.raw });
  }
  history.sample(131260, surface);
  assert.deepEqual(history.bounds(), { earliest_ms: 71260, now_ms: 131260, fps: 8 });
  assert.throws(() => history.read([71259]));
  assert.deepEqual(history.read([71260, 131260]).map(s => s.png), [first, surface.capture().png]);
});

test('true color surfaces use the same byte budget and preserve prior RGB rows', () => {
  const surface = indexedFrame(), history = frameHistory(2 * 100 * 481);
  const draw = n => surface.upload(1, 0, 0, 0, 0, 160, 100, 6408, 5121, Buffer.alloc(64000, n));
  draw(1);
  history.sample(0, surface);
  draw(2);
  const second = surface.capture().png;
  history.sample(125, surface);
  draw(3);
  history.sample(250, surface);
  assert.equal(history.bounds().earliest_ms, 125);
  assert.deepEqual(history.read([125])[0].png, second);
});
