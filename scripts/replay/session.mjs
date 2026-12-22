import { createEngineInput } from "../../web-shell/engine-input.mjs";

// One disposable browser document or Node worker per engine. No host state
// (including timer overrides) survives a session.
export function session({ fixture, canvas, recording, ready, finish, stopping, drive, inputs = [] }) {
  const { identity, target, files } = fixture;
  const trace = createEngineInput({ identity });
  const commands = [];
  let stepId = 0, cursor = 0, windowPtr;
  function applyInput() {
    if (recording) {
      while (recording.commands[cursor]?.[0] === stepId) inputs.push(recording.commands[cursor++].slice(1));
    }
    for (const [kind, x, y] of inputs) {
      commands.push([stepId, kind, x, y]);
      if (kind === "key") M._SDL_SendKeyboardKey(0n, 1, 0, x, y);
      else if (kind === "move") M._SDL_SendMouseMotion(0n, windowPtr, 1, 0, x, y);
      else if (kind === "button") M._SDL_SendMouseButton(0n, windowPtr, 1, x, y);
      else throw Error("Unknown SDL input");
    }
    inputs.length = 0;
  }
  const host = globalThis;
  const nativeTimer = host.setTimeout.bind(host);
  // A posted task allows the browser to process real input between steps.
  const queue = [];
  const channel = !recording && drive ? new MessageChannel() : null;
  if (channel) channel.port1.onmessage = () => queue.shift()();
  let tick = 0, first, now = 0, spins = 0, ended = false;
  let audio, nextAudio, blocks = 0, textures = 0, samples = 0, events = 0;
  let previous, pixels = 2166136261, sound = 2166136261;
  const history = [];
  const checks = [];
  let pollCount = 0, clockCount = 0;
  let realMillis = 0;
  // A cheap rolling checksum for the raw uploads and mixer buffers. These
  // are diagnostics, not authentication or a substitute for engine state.
  function fold(hash, data) {
    for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data[i], 16777619);
    return hash;
  }
  function texture(_target, level, x, y, w, h, format, type, data) {
    if (!data || w < 100 || h < 80) return;
    const bytes = Math.min(data.byteLength, w * h * (format === 6408 ? 4 : format === 6407 ? 3 : 1));
    const words = data.byteOffset % 4 === 0 && bytes % 4 === 0
      ? new Uint32Array(data.buffer, data.byteOffset, bytes / 4)
      : new Uint8Array(data.buffer, data.byteOffset, bytes);
    pixels = fold(fold(pixels, [level,x,y,w,h,format,type]), words);
    textures++;
  }
  const context = canvas.getContext.bind(canvas);
  const hooked = new WeakSet();
  canvas.getContext = (...args) => {
    const gl = context(...args);
    if (gl?.texSubImage2D && !hooked.has(gl)) {
      hooked.add(gl);
      const upload = gl.texSubImage2D.bind(gl);
      gl.texSubImage2D = (...a) => { texture(...a); return upload(...a); };
    }
    return gl;
  };

  // Mix at a fixed cadence, including silence. Muting the mixer altogether
  // can strand engines waiting on speech or a music cue.
  host.AudioContext = class {
    sampleRate = 48000;
    state = "running";
    destination = {};
    async close() { audio = undefined; }
    async resume() {}
    createScriptProcessor(length) {
      const channels = [new Float32Array(length), new Float32Array(length)];
      const outputBuffer = { numberOfChannels: 2, length, getChannelData: i => channels[i] };
      nextAudio = now + length / 48;
      audio = { connect() {}, disconnect() {}, pump() {
        while (audio?.onaudioprocess && now >= nextAudio) {
          nextAudio += length / 48;
          audio.onaudioprocess({ outputBuffer });
          for (const channel of channels) sound = fold(sound, new Uint32Array(channel.buffer));
          blocks++;
        }
      } };
      return audio;
    }
  };

  function boundary(done) {
    if (ended) return -1;
    if (!done) return 0;
    if (++tick === 1) {
      first = now;
      windowPtr = M._SDL_GetMouseFocus() || M._SDL_GetKeyboardFocus() ||
        Array.from({length: 24}, (_, i) => M._SDL_GetWindowFromID(i + 1)).find(Boolean);
      if (!windowPtr) throw Error("No SDL game window");
      ready();
    }
    const t = host.__scummwebGameTelemetry;
    if (t && previous !== t) {
      previous = t;
      samples++;
      history.push(JSON.stringify([tick, "state", t]));
    }
    for (const [kind, q] of [["event", host.__scummwebEvaluationEvents],
        ["write", host.__scummwebEvaluationGameVariableEvents]]) {
      if (q?.length) {
        events += q.length;
        history.push(JSON.stringify([tick, kind, q.splice(0)]));
      }
    }
    history.push([tick, now, textures, pixels, blocks, sound].join(","));
    const point = [tick, now, pollCount, clockCount, realMillis, textures, pixels, blocks, sound];
    if (recording) {
      const expected = recording.checks[tick - 1];
      if (String(point) !== String(expected)) throw Error(JSON.stringify({point, expected}));
    } else checks.push(point);
    if (!(recording ? tick === recording.tick : stopping())) return 0;
    ended = true;

    const result = { target, tick, elapsed: now - first, samples, events, textures, pixels, blocks, sound };
    const input = trace.snapshot();
    if (recording && (cursor !== recording.commands.length || JSON.stringify(input) !== JSON.stringify(recording.input)))
      throw Error("Native event or clock mismatch");
    const bytes = new TextEncoder().encode(history.join("\n"));
    crypto.subtle.digest("SHA-256", bytes).then(hash => {
      const digest = Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
      finish({ ...result, digest, commands, input, checks: recording?.checks || checks });
    });
    return -1;
  }

  // Advance on asynchronous yields, with a fallback for busy-wait loops.
  // Browser input callbacks may read performance.now, so only engine clock
  // reads contribute to the spin counter.
  host.__scummwebPlayerMillis = () => {
    if (ended) return now;
    if (++spins === 64) { spins = 0; now++; }
    clockCount++;
    return realMillis = trace.millis(now);
  };
  host.__scummwebAgentBoundary = host.__scummwebAgentFrameBoundary = boundary;
  host.__scummwebEvaluationEnabled = host.__scummwebTelemetryQueryEnabled = true;
  host.__scummwebOnGameFrame = () => true;
  Date.now = () => 1700000000000 + now;
  performance.now = () => now;
  const schedule = (fn, delay, ...args) => {
    if (ended) return;
    const ms = Math.max(1, Math.round(delay || 0));
    const step = () => {
      if (ended) return;
      spins = 0;
      now += ms;
      audio?.pump();
      if (first !== undefined) {
        stepId++;
        drive?.(now - first);
        applyInput();
      }
      fn(...args);
    };
    if (recording) return setImmediate(step);
    if (!channel) return nativeTimer(step, ms);
    if (stepId % 64 || first === undefined) return queueMicrotask(step);
    queue.push(step);
    channel.port2.postMessage(null);
  };

  const M = {
    schedule, animate: fn => schedule(() => fn(now), 16),
    canvas, scummwebInputPoll: packet => !ended && (++pollCount, trace.poll(packet)),
    preRun: [() => {
      M.FS.mkdirTree("/home/web_user/.local/share/scummvm/saves");
      for (const [path, bytes] of files) {
        M.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
        M.FS.writeFile(path, bytes, { canOwn: true });
      }
    }],
    print: console.log, printErr: console.warn
  };
  return M;
}
