import { inputState, transitions } from './input-state.js';
import { frameHistory } from './headless-history.js';
import { receiveMessageOnPort } from 'node:worker_threads';

const codes = { Shift: 225, Enter: 40, Escape: 41, Backspace: 42, Tab: 43, Space: 44, Home: 74,
  PageUp: 75, Delete: 76, End: 77, PageDown: 78, ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82 };
function keyCode(key) {
  if (/^[A-Za-z]$/.test(key)) return key.toUpperCase().charCodeAt(0) - 61;
  if (/^[0-9]$/.test(key)) return 30 + (Number(key) + 9) % 10;
  if (/^F([1-9]|1[012])$/.test(key)) return 57 + Number(key.slice(1));
  if (Object.hasOwn(codes, key)) return codes[key];
  throw Error('Unsupported key');
}

export function scheduleActions(actions, frame, canvas, ratio, state = inputState()) {
  const queue = [];
  let ms = 0;
  const add = (...input) => queue.push({ ms, input });
  const move = (at, x, y, round) => queue.push({ ms: at, x, y, input: ['move',
    round(x * canvas.width / ratio / frame.width), round(y * canvas.height / ratio / frame.height)] });
  for (const action of actions) {
    if (action.type === 'gesture') {
      for (const event of action.queue) {
        const [kind, x, y] = event.input;
        if (kind === 'move') move(ms + event.ms, x, y, Math.round);
        else queue.push({ ms: ms + event.ms, input: event.input });
      }
      ms += action.ms;
      continue;
    }
    if (action.type === 'wait') { ms += action.ms; continue; }
    if (action.type === 'mouse' || action.type === 'keyboard') {
      const events = transitions(state, action);
      for (const event of events) {
        if (event.type === 'move') move(ms, event.x, event.y, Math.floor);
        else if (event.type === 'button') add('button', event.code, Number(event.down));
        else add('key', keyCode(event.key), Number(event.down));
      }
      if (events.length) ms += events.some(event => event.down) ? 80 : 16;
      continue;
    }
    if (action.type === 'move' || action.type === 'click') {
      move(ms, action.x, action.y, Math.floor);
      ms += 16;
      if (action.type === 'move') continue;
    }
    const key = action.type === 'key';
    if (!key && action.type !== 'click') throw Error('Unsupported action');
    const code = key ? keyCode(action.key) : { left: 1, middle: 2, right: 3 }[action.button ?? 'left'];
    for (let i = 0; i < (action.count ?? 1); i++) {
      add(key ? 'key' : 'button', code, 1);
      ms += Math.max(1, action.hold_ms ?? 80);
      add(key ? 'key' : 'button', code, 0);
      ms += 50;
    }
  }
  return { queue, ms };
}

// Virtual time runs faster than wall time. Send at most six intermediate
// pictures per watched step without waiting for a consumer or changing ticks.
export function stepPreviews(ms, surface, port) {
  const interval = Math.max(125, ms / 7);
  let next = interval, remaining = 6;
  return elapsed => {
    if (!remaining || elapsed < next || elapsed >= ms) return;
    next = elapsed + interval;
    remaining--;
    try { port.postMessage({ preview: surface.capture().png }); }
    catch { /* A missing intermediate surface cannot fail a turn. */ }
  };
}

// Park inside the synchronous engine boundary. No timer, audio or virtual
// clock work is possible while the player owns the turn.
export function controller({ port, signal, warmup, sample, shouldStop, witness, fixture, history, checkpoint }, surface, canvas, ratio) {
  const inputs = [];
  const state = inputState();
  const frames = history && frameHistory();
  const pointer = [];
  let x, y, buttons = 0;
  let origin, skipOpening = history?.startup;
  let tick = 0, start, preview, pending = { queue: [], ms: warmup };
  return {
    inputs,
    drive() {
      while (pending.queue.length && pending.queue[0].ms <= performance.now() - start) {
        const event = pending.queue.shift();
        inputs.push(event.input);
        // Timestamp actual dispatch, retaining the screenshot coordinates before SDL scaling.
        if (origin === undefined) continue;
        const [kind, code, down] = event.input;
        if (kind === 'move') ({ x, y } = event);
        else if (kind === 'button') {
          const bit = code === 3 ? 2 : code === 2 ? 4 : 1;
          buttons = down ? buttons | bit : buttons & ~bit;
        } else continue;
        if (x !== undefined) pointer.push({ at: performance.now() - origin, x, y, buttons });
      }
      witness?.step(inputs);
    },
    stopping() {
      start ??= performance.now();
      if (++tick > 200000) throw Error('Tick limit');
      const elapsed = performance.now() - start;
      const interrupted = pending.queue.length > 0 || elapsed < pending.ms;
      const stop = shouldStop?.() ? { elapsed_ms: elapsed, interrupted } : null;
      if (frames && origin !== undefined) frames.sample(performance.now() - origin, surface);
      if (!stop && interrupted) {
        preview?.(elapsed);
        return false;
      }
      if (frames && origin === undefined && (!skipOpening || stop)) {
        origin = performance.now();
        frames.sample(0, surface);
      }
      skipOpening = false;
      const before = process.hrtime.bigint();
      const frame = surface.capture();
      port.postMessage({ ...frame, tick, ...checkpoint?.(),
        ...(origin !== undefined && { history: frames.bounds(), pointer: pointer.splice(0) }),
        ...(fixture && { fixture }), ...(witness && { native: witness.freeze() }),
        ...(sample && { evaluation: sample(), stop }), captureMs: Number(process.hrtime.bigint() - before) / 1e6 });
      fixture = undefined;
      let message;
      for (;;) {
        while (!Atomics.exchange(signal, 0, 0)) Atomics.wait(signal, 0, 0);
        ({ message } = receiveMessageOnPort(port));
        if (!message.readFrames) break;
        // A read must never fall through into the input scheduler or
        // advance a timer, poll, evaluation sample or replay witness.
        try { port.postMessage({ samples: frames.read(message.readFrames) }); }
        catch { port.postMessage({ samples: null }); }
      }
      if (message === 'finish') return true;
      if (stop) throw Error('Cannot resume a terminal tick');
      pending = scheduleActions(message.preview ? message.actions : message, frame, canvas, ratio, state);
      preview = message.preview ? stepPreviews(pending.ms, surface, port) : undefined;
      start = performance.now();
      return false;
    }
  };
}

// Some engines wait for input inside a cutscene without completing a
// native tick. In interactive traces only, checkpoint at a timer yield
// after 250 virtual ms without a tick. Reproduce the same boundary in replay.
export function checkpointAtYields(M, host, beforeTick) {
  let last;
  const boundary = host.__scummwebAgentBoundary;
  host.__scummwebAgentBoundary = host.__scummwebAgentFrameBoundary = done => {
    if (done) {
      last = host.performance.now();
      beforeTick?.();
    }
    return boundary(done);
  };
  const schedule = M.schedule;
  M.schedule = (fn, delay, ...args) => schedule(() => {
    if (last !== undefined && host.performance.now() - last >= 250 &&
        host.__scummwebAgentBoundary(true) < 0) return;
    fn(...args);
  }, delay);
  M.animate = fn => M.schedule(() => fn(host.performance.now()), 16);
}
