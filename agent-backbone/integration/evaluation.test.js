import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RunEvaluation } from '../src/evaluation.js';
import { GameRuntime } from '../src/runtime.js';
import { fixtureMapRevision, startFixture } from './fixture.js';

const condition = { all: [{ variable: 'engine_id', equals: 'queen' },
  { variable: 'room_id', equals: 71 }, { variable: 'room_ready', equals: true }] };
const state = (room_id, native_time_ms, room_ready = true) => ({ schema_version: 1,
  engine_id: 'queen', room_id, room_name: 'Synthetic room', room_ready, native_time_ms });

const queenSlug = 'flight-of-the-amazon-queen';
function progressBaseline(native_time_ms, achieved = []) {
  const bank = Array(211).fill(0);
  for (const [index, value] of achieved) bank[index] = value;
  return { event: 'game_variables_baseline', native_time_ms, banks: { game_state: bank } };
}

test('private evaluator interrupts an active wait and prevents remaining inputs', { timeout: 30000 }, async t => {
  const fixture = await startFixture({ evaluation: true });
  const dataDir = await mkdtemp(path.join(tmpdir(), 'agentscumm-evaluation-'));
  const evaluation = new RunEvaluation({ condition, intervalMs: 50 });
  const runtime = new GameRuntime({ baseUrl: fixture.url, dataDir, viewer: false, evaluation });
  t.after(async () => { await runtime.close(); await fixture.close(); await rm(dataDir, { recursive: true, force: true }); });
  const launch = await runtime.start();
  assert.equal((await runtime.waitReady(10000)).phase, 'ready');
  assert.equal(evaluation.result, undefined);
  assert.doesNotMatch(JSON.stringify(runtime.status()), /room_id|room_ready|Synthetic room|Laundry/);
  const request = { session_id: launch.sessionId, request_id: 'goal', actions: [
    { type: 'click', x: 50, y: 50 }, { type: 'wait', ms: 10000 }, { type: 'click', x: 90, y: 90 }] };
  const started = performance.now();
  const result = await runtime.act(request);
  assert.ok(performance.now() - started < 5000, 'Do not wait out the submitted ten-second delay');
  assert.equal(result.action.state, 'stopped');
  assert.equal(evaluation.result.success, true);
  assert.equal(await runtime.shell.evaluate(() => events.filter(e => e.type === 'mousedown').length), 1);
  assert.equal((await runtime.act(request)).replayed, true);
  await assert.rejects(runtime.act({ ...request, request_id: 'after-goal' }), /Stop condition reached/);
  assert.doesNotMatch(JSON.stringify(result.action), /room_id|room_ready/);
});

test('missing engine telemetry fails explicitly without a visual fallback', { timeout: 20000 }, async t => {
  const fixture = await startFixture();
  const dataDir = await mkdtemp(path.join(tmpdir(), 'agentscumm-unsupported-'));
  const evaluation = new RunEvaluation({ condition, intervalMs: 50 });
  const runtime = new GameRuntime({ baseUrl: fixture.url, dataDir, viewer: false, evaluation });
  t.after(async () => { await runtime.close(); await fixture.close(); await rm(dataDir, { recursive: true, force: true }); });
  const terminal = once(evaluation, 'terminal');
  await runtime.start(); await runtime.waitReady(10000);
  const [result] = await terminal;
  assert.equal(result.success, false);
  assert.match(result.error, /does not provide evaluation variables/);
});

test('a slow telemetry read does not stop progress tracking during normal play', async t => {
  const runtime = new GameRuntime({ viewer: false });
  const evaluation = new RunEvaluation();
  evaluation.beginSession({ telemetry: 'events', revision: fixtureMapRevision });
  runtime.phase = 'ready';
  runtime.sessionEvaluation = evaluation;
  runtime.log = async () => {};
  const readTelemetry = () => ({ current: state(70, 2), events: [], gameVariableEvents: [progressBaseline(1)] });
  const report = percent => ({ report: { state: 'tracked', percent } });
  runtime.shell = { evaluate: async (_fn, input) => input?.provider ? report(0) : readTelemetry() };
  await runtime.pollEvaluation();
  assert.equal(runtime.spectatorProgress.percent, 0);

  const read = Promise.withResolvers();
  runtime.shell.evaluate = (_fn, input) => input?.provider ? report(50) : read.promise;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = runtime.pollEvaluation();
  t.mock.timers.tick(2000);
  await new Promise(resolve => setImmediate(resolve));
  read.resolve({ current: state(70, 4), events: [], gameVariableEvents: [
    { event: 'game_variables_change', native_time_ms: 3, bank: 'game_state', index: 91, previous: 0, value: 1 },
  ] });
  await pending;
  assert.equal(evaluation.result, undefined);
  assert.equal(runtime.spectatorProgress.percent, 50);
});

test('normal play logs progress and updates the spectator footer', { timeout: 20000 }, async t => {
  const fixture = await startFixture({ evaluation: 'progress' });
  const dataDir = await mkdtemp(path.join(tmpdir(), 'agentscumm-progress-'));
  const runtime = new GameRuntime({ baseUrl: fixture.url, dataDir, viewer: false });
  t.after(async () => { await runtime.close(); await fixture.close(); await rm(dataDir, { recursive: true, force: true }); });
  const { sessionId } = await runtime.start();
  await runtime.waitReady(10000);
  await runtime.viewer.open({ headless: true });
  const viewer = runtime.viewer.page;
  const expectFooter = text => viewer.waitForFunction(expected => {
    const progress = document.getElementById('story-progress');
    return !progress.hidden && progress.textContent === expected;
  }, text);
  await expectFooter('0% · Next: Opened the door');
  await runtime.act({ session_id: sessionId, request_id: 'first-milestone',
    actions: [{ type: 'click', x: 50, y: 50 }] });
  await expectFooter('50% · Next: Left the room');
  const rows = (await readFile(path.join(dataDir, 'runs', `${sessionId}.jsonl`), 'utf8')).trim().split('\n').map(JSON.parse);
  const samples = rows.filter(row => row.type === 'progress');
  assert.ok(samples.every(row => row.sessionId === sessionId));
  assert.deepEqual(samples.at(-1).progress, { game: queenSlug, total: 2, state: 'tracked',
    completed: 1, percent: 50, latest_milestone: 'Opened the door',
    reached: ['opened-door'], map_revision: fixtureMapRevision });
  assert.equal(runtime.status().phase, 'ready');
  assert.doesNotMatch(JSON.stringify(runtime.status()), /latest_milestone|nextMilestone|game_state|room_id/);

  const publish = (bank, room) => runtime.shell.evaluate(({ bank, room }) => {
    globalThis.__scummwebEvaluationGameVariableEvents.push({ ...bank, native_time_ms: performance.now() });
    globalThis.__scummwebEvaluationState = { ...room, native_time_ms: performance.now() };
  }, { bank, room });
  await publish(progressBaseline(0, [[3, 1], [101, 1], [123, 2], [41, 2], [67, 2], [105, 1]]), state(110, 0, false));
  await expectFooter('100%');
  await publish(progressBaseline(0), state(70, 0));
  await expectFooter('0% · Next: Opened the door');
  await runtime.shell.evaluate(() => { globalThis.__scummwebEvaluationGameVariableOverflow = true; });
  await runtime.pollEvaluation();
  assert.equal(runtime.status().phase, 'ready');
  assert.equal(runtime.spectatorProgress, undefined);
  const finalLog = await readFile(path.join(dataDir, 'runs', `${sessionId}.jsonl`), 'utf8');
  assert.match(finalLog, /"type":"progress-error"[^\n]+"message":"[^"]*Game variable telemetry queue overflow/);
  await runtime.closeGame();
  await viewer.locator('#story-progress').waitFor({ state: 'hidden' });
});
