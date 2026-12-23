import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { inputState } from '../src/input-state.js';
import { controller, scheduleActions } from '../src/headless-control.js';

const frame = { width: 320, height: 200 };
const drag = [{ type: 'mouse', x: 10, y: 20, buttons: 3 }, { type: 'mouse', x: 30, y: 25, buttons: 1 },
  { type: 'mouse', buttons: 0 }, { type: 'keyboard', keys: ['a', 'Shift'] },
  { type: 'keyboard', keys: ['Shift', 'a'] }, { type: 'keyboard', keys: [] }];

test('headless input diffs held state across batches, moves before release and respects SDL button numbering', () => {
  const state = inputState();
  const inputs = actions => scheduleActions(actions, frame, frame, 1, state).queue.map(event => event.input);
  assert.deepEqual(inputs(drag.slice(0, 1)), [['move', 10, 20], ['button', 1, 1], ['button', 3, 1]]);
  assert.deepEqual(inputs(drag.slice(1)), [['move', 30, 25], ['button', 3, 0], ['button', 1, 0],
    ['key', 225, 1], ['key', 4, 1], ['key', 4, 0], ['key', 225, 0]]);
  assert.deepEqual(state, inputState());
});

test('only private trials sample telemetry at a parked boundary', () => {
  for (const enabled of [false, true]) {
    const { port1, port2 } = new MessageChannel();
    try {
      const signal = new Int32Array(new SharedArrayBuffer(4));
      port1.postMessage('finish');
      Atomics.store(signal, 0, 1);
      const sample = enabled ? () => ({ events: [42] }) : undefined;
      const session = controller({ port: port2, signal, warmup: 0, sample }, { capture: () => frame }, frame, 1);
      assert.equal(session.stopping(), true);
      const { message } = receiveMessageOnPort(port1);
      assert.equal('evaluation' in message, enabled);
      if (enabled) assert.deepEqual(message.evaluation.events, [42]);
    } finally { port1.close(); port2.close(); }
  }
});

test('a matching tick parks before the next scheduled release and cannot resume', t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  for (const finish of [true, false]) {
    const { port1, port2 } = new MessageChannel();
    try {
      const signal = new Int32Array(new SharedArrayBuffer(4));
      const reply = message => {
        port1.postMessage(message);
        Atomics.store(signal, 0, 1);
      };
      const session = controller({ port: port2, signal, warmup: 0, sample: () => ({}),
        shouldStop: () => now === 125 }, { capture: () => frame }, frame, 1);
      now = 0;
      reply([{ type: 'key', key: 'a', hold_ms: 1000 }]);
      assert.equal(session.stopping(), false);
      assert.equal(receiveMessageOnPort(port1).message.stop, null);
      session.drive();
      now = 100;
      assert.equal(session.stopping(), false);
      now = 125;
      reply(finish ? 'finish' : [{ type: 'wait', ms: 5 }]);
      if (finish) assert.equal(session.stopping(), true);
      else assert.throws(session.stopping, /Cannot resume/);
      const { message } = receiveMessageOnPort(port1);
      assert.equal(message.tick, 3);
      assert.deepEqual(message.stop, { elapsed_ms: 125, interrupted: true });
      assert.deepEqual(session.inputs, [['key', 4, 1]]);
    } finally { port1.close(); port2.close(); }
  }
});
