import { parentPort, workerData } from "node:worker_threads";
import { compileFunction } from "node:vm";
import { createRequire } from "node:module";
import { headlessTrace, historyDigest } from "./headless-trace.mjs";
import { session } from "./session.mjs";
import { createHash } from "node:crypto";
import { controller, checkpointAtYields } from "../../agent-backbone/src/headless-control.js";
import { headlessProgress } from "../../agent-backbone/src/headless-progress.js";
import { replayWitness } from "../../agent-backbone/src/replay-witness.js";
import { orderedKeyboard, shiftedAscii } from "../../agent-backbone/src/gestures.js";
import { sampleFrames, indexedFrame } from "../../agent-backbone/src/headless-frame.js";
import { validate } from "./validate.mjs";
import { headlessFixture, root } from "./fixtures.mjs";

const { recording, compiled, js, params, cachedData, base, games, target: game, live, frames } = workerData;
const fixture = workerData.fixture ?? await headlessFixture(base, games, game);
if (base && recording) validate(recording, fixture.identity);
const surface = (live || frames) && indexedFrame();
const display = recording?.display ?? {
  width: 1440, height: 900, innerWidth: 1440, innerHeight: 900, ratio: 2, cssWidth: 640, cssHeight: 480
};
const wall = () => Number(process.hrtime.bigint()) / 1e6;
let start;
// SDL still builds its shaders and uploads textures. Reflect the uniforms
// needed by the renderer, without a display or any GPU draw calls.
function target(nodeName) {
  return {
    nodeName, style: { setProperty() {} },
    addEventListener() {}, removeEventListener() {}, focus() {},
    setAttribute() {}, appendChild() {},
    getBoundingClientRect() {
      return { x: 0, y: 0, left: 0, top: 0, width: display.cssWidth, height: display.cssHeight };
    }
  };
}
const canvas = {
  ...target("CANVAS"), id: "canvas", width: 640, height: 480,
  getContext: k => k === "webgl" ? gl : null
};
global.WebGLRenderingContext = class {};
const parameters = {
  7936: "Headless", 7937: "Headless", 7938: "WebGL 1.0", 35724: "WebGL GLSL ES 1.0",
  3379: 8192, 34921: 8, 2978: [0, 0, 640, 480], 3088: [0, 0, 640, 480]
};
const gl = new Proxy(Object.assign(new WebGLRenderingContext(), {
  canvas,
  getExtension: () => null,
  getSupportedExtensions: () => [],
  getError: () => 0,
  getParameter: k => parameters[k] ?? 8,
  shaderSource(shader, source) { shader.text = source; },
  attachShader(program, shader) {
    const table = program.uniforms ??= [];
    const pattern = /uniform\s+(?:(?:highp|mediump|lowp)\s+)?\w+\s+(\w+)(\[[^\]]+\])?\s*;/g;
    for (const m of (shader.text || "").matchAll(pattern)) {
      const name = m[1] + (m[2] ? "[0]" : "");
      if (!table.some(x => x.name === name)) table.push({ name, type: 35666, size: m[2] ? 8 : 1 });
    }
  },
  getActiveUniform: (p, i) => p.uniforms[i],
  getProgramParameter: (p, k) => k === 35718 ? p.uniforms?.length || 0 : k === 35714 || k === 35715,
  getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }),
  getShaderParameter: () => true,
  getProgramInfoLog: () => "",
  getShaderInfoLog: () => "",
  getAttribLocation: () => 0,
  getUniformLocation: () => ({}),
  checkFramebufferStatus: () => 36053,
  getContextAttributes: () => ({}),
  bindTexture(_target, texture) { this.texture = texture; },
  texSubImage2D(...args) { surface?.upload(this.texture, ...args); }
}), {
  get: (o, k) => k in o ? o[k] : String(k).startsWith("create") ? () => ({}) : () => {}
});
Object.assign(global, target("WINDOW"), {
  window: global,
  speechSynthesis: { getVoices: () => [], cancel() {}, pause() {}, resume() {} },
  self: global,
  screen: {width: display.width, height: display.height},
  innerWidth: display.innerWidth,
  innerHeight: display.innerHeight,
  devicePixelRatio: display.ratio,
  location: {
    hash: "#" + fixture.args.join(" "),
    origin: "file://",
    href: "file:///scummvm.html"
  },
  document: {
    ...target("DOCUMENT"),
    body: target("BODY"),
    documentElement: target("HTML"),
    querySelector: () => canvas,
    getElementById: () => canvas,
    createElement: n => n === "canvas" ? {...canvas} : target(n),
    hasFocus: () => true,
    visibilityState: "visible",
    hidden: false,
    styleSheets: []
  },
});
global.alert = message => { throw Error(message); };
document.baseURI = location.href;
document.location = location;
location.toString = () => location.href;

// Replay records native telemetry in all modes. Only private trials also
// forward it to the evaluator at frozen observations.
if (live?.evaluation) {
  const { headlessEvaluation } = await import("../../agent-backbone/src/evaluation.js");
  Object.assign(live, headlessEvaluation(global, live.evaluation));
}

if (live) {
  live.witness = replayWitness(fixture.identity);
  // These are the exact components of the fixture ID. Only virtual paths,
  // lengths and hashes cross the worker boundary, never the file contents.
  live.fixture = { version: base.version, host: fixture.host, args: fixture.args, index: fixture.index };
}

// Use the hosted player's non-modal compatibility notices. A modal before
// the first frame would otherwise block all input, including the initial poll.
global.__scummwebPostCompatibilityWarning = message => console.warn(message);
// Keep the historical translation for existing headless recordings.
// Browser traces do not pass through the synthetic keyboard adapter.
const headless = live || recording?.source === "headless-v1";
const story = headless && base ? await headlessProgress(fixture.slug) : undefined;
const orderedShift = Boolean(live) || (headless && recording?.orderedShift === true);
const keyboard = orderedShift ? orderedKeyboard() : shiftedAscii;
const localArchive = fixture.target.startsWith("local-");
let detectedEngine;
const trace = live || recording?.input.version === 2 ? headlessTrace(fixture.identity, recording?.input) : undefined;
if (live) live.checkpoint = () => ({ ...trace.checkpoint(), story: story?.read() });
const M = session({ fixture, canvas, recording, trace, history: historyDigest(),
  ...(live && controller(live, surface, canvas, display.ratio)),
  ready() {
    if (localArchive && !detectedEngine) throw Error("No game detected in local archive");
    start = wall();
  },
  finish(result) {
    if (orderedShift) result.orderedShift = true;
    parentPort.postMessage({ ...result, ...(story && { story: story.read() }), playMs: wall() - start });
  }
});
if (localArchive) {
  // Use the same native launch signal as the browser. A launcher window
  // or a detection error is never a successful opening observation.
  M.print = line => {
    const match = /^User picked target '.*' \(engine ID '([^']+)'/.exec(line);
    if (match) detectedEngine = match[1];
    if (line.startsWith("WARNING: ScummVM could not find any game")) throw Error("No game detected in local archive");
  };
}
if (frames) {
  const boundary = global.__scummwebAgentBoundary;
  let tick = 0, index = 0;
  const { video } = workerData;
  const sample = video && sampleFrames(video.interval, png => {
    video.port.postMessage(png);
    while (!Atomics.exchange(video.signal, 0, 0)) Atomics.wait(video.signal, 0, 0);
  });
  global.__scummwebAgentBoundary = global.__scummwebAgentFrameBoundary = done => {
    if (done) {
      tick++;
      if (sample) {
        const ms = recording.checks[tick - 1][1] - recording.checks[0][1];
        sample(ms, surface, tick === recording.tick);
      }
      while (frames[index]?.tick === tick) {
        const hash = createHash("sha256").update(surface.capture().png).digest("hex");
        if (hash !== frames[index++].sha256) throw Error("Observation mismatch");
      }
      if (tick === recording.tick && index !== frames.length) throw Error("Missing observation");
    }
    return boundary(done);
  };
}
if (live) {
  const millis = global.__scummwebPlayerMillis;
  global.__scummwebPlayerMillis = () => live.witness.clock(millis());
  checkpointAtYields(M, global, () => {
    story?.sample(global);
    live.beforeTick?.();
    live.witness.tick(global);
  });
} else if (recording?.source === "headless-v1") checkpointAtYields(M, global, () => story?.sample(global));
M.instantiateWasm = (imports, receive) => {
  const instance = new WebAssembly.Instance(compiled, imports);
  receive(instance, compiled);
  return instance.exports;
};
// Run only the locally built, pinned Emscripten glue. No executable code
// or paths are accepted from the recording.
const boot = compileFunction(js, params, { cachedData });
// GLK emits clipboard change notifications in an isolated document with
// no host clipboard. Count the poll without recording any clipboard state.
const poll = M.scummwebInputPoll;
M.scummwebInputPoll = packet => {
  if (packet[0] === 27 && (fixture.target.startsWith('zork') || detectedEngine === 'glk')) packet = new Int32Array(10);
  const changed = headless && keyboard(packet);
  live?.witness.poll(packet);
  return poll(packet) || changed;
};
boot(M, M.schedule, M.animate, createRequire(import.meta.url), root, root + "scummvm.js", {});
