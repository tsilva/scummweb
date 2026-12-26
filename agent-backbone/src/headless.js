import { MessageChannel, Worker } from 'node:worker_threads';
import { compileFunction } from 'node:vm';
import { isDeepStrictEqual } from 'node:util';
import { validate } from '../../scripts/replay/validate.mjs';
import { runtime } from '../../scripts/replay/fixtures.mjs';

import { inputProfile, planGestures } from './gestures.js';
export { inputProfile, planGestures };

// Some original interfaces draw their menu only while a button is down.
// Show that exact unlabelled frame from an isolated copy, never a speculative
// click on the live game. A later selection is one complete drag on the live
// worker. Escape simply dismisses the preview. Reject divergent copies.
function menuPreview(launch, first, session) {
  const history = [];
  let current = first, preview;
  const close = async () => { await Promise.all([session.close(), preview?.close()]); };
  return {
    close,
    async act(actions, observe) {
      current = await session.request(actions, observe);
      history.push(actions);
      return current;
    },
    async menu(gesture) {
      preview = launch();
      const timeout = setTimeout(preview.close, 40000);
      try {
        let frame = await preview.request();
        for (const actions of history) frame = await preview.request(actions);
        if (frame.tick !== current.tick || !isDeepStrictEqual(frame.png, current.png))
          throw Error('Menu preview could not reproduce the current frame');
        // End the disposable worker while parked, without sending the
        // release over a potentially active menu item.
        const release = gesture.queue.at(-1);
        if (release.input[0] !== 'button' || release.input[2] !== 0) throw Error('Invalid menu gesture');
        const held = await preview.request([{ ...gesture, ms: release.ms, queue: gesture.queue.slice(0, -1) }]);
        if (held.width !== current.width || held.height !== current.height) throw Error('Menu dimensions changed');
        return { ...current, png: held.png };
      } finally { clearTimeout(timeout); await preview.close(); preview = undefined; }
    }
  };
}
export const inputCapabilities = ['mouse', 'keyboard'];

export async function createHeadlessPool(games) {
  const { js: glue, wasm, ...base } = runtime();
  const compiled = await WebAssembly.compile(wasm);
  const js = glue.toString();
  const params = ['Module', 'setTimeout', 'requestAnimationFrame', 'require', '__dirname', '__filename', 'module'];
  const cachedData = compileFunction(js, params, { produceCachedData: true }).cachedData;
  function launch(target, recording, frames, warmup, abort, video, evaluation, history) {
    abort?.throwIfAborted();
    const { port1, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(new URL('../../scripts/replay/worker.mjs', import.meta.url), {
      workerData: { compiled, js, params, cachedData, base, games, target, recording, frames,
        live: recording ? null : { port: port2, signal, warmup, evaluation, history },
        video: video && { port: port2, signal, interval: video.interval } },
      transferList: recording && !video ? [] : [port2], stdout: true, stderr: true
    });
    worker.stdout.resume();
    worker.stderr.resume();
    let pending, failure, closing;
    const fail = error => {
      failure ??= error;
      pending?.reject(failure);
    };
    const close = () => {
      abort?.removeEventListener('abort', close);
      port1.close();
      port2.close();
      fail(Error('Session closed'));
      return closing ??= worker.terminate();
    };
    abort?.addEventListener('abort', close, { once: true });
    worker.once('error', fail);
    worker.once('exit', () => fail(Error('Worker exited early')));
    const receive = result => {
      if (result.preview) {
        try { pending?.preview?.(result.preview); } catch { /* Optional spectator. */ }
        return;
      }
      if (pending) pending.resolve(result);
      else if (!closing) fail(Error('Unexpected worker response'));
    };
    worker.once('message', receive);
    port1.on('message', video ? async png => {
      // Acknowledge one picture at a time so a slow encoder bounds memory.
      try {
        await video.write(png);
        Atomics.store(signal, 0, 1);
        Atomics.notify(signal, 0);
      } catch (error) { fail(error); }
    } : receive);
    async function request(message, preview) {
      if (failure) throw failure;
      if (pending) throw Error('Session busy');
      const reply = Promise.withResolvers();
      pending = reply;
      reply.preview = preview;
      // A cold start can exceed a minute. A single replay covers the entire
      // recording, whereas a live request drives at most one scheduled step.
      let limit = 300_000;
      if (recording) limit = 600_000;
      else if (!message) limit = 180_000;
      else if (message === 'finish') limit = 60_000;
      const timeout = setTimeout(() => fail(Error('Engine timeout')), limit);
      try {
        if (message) {
          port1.postMessage(preview ? { actions: message, preview: true } : message);
          Atomics.store(signal, 0, 1);
          Atomics.notify(signal, 0);
        }
        return await reply.promise;
      } finally {
        clearTimeout(timeout);
        pending = null;
      }
    }
    return { request, close, get lost() { return Boolean(failure && !closing); } };
  }
  return {
    async start(target, warmup, abort, evaluate = false, startup = [], { history = false } = {}) {
      const evaluation = evaluate && { deferFirst: startup.length > 0, condition: evaluate.condition };
      const session = launch(target, null, null, warmup, abort, undefined, evaluation,
        history && { startup: startup.length > 0 });
      try {
        let first = await session.request();
        const driver = inputProfile(target).menu
          ? menuPreview(() => launch(target, null, null, warmup, abort), first, session)
          : { act: session.request, close: session.close };
        if (startup.length && !first.stop) {
          const opening = await driver.act(planGestures(target, startup, first));
          first = { ...opening, fixture: first.fixture, blocks: [...first.blocks, ...opening.blocks] };
        }
        return { first, ...driver, get lost() { return session.lost; },
          async readFrames(times) {
            if (!history || !Array.isArray(times) || !times.length || times.length > 8 ||
                !times.every((t, i) => Number.isSafeInteger(t) && t >= 0 && (!i || t >= times[i-1])))
              throw Error('Invalid frame request');
            const { samples } = await session.request({ readFrames: times });
            if (!samples) throw Error('Frame history unavailable');
            return samples;
          },
          async finish() {
            const { playMs, story, ...recording } = await session.request('finish');
            recording.source = 'headless-v1';
            validate(recording, first.native.identity);
            return recording;
          } };
      } catch (error) { await session.close(); throw error; }
    },
    async verify(recording, frames, abort, video) {
      if (video && (!Number.isSafeInteger(video.interval) || video.interval < 1 || typeof video.write !== 'function'))
        throw Error('Invalid video sink');
      const { source, ...expected } = recording;
      // Pre-v1 diagnostic videos used native ticks only. Keep the regular
      // verifier strict and let the worker use the original boundary rule.
      const legacyVideo = video && source === undefined;
      if ((!legacyVideo && source !== 'headless-v1') || !Array.isArray(frames) || !frames.length ||
          frames.at(-1).tick !== recording.tick) throw Error('Incomplete headless trace');
      const replay = launch(recording.target, recording, frames, null, abort, video);
      try {
        const { playMs, story, ...actual } = await replay.request();
        if (!isDeepStrictEqual(actual, expected)) throw Error('Replay mismatch');
        return story;
      } finally { await replay.close(); }
    }
  };
}
