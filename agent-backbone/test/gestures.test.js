import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import catalog from '../../scummvm-shell/games.json' with { type: 'json' };
import { getDungeonWalkLayout, getMobileControlMode } from '../../app/game-player/mobile-controls.mjs';
import { inputProfile, orderedKeyboard, planGestures, shiftedAscii, validScanCode } from '../src/gestures.js';
import { indexedFrame } from '../src/headless-frame.js';
import { scheduleActions } from '../src/headless-control.js';

const size = { width: 320, height: 200 };
const click = (mode, x = 10, y = 11) => ({ type: 'click', mode, x, y });
const key = (...keys) => ({ type: 'key', keys });
const plan = (actions, target = 'sky', menu) => planGestures(target, actions, size, menu);
function verify(plan) {
  const held = new Set();
  let last = 0;
  for (const { ms, input: [kind, code, down] } of plan.queue) {
    assert(ms >= last && ms <= plan.ms);
    last = ms;
    if (kind === 'move') continue;
    if (kind === 'key') assert(validScanCode(code));
    if (down) {
      assert(!held.has(kind + code));
      held.add(kind + code);
    } else assert(held.delete(kind + code));
  }
  assert.equal(held.size, 0);
}

test('every bundled edition supports the seven gestures and its static bindings', () => {
  const targets = new Set();
  for (const game of catalog.games) {
    const { target } = game;
    assert(!targets.has(target));
    targets.add(target);
    const { version, controls, menu } = inputProfile(target);
    assert.equal(version, 2);
    if (getMobileControlMode(game) !== 'mouse' || getDungeonWalkLayout(game))
      assert(controls.length > 0, target);
    const steps = [{ type: 'move', x: 0, y: 0 }, click('left'), click('long'), click('double'),
      { type: 'drag', button: 'middle', from_x: 0, from_y: 0, x: 319, y: 199 },
      key('ArrowUp', 'Shift'), { type: 'keyboard', text: 'Hi!?\n' }, { type: 'wait', ms: 1 },
      { type: 'screenshot' }, ...controls.map(name => key('@' + name))];
    if (menu) steps.push(click('menu'), click('left', 21, 22));
    for (const gesture of plan(steps, target)) verify(gesture);
  }
  assert(targets.has('sky'));
  assert.deepEqual([...targets].filter(t => inputProfile(t).menu).sort(),
    ['comi-demo', 'ft-demo', 'lure', 'nippon-amiga', 'tony-demo', 'touche-demo']);
});

test('long and double clicks, mouse paths and timed chords are self-contained', () => {
  const [long, twice, drag, chord] = plan([click('long'), click('double'),
    { type: 'drag', from_x: 30, from_y: 20, x: 120, y: 35, button: 'right' },
    { ...key('@forward', '@run'), hold_ms: 550 }], 'grim-demo');
  assert.equal(long.queue[2].ms - long.queue[1].ms, 600);
  assert.deepEqual(twice.queue.slice(1).map(e => e.input[2]), [1, 0, 1, 0]);
  assert.deepEqual(drag.queue[1].input, ['button', 3, 1]);
  assert.equal(drag.queue.filter(e => e.input[0] === 'move').length, 9);
  assert.deepEqual(drag.queue.at(-2).input, ['move', 120, 35]);
  assert.deepEqual(drag.queue.at(-1).input, ['button', 3, 0]);
  assert.deepEqual(chord.queue.map(e => [e.ms, ...e.input.slice(1)]), [
    [0, 225, 1], [0, 82, 1], [550, 82, 0], [550, 225, 0]
  ]);
  const scaled = scheduleActions([drag, chord], size, { width: 1280, height: 960 }, 2);
  assert.deepEqual(scaled.queue[0].input, ['move', 60, 48]);
  assert.equal(scaled.ms, drag.ms + chord.ms);
  assert.equal(plan([key('@pickup')], 'monkey4-demo')[0].queue[0].input[1], 87);
  assert.equal(plan([key('@inventory')], 'monkey4-demo')[0].queue[0].input[1], 73);
});

test('printable ASCII, tab and submit expand to complete key presses', () => {
  const text = Array.from({ length: 95 }, (_, i) => String.fromCharCode(i + 32)).join('') + '\t\n';
  const [typed] = plan([{ type: 'keyboard', text }]);
  verify(typed);
  assert.equal(typed.queue.filter(e => e.input[1] !== 225 && e.input[2]).length, text.length);
  for (const [plain, shifted] of [['1', '!'], ['/', '?'], [';', ':'], ['\\', '|'], ['=', '+']]) {
    const packet = Int32Array.of(1, plain.charCodeAt(0), plain.charCodeAt(0), 4);
    assert(shiftedAscii(packet));
    assert.deepEqual([...packet], [1, plain.charCodeAt(0), shifted.charCodeAt(0), 4]);
    assert.equal(shiftedAscii(packet), false);
  }
  assert.equal(shiftedAscii([1, 49, 49, 0]), false);
  assert.equal(shiftedAscii([2, 49, 49, 4]), false);
});

test('delayed native polls recover Shift through a chord and clear stale flags after release', () => {
  const key = orderedKeyboard();
  const before = Int32Array.of(1, 49, 49, 4);
  assert(key(before));
  assert.deepEqual([...before], [1, 49, 49, 0]);
  assert(key([1, 304, 0, 0]));
  const up = [1, 273, 0, 2];
  assert(key(up));
  assert.equal(up[3], 6);
  assert(!key([20, 0, 0, 0]));
  assert(!key([0, 0, 0, 0]));
  const unshifted = [1, 49, 49, 0];
  assert(!orderedKeyboard()(unshifted), 'independent engine');
  for (const [code, ascii] of [[49, 33], [47, 63]]) {
    const packet = Int32Array.of(1, code, code, 0);
    assert(key(packet));
    assert.deepEqual([...packet], [1, code, ascii, 4]);
    const release = [2, code, 0, 0];
    assert(key(release));
    assert.deepEqual(release, [2, code, 0, 4]);
  }
  key([1, 303, 0, 4]);
  key([2, 304, 0, 4]);
  const shifted = [1, 47, 47, 0];
  assert(key(shifted));
  assert.equal(shifted[2], 63);
  assert(key([2, 303, 0, 4]));
  assert(!key(unshifted));
  assert.equal(unshifted[2], 49);
});

test('unknown, oversized or conflicting inputs fail the complete plan', () => {
  for (const action of [key('@use'), key('NoSuchKey'), key('A', 'a'), key('!','Shift'),
    click('left', 320, 50), click('menu'), { type: 'keyboard', text: '\0' },
    { type: 'drag', from_x: -1, from_y: 2, x: 30, y: 55 }])
    assert.throws(() => plan([click('left'), action]), /index 1/);
  assert.throws(() => plan([key('Insert', '@inventory')], 'monkey4-demo'), /Duplicate/);
  assert.throws(() => plan([{ type: 'wait', ms: 10000 }, { type: 'wait', ms: 10000 }, key('a')]), /20 seconds/);
});

test('a preview permits inspection, one complete drag or a zero-time cancel', () => {
  const menu = click('menu');
  const steps = [{ type: 'screenshot' }, click('left', 81, 75)];
  const [open, capture, choice] = plan([menu, ...steps], 'ft-demo');
  assert.deepEqual([capture, choice], plan(steps, 'ft-demo', menu));
  assert.equal(capture.ms, 0);
  assert.deepEqual(choice.queue.slice(0, 2), open.queue.slice(0, 2));
  assert.equal(choice.queue[2].ms, open.queue[2].ms);
  assert.deepEqual(choice.queue.at(-2).input, ['move', 81, 75]);
  verify(choice);
  const [cancel] = plan([key('Escape')], 'comi-demo', menu);
  assert.equal(cancel.ms, 0);
  assert.deepEqual(cancel.queue, []);
  assert.throws(() => plan([menu, key('a')], 'ft-demo'), /Choose an icon/);
  for (const target of ['tony-demo', 'touche-demo', 'nippon-amiga']) {
    const [open, choose] = plan([menu, click('left', 60, 57)], target);
    assert.deepEqual(open.queue[1].input, ['button', 3, 1]);
    assert.deepEqual(choose.queue.at(-1).input, ['button', 3, 0]);
  }
});

test('software game surfaces preserve RGB565, RGBA, single rows and ignore SDL overlays', () => {
  const surface = indexedFrame();
  const texture = {}, overlay = {};
  const pixels = () => {
    const { png } = surface.capture();
    assert.equal(png[25], 2);
    const offset = png.indexOf('IDAT');
    return inflateSync(png.subarray(offset + 4, offset + 4 + png.readUInt32BE(offset - 4)));
  };
  surface.upload(texture, 0, 0, 0, 0, 320, 200, 6407, 33635, new Uint16Array(64000).fill(0xf800));
  assert.deepEqual([...pixels().subarray(1, 4)], [255, 0, 0]);
  const rgba = {};
  surface.upload(rgba, 0, 0, 0, 0, 320, 200, 6408, 5121, Buffer.alloc(64000 * 4, 128));
  surface.upload(rgba, 0, 0, 0, 1, 320, 1, 6408, 5121, Buffer.alloc(320 * 4, 12));
  surface.upload(overlay, 0, 0, 0, 0, 1280, 960, 6408, 5121, Buffer.alloc(0));
  surface.upload(overlay, 0, 0, 0, 0, 1280, 150, 6408, 5121, Buffer.alloc(0));
  assert.deepEqual([...pixels().subarray(1, 4)], [128, 128, 128]);
  assert.deepEqual([...pixels().subarray(962, 965)], [12, 12, 12]);
});
