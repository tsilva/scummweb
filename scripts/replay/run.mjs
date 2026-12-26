import { Worker, isMarkedAsUntransferable } from "node:worker_threads";
import { compileFunction } from "node:vm";
import { parseArgs, isDeepStrictEqual } from "node:util";
import { readFileSync, statSync } from "node:fs";
import { fixture, runtime } from "./fixtures.mjs";
import { validate } from "./validate.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  jobs: { type: "string", default: "1" }, games: { type: "string" },
  repeat: { type: "string", default: "1" }
} });
const jobs = Number(values.jobs), repeat = Number(values.repeat);
if (!values.games || !positionals.length || !Number.isInteger(jobs) || jobs < 1 || jobs > 8 ||
    !Number.isInteger(repeat) || repeat < 1 || repeat > 100)
  throw Error("Use --games DIR [--jobs 1..8] [--repeat 1..100] TRACE.json ...");

const start = performance.now();
const base = runtime();
const compiled = await WebAssembly.compile(base.wasm);
const js = base.js.toString();
const queue = Array.from({ length: repeat }, () => positionals).flat();
// Only reuse compiled code. Workers always instantiate fresh mutable state.
const params = ["Module", "setTimeout", "requestAnimationFrame", "require", "__dirname", "__filename", "module"];
const cachedData = queue.length > 1 ? compileFunction(js, params, { produceCachedData: true }).cachedData : undefined;
let index = 0, passed = 0, gameMs = 0;
const round = Math.round;
async function execute(file) {
  const begin = performance.now();
  if (statSync(file).size > 64 * 1024 * 1024) throw Error("Oversized trace");
  const recording = JSON.parse(readFileSync(file, "utf8"));
  const { target, input, source, display, ...expected } = recording;
  const data = fixture(base, values.games, target);
  validate(recording, data.identity);
  // Transfer only this run's dedicated buffers. Common data and Node's
  // pooled allocations must remain available to subsequent workers.
  const transferList = data.files.slice(base.files.length).map(([, bytes]) => bytes)
    .filter(b => b.byteLength === b.buffer.byteLength && !isMarkedAsUntransferable(b.buffer))
    .map(b => b.buffer);
  const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
    workerData: { fixture: data, recording, js, compiled, params, cachedData },
    transferList, stdout: true, stderr: true
  });
  let log = "";
  for (const stream of [worker.stdout, worker.stderr])
    stream.on("data", bytes => { log = (log + bytes.toString()).slice(-400); });
  let timeout;
  try {
    const { playMs, input: ignored, target: actualTarget, ...actual } = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(Error("Replay timeout")), 600000);
      worker.once("error", reject);
      worker.once("exit", code => reject(Error("Early exit " + code + " " + log)));
      worker.once("message", resolve);
    });
    const pass = actualTarget === target && isDeepStrictEqual(actual, expected);
    if (pass) { passed++; gameMs += actual.elapsed; }
    const total = performance.now() - begin;
    delete actual.commands;
    delete expected.commands;
    delete actual.checks;
    delete expected.checks;
    console.log(JSON.stringify({ target, source, pass, inputs: input.eventCount ?? input.events.length, ...actual,
      loadMs: round(total - playMs), playMs: round(playMs), totalMs: round(total),
      ...(!pass && { expected }) }));
  } finally {
    clearTimeout(timeout);
    await worker.terminate();
  }
}
async function lane() {
  while (index < queue.length) {
    const file = queue[index++];
    try { await execute(file); }
    catch (e) { console.log(JSON.stringify({ file, pass: false, error: String(e.message).slice(0, 500) })); }
  }
}
await Promise.all(Array.from({ length: jobs }, lane));
const wallMs = round(performance.now() - start);
console.log(JSON.stringify({ jobs, passed, count: queue.length, gameMs, wallMs,
  speed: Number((gameMs / wallMs).toFixed(2)), peakMB: round(process.resourceUsage().maxRSS / 1024) }));
if (passed !== queue.length) process.exitCode = 1;
