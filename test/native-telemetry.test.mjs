import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { getRecognizedGameLibrary } from '../app/game-library.js';
import { compileGameProgress } from '../lib/game-progress/compile.mjs';
import { GameProgress, leaves } from '../lib/game-progress/tracker.mjs';

const plugins = new URL('../scummvm-shell/data/plugins/', import.meta.url);
const guide = await readFile(new URL('../docs/native-telemetry.md', import.meta.url), 'utf8');
const banks = new Map();
for (const [, engine, fields] of guide.matchAll(/^\| ([a-z][a-z0-9]*) \| ([^|]+) \|/gm)) {
  assert.ok(!banks.has(engine), `Duplicate provider for ${engine}`);
  banks.set(engine, [...fields.matchAll(/`([a-z][a-z0-9_]{0,39})`/g)].map(match => match[1]));
}

test('every catalog engine has a documented snapshot provider in the managed runtime', async () => {
  const engines = new Set(getRecognizedGameLibrary().map(game => game.engineId));
  const built = (await readdir(plugins)).filter(name => name.endsWith('.so'));
  assert.deepEqual(new Set(banks.keys()), engines);
  assert.deepEqual(new Set(built), new Set([...engines].map(engine => `lib${engine}.so`)));
});

// Catch stale binaries and missing provider branches. A particular scene or
// edition may omit banks, so this does not establish persistence across saves.
test('each compiled plugin includes its query gate and documented bank names', async () => {
  for (const [engine, names] of banks) {
    const plugin = await readFile(new URL(`lib${engine}.so`, plugins));
    assert.ok(names.length, `Missing bank list for ${engine}`);
    for (const name of ['__scummwebTelemetryQueryEnabled', '__scummwebGameTelemetry', ...names]) {
      assert.ok(plugin.includes(name), `Missing ${name} in ${engine}`);
    }
  }
});

test('the extended providers include every bank and named field used by their maps', async () => {
  for (const game of [
    'dreamweb', 'code-name-iceman', 'escape-from-monkey-island', 'mickey-s-space-adventure', 'elvira-ii-the-jaws-of-cerberus',
    'hi-res-adventure-1-mystery-house', 'mixed-up-mother-goose', 'mixed-up-mother-goose-deluxe',
    'troll-s-tale', 'winnie-the-pooh-in-the-hundred-acre-wood', 'elvira-mistress-of-the-dark',
  ]) {
    const source = await readFile(new URL(`../data/game-internals/${game}.yaml`, import.meta.url), 'utf8');
    const map = compileGameProgress(game, source);
    const plugin = await readFile(new URL(`lib${map.engine_id}.so`, plugins));
    const fields = map.milestones.flatMap(({ when }) => leaves(when))
      .flatMap(({ bank, key }) => [bank, key]).filter(Boolean);
    for (const field of new Set(fields)) {
      assert.ok(plugin.includes(field), `Missing ${field} in ${game} provider`);
    }
  }
});

test('the compiled SCUMM sampler copies typed tables without growing event baselines', async () => {
  const plugin = await readFile(new URL('libscumm.so', plugins));
  const marker = plugin.indexOf('banks.object_owners');
  assert.ok(marker >= 0);
  const body = plugin.toString('utf8', plugin.lastIndexOf(0, marker) + 1, plugin.indexOf(0, marker));
  // libdylink in the pinned SDK binds consecutive arguments, stopping before $16.
  const args = Array.from({ length: 16 }, (_, i) => '$' + i);
  const memory = new ArrayBuffer(256);
  const host = {
    __scummwebEvaluationGame: { engine_id: 'scumm', game_id: 'fixture' },
    performance: { now: () => 1000 }, structuredClone,
    HEAPU8: new Uint8Array(memory), HEAPU16: new Uint16Array(memory),
    HEAPU32: new Uint32Array(memory), HEAP32: new Int32Array(memory),
  };
  const sample = runInNewContext(`(${args.join(',')}) => ${body}`, host);
  const tick = () => sample(5, 1, 4, 1, 8, 2, 0, 0, 0, 0, 0, 16, 32, 0, 1, 64);
  host.HEAPU32.set([100, 102, 104, 112, 2], 64 / 4);
  host.HEAPU8.set([0, 255, 4, 5], 100);
  host.HEAPU32.set([1, 0x80000000], 104 / 4);
  host.HEAPU16.set([0, 513], 112 / 2);
  tick();
  assert.equal(host.__scummwebGameTelemetry, undefined);
  host.__scummwebTelemetryQueryEnabled = host.__scummwebEvaluationEnabled = true;
  tick();
  const { banks } = host.__scummwebGameTelemetry;
  host.HEAPU8.fill(0);
  assert.deepEqual([...banks.object_owners], [0, 255]);
  assert.deepEqual([...banks.object_rooms], [4, 5]);
  assert.deepEqual([...banks.object_classes], [1, 0x80000000]);
  assert.deepEqual([...banks.inventory], [0, 513]);
  assert.deepEqual(Object.keys(host.__scummwebEvaluationGameVariableEvents[0].banks), ['scumm_vars', 'object_state']);
});

test('a revised map can resolve SCI scalar keys from the same restored state', () => {
  const map = {
    schema_version: 1, game: 'fixture', engine_id: 'sci', telemetry: 'snapshot',
    variables: {
      latch: { bank: 'object_properties', key: '0:188:7' },
      stage: { bank: 'script_locals', key: '42:2' },
    },
    milestones: [{ id: 'gate', label: 'Opened gate', when: { variable: 'latch', equals: -1 } }],
  };
  const original = new GameProgress(compileGameProgress(map.game, JSON.stringify(map)));
  const banks = { object_properties: { '0:188:7': -1 }, script_locals: { '42:2': 0 } };
  const restore = (tracker, state) => {
    tracker.acceptSnapshot({ engine_id: 'sci' }, { banks: state });
    return tracker.report();
  };
  assert.equal(restore(original, banks).percent, 100);
  map.milestones.push({ id: 'bridge', label: 'Crossed bridge', when: { variable: 'stage', equals: 1 } });
  const revised = new GameProgress(compileGameProgress(map.game, JSON.stringify(map)));
  assert.equal(restore(revised, banks).percent, 50);
  assert.equal(restore(revised, { ...banks, script_locals: { '42:2': 1 } }).percent, 100);
  assert.equal(restore(revised, { ...banks, script_locals: {} }).reason, 'missing_game_variables');
  assert.equal(restore(revised, banks).percent, 50);
});
