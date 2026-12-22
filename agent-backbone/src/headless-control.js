import { receiveMessageOnPort } from 'node:worker_threads';

const codes = { Enter: 40, Escape: 41, Backspace: 42, Tab: 43, Space: 44, Home: 74,
  PageUp: 75, Delete: 76, End: 77, PageDown: 78, ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82 };
function keyCode(key) {
  if (/^[A-Za-z]$/.test(key)) return key.toUpperCase().charCodeAt(0) - 61;
  if (/^[0-9]$/.test(key)) return 30 + (Number(key) + 9) % 10;
  if (/^F([1-9]|1[012])$/.test(key)) return 57 + Number(key.slice(1));
  if (Object.hasOwn(codes, key)) return codes[key];
  throw Error('Unsupported key');
}

export function scheduleActions(actions, frame, canvas, ratio) {
  const queue = [];
  let ms = 0;
  const add = (...input) => queue.push({ ms, input });
  for (const action of actions) {
    if (action.type === 'wait') { ms += action.ms; continue; }
    if (action.type === 'move' || action.type === 'click') {
      add('move', Math.floor(action.x * canvas.width / ratio / frame.width),
        Math.floor(action.y * canvas.height / ratio / frame.height));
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

// Park inside the synchronous engine boundary. No timer, audio or virtual
// clock work is possible while the player owns the turn.
export function controller({ port, signal, warmup }, surface, canvas, ratio) {
  const inputs = [];
  let tick = 0, start, pending = { queue: [], ms: warmup };
  return {
    inputs,
    drive() {
      while (pending.queue.length && pending.queue[0].ms <= performance.now() - start)
        inputs.push(pending.queue.shift().input);
    },
    stopping() {
      start ??= performance.now();
      if (++tick > 200000) throw Error('Tick limit');
      if (pending.queue.length || performance.now() - start < pending.ms) return false;
      const before = process.hrtime.bigint();
      const frame = surface.capture();
      port.postMessage({ ...frame, tick, captureMs: Number(process.hrtime.bigint() - before) / 1e6 });
      while (!Atomics.exchange(signal, 0, 0)) Atomics.wait(signal, 0, 0);
      const { message } = receiveMessageOnPort(port);
      if (message === 'finish') return true;
      pending = scheduleActions(message, frame, canvas, ratio);
      start = performance.now();
      return false;
    }
  };
}

// Some engines wait for input inside a cutscene without completing a
// native tick. In interactive traces only, checkpoint at a timer yield
// after 250 virtual ms without a tick. Reproduce the same boundary in replay.
export function checkpointAtYields(M, host) {
  let last;
  const boundary = host.__scummwebAgentBoundary;
  host.__scummwebAgentBoundary = host.__scummwebAgentFrameBoundary = done => {
    if (done) last = host.performance.now();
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
