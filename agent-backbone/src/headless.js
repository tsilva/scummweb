import { MessageChannel, Worker } from 'node:worker_threads';
import { compileFunction } from 'node:vm';
import { isDeepStrictEqual } from 'node:util';
import { runtime } from '../../scripts/replay/fixtures.mjs';

export const inputCapabilities = ['mouse', 'keyboard'];

export async function createHeadlessPool(games) {
  const { js: glue, wasm, ...base } = runtime();
  const compiled = await WebAssembly.compile(wasm);
  const js = glue.toString();
  const params = ['Module', 'setTimeout', 'requestAnimationFrame', 'require', '__dirname', '__filename', 'module'];
  const cachedData = compileFunction(js, params, { produceCachedData: true }).cachedData;
  function launch(target, recording, frames, warmup, abort, video, evaluate = false) {
    abort?.throwIfAborted();
    const { port1, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(new URL('../../scripts/replay/worker.mjs', import.meta.url), {
      workerData: { compiled, js, params, cachedData, base, games, target, recording, frames,
        live: recording ? null : { port: port2, signal, warmup, evaluate },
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
      const timeout = setTimeout(() => fail(Error('Engine timeout')), video ? 600000 : 60000);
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
    return { request, close };
  }
  return {
    async start(target, warmup, abort, evaluate = false) {
      const session = launch(target, null, null, warmup, abort, undefined, evaluate);
      try {
        const first = await session.request();
        return { first, act: session.request, close: session.close,
          async finish() {
            const { playMs, ...recording } = await session.request('finish');
            return { ...recording, source: 'headless-v1' };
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
        const { playMs, ...actual } = await replay.request();
        if (!isDeepStrictEqual(actual, expected)) throw Error('Replay mismatch');
      } finally { await replay.close(); }
    }
  };
}
