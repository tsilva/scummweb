import assert from "node:assert/strict";
import test from "node:test";
import { createScheduledAudioOutput } from "../web-shell/audio-playback.mjs";

const sampleRate = 48000;
const frames = 2048;

function createOutput() {
  const scope = new EventTarget();
  const gain = {
    gain: { value: 1 },
    connect(destination) { this.destination = destination; },
    disconnect() { this.destination = null; },
  };
  const sources = [];
  const context = {
    sampleRate,
    currentTime: 0,
    state: "running",
    destination: {},
    createGain: () => gain,
    createBuffer: (channels, length, rate) => ({ channels, length, rate }),
    createBufferSource() {
      const source = {
        connect(node) { this.destination = node; },
        start(time) { this.frame = Math.round(time * sampleRate); },
        stop() { this.stopped = true; },
      };
      sources.push(source);
      return source;
    },
  };
  return { scope, context, gain, sources, output: createScheduledAudioOutput(scope, context, frames, 2) };
}

test("scheduled playback keeps full native periods contiguous through a short main-thread stall", () => {
  const { context, sources, output } = createOutput();
  output.onaudioprocess = ({ outputBuffer }) => {
    assert.deepEqual(outputBuffer, { channels: 2, length: frames, rate: sampleRate });
  };
  output.connect(context.destination);
  assert.equal(output.demand(), 4);
  for (let period = 0; period < 4; period++) assert.equal(output.enqueue(), true);
  assert.equal(output.enqueue(), false);
  assert.equal(sources.length, 4);
  context.currentTime = 0.110;
  assert.equal(output.demand(), 2);
  for (let period = 0; period < 2; period++) assert.equal(output.enqueue(), true);
  assert.equal(output.enqueue(), false);
  assert.equal(sources.length, 6);
  assert.deepEqual(sources.map(({ frame }) => frame), [576, 2624, 4672, 6720, 8768, 10816]);

  context.currentTime = 1;
  assert.equal(output.enqueue(), true);
  assert.equal(sources.at(-1).frame, 48576);
});

test("suspension defers playback and mute and disconnect affect already scheduled buffers", () => {
  const { scope, context, gain, sources, output } = createOutput();
  scope.__scummwebPlayerVolume = 0.3;
  context.state = "suspended";
  output.onaudioprocess = () => {};
  output.connect(context.destination);
  assert.equal(gain.gain.value, 0.3);
  assert.equal(output.demand(), -1);
  assert.equal(output.enqueue(), false);
  assert.equal(sources.length, 0);

  context.state = "running";
  assert.equal(output.enqueue(), true);
  assert.equal(sources[0].destination, gain);
  output.setVolume(0);
  assert.equal(gain.gain.value, 0);
  output.disconnect();
  assert.equal(sources[0].stopped, true);
  assert.equal(gain.destination, null);
  assert.equal(scope.__scummwebAudioOutput, undefined);
  assert.equal(output.demand(), -1);
});
