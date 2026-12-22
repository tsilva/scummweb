import { MessageChannel, Worker } from 'node:worker_threads';
import { compileFunction } from 'node:vm';
import { isDeepStrictEqual } from 'node:util';
import { runtime } from '../../scripts/replay/fixtures.mjs';

export async function createHeadlessPool(games) {
  const { js: glue, wasm, ...base } = runtime();
  const compiled = await WebAssembly.compile(wasm);
  const js = glue.toString();
  const params = ['Module', 'setTimeout', 'requestAnimationFrame', 'require', '__dirname', '__filename', 'module'];
  const cachedData = compileFunction(js, params, { produceCachedData: true }).cachedData;
  function launch(target, recording, frames, warmup, abort) {
    abort?.throwIfAborted();
    const { port1, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(new URL('../../scripts/replay/worker.mjs', import.meta.url), {
      workerData: { compiled, js, params, cachedData, base, games, target, recording, frames,
        live: recording ? null : { port: port2, signal, warmup } },
      transferList: recording ? [] : [port2], stdout: true, stderr: true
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
      if (pending) pending.resolve(result);
      else if (!closing) fail(Error('Unexpected worker response'));
    };
    worker.once('message', receive);
    port1.on('message', receive);
    async function request(message) {
      if (failure) throw failure;
      if (pending) throw Error('Session busy');
      const reply = Promise.withResolvers();
      pending = reply;
      const timeout = setTimeout(() => fail(Error('Engine timeout')), 60000);
      try {
        if (message) {
          port1.postMessage(message);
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
    async start(target, warmup, abort) {
      const session = launch(target, null, null, warmup, abort);
      try {
        const first = await session.request();
        return { first, act: session.request, close: session.close,
          async finish() {
            const { playMs, ...recording } = await session.request('finish');
            return { ...recording, source: 'headless-v1' };
          } };
      } catch (error) { await session.close(); throw error; }
    },
    async verify(recording, frames, abort) {
      const { source, ...expected } = recording;
      if (source !== 'headless-v1' || !Array.isArray(frames) || !frames.length ||
          frames.at(-1).tick !== recording.tick) throw Error('Incomplete headless trace');
      const replay = launch(recording.target, recording, frames, null, abort);
      try {
        const { playMs, ...actual } = await replay.request();
        if (!isDeepStrictEqual(actual, expected)) throw Error('Replay mismatch');
      } finally { await replay.close(); }
    }
  };
}
