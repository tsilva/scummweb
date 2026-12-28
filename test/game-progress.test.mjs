import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync, gzipSync, gunzipSync } from 'node:zlib';
import { getBundledGameLibrary } from '../lib/catalog.mjs';
import { GameProgress } from '../lib/game-progress/tracker.mjs';
import { compileGameProgress } from '../lib/game-progress/compile.mjs';
import { generateGameProgress } from '../scripts/generate-game-progress.mjs';
import { readQueenSaveSnapshot } from '../lib/game-progress/queen-save.mjs';
import { getStoryProgressRevision, observeStoryProgress } from '../app/game-player/story-progress.mjs';
import { readLocalActivity } from '../app/game-player/activity-storage.mjs';
import { auditStorySnapshots } from './helpers/story-snapshots.mjs';
import { indexedDbFixture, memoryStorage } from './helpers/dropbox-fixtures.mjs';

const directory = await mkdtemp(path.join(tmpdir(), 'scummweb-game-progress-'));
after(() => rm(directory, { recursive: true, force: true }));
await generateGameProgress(directory);
const index = JSON.parse(await readFile(path.join(directory, 'index.json'), 'utf8'));
const { createTracker } = await import(pathToFileURL(path.join(directory, 'v1.mjs')));
const trackerFor = game => createTracker(game, index.games[game].revision);

test('publishes a revision checked browser tracker for each mapped game', () => {
  assert.equal(index.schema_version, 1);
  for (const [game, { revision, telemetry }] of Object.entries(index.games)) {
    assert.match(revision, /^[a-f0-9]{64}$/);
    assert.equal(telemetry, 'snapshot', game);
    const tracker = trackerFor(game);
    assert.equal(tracker.usesSnapshots, true, game);
    assert.ok(tracker.counted.size > 1, game + ' needs recoverable intermediate progress');
    assert.deepEqual(tracker.counted, new Set(tracker.map.milestones.map(m => m.id)), game + ' scoring coverage');
    assert.throws(() => createTracker(game, '0'.repeat(64)), /revision is unavailable/);
  }
  assert.throws(() => createTracker('unknown-game', '0'.repeat(64)), /revision is unavailable/);
});

test('large maps reserve 100% for a win, the final linear stage or a complete plain checklist', () => {
  const milestones = Array.from({ length: 200 }, (_, index) => ({
    id: 'step-' + index, label: 'Step ' + index, when: { bank: 'vars', index, equals: 1 },
  }));
  const common = { schema_version: 1, game: 'example', engine_id: 'test', telemetry: 'snapshot', milestones };
  const compile = options => new GameProgress(compileGameProgress('example', JSON.stringify({ ...common, ...options })));
  const linear = compile({ scoring: 'highest_stage' });
  const plain = compile({});
  milestones.at(-1).implies = milestones.slice(0, -1).map(m => m.id);
  const checklist = compile({
    completion_milestone: 'step-199',
    observations: milestones.slice(0, 101).map(m => ({ ...m, id: 'detail-' + m.id })),
  });
  for (const tracker of [linear, checklist, plain]) {
    const read = count => {
      tracker.acceptSnapshot({ engine_id: 'test' }, { banks: { vars: Array(200).fill(0).fill(1, 0, count) } });
      return tracker.report();
    };
    assert.equal(read(100).percent, 50);
    const almost = read(199);
    assert.equal(almost.completed, 199);
    assert.equal(almost.total, 200);
    assert.equal(almost.percent, 99);
    assert.equal(read(200).percent, 100);
    assert.equal(read(199).percent, 99);
    assert.equal(read(0).percent, 0);
  }
});

test('every map gives the same report from a fresh snapshot, after other states and on restore', t => {
  const games = Object.keys(index.games);
  const cases = games.flatMap(game => auditStorySnapshots(() => trackerFor(game)));
  const branches = cases.reduce((sum, entry) => sum + entry.count, 0);
  const scored = cases.filter(entry => entry.scored).length;
  t.diagnostic(`${games.length} maps, ${cases.length} rules, ${branches} synthetic cases, ` +
    `${scored} milestones, ${cases.length - scored} separate observations`);
});

const { games } = getBundledGameLibrary(JSON.parse(await readFile('scummvm-shell/games.json', 'utf8')));

test('every bundled full game has a story progress revision and an explicit winning ending', () => {
  for (const { slug, title } of games) {
    if (title.endsWith(' (Demo)')) continue;
    assert.ok(getStoryProgressRevision(index, slug, true), title);
    const { map } = trackerFor(slug);
    assert.equal(map.completion_milestone, map.milestones.at(-1).id, title);
  }
});

// Route fixtures check all detections in map order, including transient
// observations. Scoring and restoration are checked independently below.
function detections(tracker) {
  const { reached, observations } = tracker.report();
  const ids = new Set([...reached, ...observations]);
  return tracker.rules.map(m => m.id).filter(id => ids.has(id));
}

function snapshotChecks(target, initial) {
  const { slug, engineId } = games.find(game => game.target === target);
  const tracker = trackerFor(slug);
  assert.equal(getStoryProgressRevision(index, slug, false), undefined, slug);
  const read = (banks, engine_id = engineId, room_id = null) => {
    tracker.acceptSnapshot({ engine_id }, { banks, room_id, sample_time_ms: 1 });
    return tracker.report();
  };
  assert.equal(read({}, 'other').reason, 'engine_mismatch');
  assert.equal(read({}).reason, 'missing_game_variables');
  assert.deepEqual(read(initial).reached, [], slug);
  return (change, expected, room = null) => {
    const banks = structuredClone(initial);
    change(banks);
    const report = read(banks, engineId, room);
    assert.deepEqual(detections(tracker), expected, slug);
    const won = expected.includes(tracker.map.completion_milestone);
    assert.equal(report.won, won, slug);
    assert.equal(report.percent === 100, won, slug);
    const restored = read(initial);
    assert.equal(restored.won, false, slug);
    assert.deepEqual(restored.reached, [], slug);
  };
}

test('Dragon History tracks repeat searches and intermediate puzzle stages', () => {
  const vars = Array(61).fill(0);
  for (const index of [12, 38, 39, 47]) vars[index] = 1;
  const dragon = snapshotChecks('draci', { vars });
  for (const searches of [-1, 0, 1, 2, 3, 4, 5, 6, 32, 32767, 0x7fffffff]) {
    const expected = searches < 2 ? [] : searches < 5 ? ['tree'] : ['tree', 'cigar'];
    dragon(b => { b.vars[3] = searches; }, expected);
  }
  for (const gate of [1, 2, 3, 4]) {
    dragon(b => { b.vars[0] = gate; b.vars[1] = 38; }, gate === 4 ? ['winning-ending'] : [], 37);
  }
  dragon(b => { b.vars[0] = 4; b.vars[1] = 38; }, [], 0);
  for (const phase of [1, 2, 3]) {
    dragon(b => { b.vars[25] = phase; }, ['mapped-the-mountains']);
  }
  dragon(b => { b.vars[12] = 0; b.vars[24] = 4; }, ['retrieved-the-window-handle', 'found-the-old-brick']);
  dragon(b => { b.vars[5] = 2; b.vars[6] = 2; }, ['fairy-tale', 'high-shelf', 'book']);
  for (const [index, start, ids] of [
    [2, 1, ['first-ingredient', 'second-ingredient', 'soup']],
    [9, 1, ['mirror', 'cards']],
    [10, 2, ['door-clue', 'beer', 'password']],
    [20, 1, ['challenge', 'qualification']],
    [23, 1, ['first-repair', 'machine', 'bottle-permission']],
    [43, 2, ['troll', 'shirt']],
  ]) {
    for (let i = 0; i <= ids.length; i++) {
      dragon(b => { b.vars[index] = start + i - 1; }, ids.slice(0, i));
    }
  }
});

test('Drascula scopes reused flags to each chapter and retains proven prerequisites after resets', () => {
  const check = snapshotChecks('drascula', { story: { chapter: 1 }, flags: Array(50).fill(0) });
  const chapter = (number, flags, expected) => check(b => {
    b.story.chapter = number;
    for (const flag of flags) b.flags[flag] = 1;
  }, expected);
  const two = ['booking', 'chapter-2'];
  const ingredients = [...two, 'gum', 'candle', 'tissues', 'cigarettes', 'leaves', 'ingredients'];
  const three = [...ingredients, 'brew', 'chapter-3'];
  const four = [...three, 'blockade', 'chapter-4'];
  const five = [...four, 'rope', 'magpie', 'castle-key', 'castle-door', 'axe', 'branch', 'chapter-5'];
  const ready = [...five, 'bone', 'werewolf', 'screws', 'installed-screws', 'brain', 'plug', 'machine'];
  const six = [...ready, 'activation', 'chapter-6'];
  chapter(1, [34], []);
  chapter(1, [0], ['booking']);
  chapter(2, [34], [...two, 'gum']);
  chapter(2, [37], [...two, 'leaves']);
  chapter(2, [38], ingredients);
  chapter(2, [36], [...ingredients, 'brew']);
  chapter(3, [], three);
  chapter(3, [2], [...three, 'blockade']);
  chapter(4, [26, 27, 28, 13, 24], [...four, 'magpie', 'castle-key', 'castle-door', 'axe', 'branch']);
  chapter(4, [10], [...four, 'rope']);
  chapter(5, [13, 6, 8, 3], [...five, 'bone', 'werewolf', 'screws', 'installed-screws']);
  chapter(5, [4, 2], [...five, 'brain', 'plug']);
  chapter(5, [4, 3, 2], ready);
  chapter(5, [1], [...ready, 'activation']);
  chapter(6, [], six);
  chapter(6, [8, 3], [...six, 'torch', 'pendulum']);
  chapter(6, [2, 10], [...six, 'escape', 'bartender']);
  chapter(6, [6], [...six, 'drink']);
  chapter(6, [5], six);
  chapter(5, [5, 6], [...five, 'werewolf']);
  chapter(6, [5, 6], [...six, 'drink', 'winning-ending']);
});

test('Mystery House distinguishes held tools, revealed items and completed puzzles', () => {
  const item_rooms = Array(256).fill(253);
  item_rooms[13] = 4;
  item_rooms[19] = 16;
  item_rooms[45] = 40;
  item_rooms[49] = 41;
  const house = snapshotChecks('hires1', { story: { message: 0 }, vars: Array(14).fill(0), item_rooms, item_states: Array(256).fill(0) });
  const escape = ['gun', 'attacker', 'towel', 'algae', 'exposed-jewels', 'jewels'];
  const outside = b => { b.vars[11] = 1; b.item_rooms[32] = 254; };
  const victory = b => { outside(b); b.story.message = 164; };
  house(b => { b.item_states[42] = 1; b.item_rooms[42] = 3; }, ['hammer']);
  house(b => { b.item_states[32] = 1; b.item_rooms[32] = 4; b.story.message = 164; },
    ['towel', 'algae', 'exposed-jewels', 'jewels'], 1);
  house(b => { b.item_states[9] = 1; b.item_states[53] = 1; }, ['hall-note', 'dagger']);
  house(outside, escape, 1);
  house(victory, escape, 2);
  house(b => { b.story.message = 164; }, [], 1);
  house(victory, [...escape, 'winning-ending'], 1);
  house(b => { b.item_rooms[37] = 35; b.item_rooms[45] = 254; }, ['knife', 'picture', 'button', 'gun']);
  house(b => { b.item_rooms[42] = 254; b.item_rooms[15] = 254; }, ['hammer', 'water']);
  house(b => { b.item_rooms[19] = 254; }, ['candle']);
  house(b => { b.item_rooms[13] = 254; }, ['matches']);
  house(b => { b.item_rooms[18] = 254; }, ['matches', 'candle', 'lit-candle']);
  house(b => { b.item_rooms[12] = 4; b.item_rooms[21] = 16; },
    ['hammer', 'passage', 'water', 'matches', 'candle', 'lit-candle', 'fire']);
  house(b => { b.item_rooms[49] = 254; }, ['gun', 'attacker', 'attic-note']);
  house(b => { b.item_rooms[22] = 254; }, ['trunk-key']);
  house(b => { b.item_rooms[30] = 254; }, ['front-key']);
  house(b => { b.vars[10] = 1; b.vars[11] = 1; }, ['trunk-key', 'trunk', 'gun', 'attacker']);
  house(b => { b.item_rooms[32] = 21; }, ['towel', 'algae', 'exposed-jewels']);
  house(b => { b.item_rooms[32] = 254; }, ['towel', 'algae', 'exposed-jewels', 'jewels']);
});

test('bundled adventures recompute progress from saved room flags and objects', async () => {
  const lure = snapshotChecks('lure', {
    story: { endgame: 0 },
    room_flags: [0, 128, ...Array(44).fill(0)], value_fields: Array(21).fill(0),
    hotspot_flags: { 10000: 0, 10003: 0, 10019: 0, 10040: 0 },
    hotspot_rooms: { 10000: 3, 10003: 3, 10019: 258, 10040: 443 },
  });
  lure(b => { b.value_fields[10] = 1; b.value_fields[20] = 1; }, ['moved-torch', 'sack']);
  lure(b => { b.value_fields[10] = 2; b.value_fields[20] = 2; }, ['moved-torch', 'sack', 'sack-groat']);
  lure(b => { b.value_fields[15] = 1; }, []);
  lure(b => { b.value_fields[15] = 3; }, ['discovered-bricks']);
  lure(b => { b.hotspot_flags[10000] = 0x80; }, ['discovered-bottle']);
  lure(b => { b.room_flags[2] = 0x81; b.hotspot_rooms[10000] = 1000; }, ['outer-cell', 'bottle']);
  lure(b => { b.room_flags[3] = 0x80; b.room_flags[6] = 0x7f; }, ['supplies']);
  lure(b => { b.room_flags[6] = 0x81; b.room_flags[14] = 0x80; }, ['arena', 'town-hall-door']);

  lure(b => { b.room_flags[6] = 0x80; b.hotspot_rooms[10040] = 1000; }, ['arena', 'axe']);
  for (const [room, id] of [
    [7, 'sewer'], [19, 'market'], [28, 'forge'], [29, 'severed-arms'], [30, 'taidgh'],
    [31, 'town-hall'], [32, 'magpie'], [34, 'apothecary'], [36, 'lodge'], [41, 'dragon-cave'], [43, 'kitchen'],
  ]) {
    lure(b => { b.room_flags[room] = 0x20; }, [], room);
    lure(b => { b.room_flags[room] = 0xa0; }, [id], 1);
  }
  for (const [key, id] of [[10003, 'knife'], [10019, 'book'], [10040, 'axe']]) {
    lure(b => { b.hotspot_flags[key] = 0x70; }, []);
    lure(b => { b.hotspot_flags[key] = 0x90; delete b.hotspot_rooms[key]; }, ['discovered-' + id]);
    lure(b => { b.hotspot_flags[key] = 0x80; b.hotspot_rooms[key] = 1000; }, ['discovered-' + id, id]);
  }
  lure(b => { b.story.endgame = 1; }, ['winning-ending']);

  const patch = await readFile('patches/scummvm/zzzz-bundled-story-snapshots.patch', 'utf8');
  const rooms = patch.split('fields[] = {').at(-1).split('};')[0];
  const fields = [...rooms.matchAll(/\{"(\w+)", "(\w+)"\}/g)].map(([, room, field]) => room + '.' + field);
  const swordMap = trackerFor('broken-sword-2-5-the-return-of-the-templars').map;
  assert.deepEqual(fields.toSorted(), swordMap.milestones
    .filter(({ when }) => when.bank === 'room_flags').map(({ when }) => when.key).sort());
  const room_flags = Object.fromEntries(fields.map(key => [key, Number(key.endsWith('.FirstEnter'))]));
  const sword = snapshotChecks('sword25', { room_flags, story: { outro: 0 } });
  sword(b => {
    b.room_flags['Apt.FirstEnter'] = 0;
    b.room_flags['Caf.TalkedToWaitress'] = 1;
    b.room_flags['Uba.AcceptedDogQuest'] = 1;
  }, ['entered-the-apartment', 'spoke-to-the-waitress', 'agreed-to-find-the-dog']);
  sword(b => { b.story.outro = 1; }, ['winning-ending']);
  sword(b => { b.room_flags['Frn.FirstEnter'] = 0; b.room_flags['Bru.SmashedBrick'] = 1; }, ['newspaper-office', 'brick']);
});

test('CGE and CGE2 distinguish carried objects from used ones in the bundled intro saves', async () => {
  // Locate a known sprite by filename so a different thumbnail or header won't shift the records.
  for (const [game, filename, nameOffset, stride, pickups, other] of [
    ['soltys', '02korba', 22, 39, {
      3007: 'newspaper', 11105: 'net', 12109: 'ladder', 13012: 'key', 14008: 'gloves',
      18003: 'axe', 19003: 'handle', 23011: 'rail', 23012: 'rake',
    }, '1105'],
    ['sfinx', '01cuki', 39, 48, {
      '1:22': 'candy', '6:1': 'carpet', '23:214': 'alien', '24:19': 'suspenders',
    }, '3:11'],
  ]) {
    const save = gunzipSync(await readFile(`scummvm-shell/launcher/skip-intro/${game}/${game}.001`));
    const offset = save.indexOf(filename) - nameOffset;
    assert.ok(offset >= 0, filename);
    const sprite_scenes = {};
    for (let i = offset; i + 2 < save.length; i += stride) {
      const ref = save.readUInt16LE(i);
      sprite_scenes[game === 'soltys' ? ref : `${ref >> 8}:${ref & 255}`] = save.readInt8(i + 2);
    }
    const check = snapshotChecks(game, { sprite_scenes, flags: [0, 0, 0, 0] });
    if (game === 'soltys') {
      check(b => { b.sprite_scenes[1106] = -1; }, ['bone']);
      check(b => { b.flags[2] = 1; }, []);
      check(b => { b.flags[3] = 1; }, ['winning-ending']);
    } else {
      check(b => { b.sprite_scenes['17:2'] = -1; }, ['sieve']);
      check(b => { b.sprite_scenes['3:16'] = 0; }, []);
      check(b => { b.sprite_scenes['3:16'] = -1; }, ['sand']);
      assert.equal(sprite_scenes['24:17'], -1);
      const reunion = b => { b.sprite_scenes['23:214'] = -1; b.sprite_scenes['24:17'] = 24; };
      check(b => { b.sprite_scenes['24:17'] = 24; }, [], 24);
      check(reunion, ['take-alien', 'alien'], 23);
      check(reunion, ['take-alien', 'alien', 'winning-ending'], 24);
    }
    check(b => { b.sprite_scenes[other] = 0; }, []);
    for (const [key, id] of Object.entries(pickups)) {
      assert.ok(sprite_scenes[key] > 0, key);
      check(b => { b.sprite_scenes[key] = 0; }, [`take-${id}`]);
      check(b => { b.sprite_scenes[key] = -1; }, [`take-${id}`, id]);
    }
  }
});

test('Nippon Safes interprets shared flags per character and keeps finished parts', () => {
  const location_flags = { fognecelle: 0, cella1: 0, cella2: 0, cella4: 0, piazzale1: 0, piazzale2: 0 };
  const check = snapshotChecks('nippon-amiga', {
    location_flags, global_flag_word: [0], intgrotta_flags: [0], story: { character: 1, parts: 0, credits: 0 },
  });
  const dino = ['mr-y', 'sumo-contract', 'ticket', 'job-offer', 'newspaper', 'magnet', 'dino-story'];
  const donna = ['cd', 'warrant', 'exchange', 'donna-story'];
  const doug = [
    'placed-explosive', 'crypt-key', 'doug-warrant', 'intercom', 'guru', 'took-mat', 'took-bowl',
    'placed-mat', 'placed-bowl', 'trapped-bird', 'bird', 'buddha', 'took-sheet', 'took-rope', 'parachute', 'doug-story',
  ];
  check(b => { b.location_flags.cella1 = 25; }, []);
  check(b => {
    b.story.character = 3;
    Object.assign(b.location_flags, { fognecelle: 5, cella1: 25, piazzale2: 49 });
  }, ['placed-explosive', 'took-mat', 'took-bowl', 'placed-mat', 'placed-bowl']);
  check(b => {
    b.story.character = 3;
    Object.assign(b.location_flags, { cella4: 3, cella2: 3, piazzale1: 7, piazzale2: 305 });
  }, ['took-mat', 'placed-mat', 'placed-bowl', 'trapped-bird', 'took-sheet', 'took-rope']);
  // A shared bit can mean different actions or no checkpoint at all.
  for (const [bit, ...expected] of [
    [0, 'switches', null, 'letter'], [1, null, 'safe', null], [3, 'coin', null, null],
    [5, 'mr-y', null, null], [6, null, null, 'beer'], [9, null, 'salon-sign', null],
    [11, 'sumo-contract', null, null], [12, 'beans', 'makeover', null], [14, null, 'autograph', null], [15, 'job-offer', null, 'crypt-key'],
    [16, 'newspaper', null, 'doug-warrant'], [17, null, null, 'guru'],
    [22, null, 'magazine', null], [23, 'vault', null, 'cigars'],
  ]) {
    for (const [i, id] of expected.entries()) {
      check(b => { b.story.character = i + 1; b.global_flag_word[0] = 1 << bit; }, id ? [id] : []);
    }
  }
  check(b => { b.global_flag_word[0] = 0x190000; }, ['newspaper']);
  check(b => { b.story.character = 2; b.global_flag_word[0] = 0x190000; }, ['cd']);
  check(b => { b.story.character = 3; b.global_flag_word[0] = 0x100000; }, ['bird']);
  check(b => { b.story.character = 3; b.global_flag_word[0] = 0x80000; }, ['parachute']);
  check(b => { b.global_flag_word[0] = 0x2000; }, ['ticket']);
  check(b => { b.story.character = 2; b.story.parts = 1; b.global_flag_word[0] = 0x2000; }, [...dino, 'warrant']);
  check(b => { b.story.character = 3; b.story.parts = 2; b.global_flag_word[0] = 0x200000; }, [...donna, 'buddha']);
  check(b => { b.story.credits = 1; }, []);
  check(b => { b.story.parts = 7; }, [...dino, ...donna, ...doug]);
  check(b => { b.intgrotta_flags[0] = 15; }, []);
  const inserts = ['place-magnet', 'place-buddha', 'place-katana'];
  for (let flags = 0; flags < 16; flags++) {
    const placed = inserts.filter((_, i) => flags & (2 << i));
    check(b => {
      b.story.character = 0;
      b.story.parts = 7;
      b.intgrotta_flags[0] = flags;
    }, [...dino, ...donna, ...doug, ...placed]);
  }
  // The shared credits have no active playable character.
  check(b => { b.story = { character: 0, parts: 7, credits: 1 }; }, [...dino, ...donna, ...doug, 'final']);
});

function zorkObjects(target = 'zork3') {
  const size = { zork1: 251, zork2: 252, zork3: 229 }[target];
  const zcode_attributes = Array(size).fill(0);
  // Only these checks depend on INVISIBLE being set before discovery.
  if (target === 'zork2') for (const id of [56, 57, 172]) zcode_attributes[id] = 4;
  if (target === 'zork3') zcode_attributes[171] = 4;
  return { zcode_attributes, zcode_parents: Array(size).fill(0) };
}

test('Zork discovery flags belong to one story image and survive leaving the room or dropping an item', () => {
  for (const [target, checksum, object, mask, id] of [
    ['zork1', 0x72ef, 203, 0x10, 'discovered-kitchen'],
    ['zork2', 0x0ac1, 77, 0x10, 'picked-up-the-lamp'],
    ['zork3', 0x97c5, 62, 0x800, 'discovered-junction'],
  ]) {
    const check = snapshotChecks(target, {
      zcode_status: { score: 0, checksum, pc: 0, caller_pc: 0 }, ...zorkObjects(target),
    });
    check(b => { b.zcode_attributes[object] |= mask; }, [id]);
    check(b => { b.zcode_attributes[object] |= mask; b.zcode_status.checksum++; }, []);
  }
});

test('Zork III reads the bundled object table independently of potential', () => {
  const check = snapshotChecks('zork3', {
    zcode_status: { score: 0, checksum: 0x97c5, pc: 0, caller_pc: 0 }, ...zorkObjects(),
  });
  for (const [object, id] of [
    [30, 'staff'], [38, 'amulet'], [6, 'key'], [64, 'cloak'], [65, 'hood'], [81, 'ring'], [199, 'book'],
  ]) {
    check(b => { b.zcode_parents[object] = 118; }, [id]);
    check(b => { b.zcode_attributes[object] = 0x800; }, [id]);
    const state = { zcode_status: { score: 0, checksum: 0x97c5, pc: 0, caller_pc: 0 }, ...zorkObjects() };
    state.zcode_parents[object] = 118;
    assert.deepEqual(readState('zork-iii-the-dungeon-master', state).observations, [id]);
    state.zcode_parents[object] = 63;
    state.zcode_attributes[object] = 0x800;
    assert.deepEqual(readState('zork-iii-the-dungeon-master', state).reached, [id]);
    check(b => { b.zcode_parents[object] = 119; }, []); // ME is not ADVENTURER.
    check(b => { b.zcode_parents[object] = 118; b.zcode_status.checksum++; }, []);
  }
  for (const [object, bit, id] of [
    [215, 0x800, 'lamp'], [28, 0x10, 'chest'], [173, 0x800, 'mirror'],
    [161, 0x10, 'bronze-door'], [54, 0x800, 'cliff-ledge'], [172, 0x800, 'button-room'], [153, 0x800, 'parapet'],
  ]) {
    check(b => { b.zcode_attributes[object] = bit; }, [id]);
    check(b => { b.zcode_attributes[object] = bit; b.zcode_status.checksum++; }, []);
  }
  check(b => { b.zcode_attributes[193] = 0x800; },
    ['staff', 'amulet', 'key', 'cloak', 'hood', 'ring', 'book', 'dungeon']);
  check(b => { b.zcode_attributes[193] = 0x800; b.zcode_status.checksum++; }, []);
  check(b => { b.zcode_attributes[171] = 0; }, ['secret-door']);
  check(b => { b.zcode_attributes[171] = 0x10; }, ['secret-door', 'opened-secret-door']);
  check(b => { b.zcode_attributes[171] = 0x14; }, []);
});

test('Zork uses signed native score thresholds and never infers a win from points', () => {
  for (const [target, checksum, pc, victory, death, thresholds] of [
    ['zork1', 0x72ef, 0x75ac, 0xab18, 0x10e3a, [1, 26, 51, 76, 101, 126, 151, 176, 201, 226, 251, 276, 301, 316, 331, 341, 350]],
    ['zork2', 0x0ac1, 0x753e, 0xb694, 0xd345, [1, 21, 41, 61, 81, 101, 121, 141, 161, 181, 201, 221, 241, 261, 281, 301, 321, 341, 361, 381, 400]],
    ['zork3', 0x97c5, 0x7564, 0xd08c, 0xeae4, [1, 2, 3, 4, 5, 6, 7]],
  ]) {
    const check = snapshotChecks(target, {
      zcode_status: { score: 0, checksum, pc: 0, caller_pc: 0 },
      ...zorkObjects(target),
    });
    const ids = [];
    for (let score = -1; score <= thresholds.at(-1); score++) {
      if (thresholds.includes(score)) ids.push(score === 1 && target !== 'zork3' ? 'first-points' : `score-${score}`);
      check(b => { b.zcode_status.score = score; }, ids);
    }
    // The ending prompt is shared. Its return address identifies the winning caller.
    const end = (b, caller_pc) => Object.assign(b.zcode_status, { pc, caller_pc, score: thresholds.at(-1) });
    check(b => end(b, death), ids);
    check(b => { end(b, victory); b.zcode_status.checksum++; }, ids);
    check(b => { end(b, victory); b.zcode_status.pc++; }, ids);
    check(b => end(b, victory), [...ids, 'winning-ending']);
    check(b => { end(b, victory); b.zcode_status.score = 1; }, [ids[0], 'winning-ending']);
  }
});

test('observations cannot be prerequisites for a checkpoint or a win', () => {
  const scene = { id: 'scene', label: 'In the room', when: { room_id: 7 } };
  const milestone = { id: 'solved', label: 'Solved puzzle', when: { bank: 'vars', index: 1, equals: 1 } };
  const win = { id: 'win', label: 'Won', when: { room_id: 8 } };
  const compile = (first, last, observation = scene) => compileGameProgress('example', JSON.stringify({
    schema_version: 1, game: 'example', engine_id: 'agi', telemetry: 'snapshot',
    completion_milestone: 'win', milestones: [first, last], observations: [observation],
  }));
  assert.throws(() => compile({ ...milestone, implies: ['scene'] }, win), /Invalid implied/);
  assert.throws(() => compile(milestone, { ...win, when: { milestone: 'scene' } }), /optional observations/);
  assert.throws(() => compile(milestone, win, { ...scene, id: 'solved' }), /milestone ID/);
});

test('EcoQuest II reads the persistent camp flags and ignores region-local awards', () => {
  const game = 'ecoquest-ii-lost-secret-of-the-rainforest';
  const globals = Object.assign(Array(130).fill(0), { 12: 1, 111: 0x6000, 112: 4, 113: 0xd8, 114: 14 });
  assert.deepEqual(readState(game, { globals }).reached, []);
  globals[110] = 0x00f8;
  const camp = readState(game, { globals }, 530);
  assert.deepEqual(camp.reached, ['pulled-rug', 'opened-camp-safe', 'opened-suitcase', 'lowered-rope', 'displayed-password']);
  assert.deepEqual(camp.observations, ['camp-escape']);
  const later = readState(game, { globals }, 880);
  assert.deepEqual(later.reached, camp.reached);
  assert.equal(later.percent, camp.percent);
  assert.deepEqual(later.observations, ['rainforest-village']);
});

test('EcoQuest II counts individual E-corder scans and excludes the automatic introduction', () => {
  const game = 'ecoquest-ii-lost-secret-of-the-rainforest';
  const globals = Array(130).fill(0);
  globals[126] = 4; // Entry 45
  assert.deepEqual(readState(game, { globals }).reached, []);
  globals[124] = 0x6000; // Two scans in one group
  globals[126] |= 2; // Entry 46
  globals[129] = 0x2000; // Entry 82
  assert.deepEqual(readState(game, { globals }).reached, [
    'ecorder-stilt-root', 'ecorder-forest-floor', 'ecorder-river-traffic', 'ecorder-fountain',
  ]);
  globals.fill(0xffff, 124);
  assert.equal(readState(game, { globals }).reached.filter(id => id.startsWith('ecorder-')).length, 81);
});

test('Police Quest IV reads puzzle awards independently of the day and general flags', () => {
  const game = 'police-quest-iv-open-season';
  const globals = Array(180).fill(0);
  globals[114] = 0xffff;
  assert.equal(readState(game, { globals }).reason, 'missing_game_variables');
  const puzzle_flags = Array(8).fill(0);
  assert.deepEqual(readState(game, { globals, puzzle_flags }).reached, []);
  puzzle_flags[6] = 0x0018; // Trunk and case in the opening crime scene
  assert.deepEqual(readState(game, { globals, puzzle_flags }, 100).reached, ['opened-trunk', 'took-evidence-case']);
  puzzle_flags[6] = 0x0009; // 108 and 111
  puzzle_flags[0] = 0x0002; // 14
  assert.deepEqual(readState(game, { globals, puzzle_flags }, 420).reached,
    ['took-evidence-case', 'got-apple', 'showed-badge']);
});

test('Mixed-Up Fairy Tales restores each unfinished story independently', () => {
  const game = 'mixed-up-fairy-tales';
  const globals = Array(251).fill(0);
  const properties = { '91:9482:5': 0, '91:9520:5': 0, '91:9558:5': 0, '91:9596:5': 0, '91:9634:5': 0 };
  const read = room => readState(game, { globals, object_properties: properties }, room);
  assert.deepEqual(read(240).reached, []);
  properties['91:9596:5'] = 1;
  assert.deepEqual(read(230).reached, ['began-snow-white']);
  properties['91:9520:5'] = 2;
  assert.deepEqual(read(130).reached, ['began-jack', 'returned-beans', 'began-snow-white']);
  delete properties['91:9596:5'];
  assert.equal(read(130).reason, 'missing_game_variables');
});

test('Code-Name Iceman retains the submarine stage into Tunisia', () => {
  const game = 'code-name-iceman';
  const globals = Array(144).fill(0);
  const iceman = { suit_room: -1, dive_started: 0 };
  const tunisia = ['submarine', 'storage-key', 'scuba-gear', 'launched-dive', 'arrived-in-tunisia'];
  for (const [phase, ids] of [[1, []], [2, ['submarine']], [3, tunisia]]) {
    globals[101] = phase;
    assert.deepEqual(readState(game, { globals, iceman, inventory_values: Array(18).fill(-1) }).reached, ids);
  }
});

test('Iceman scopes one-time inventory awards to the chapter that owns each slot', () => {
  const game = 'code-name-iceman';
  const read = (stage, values, suit_room = -1, dive_started = 0) => readState(game, {
    iceman: { suit_room, dive_started },
    globals: { 12: 0, 101: stage, 142: 0, 143: 0 }, inventory_values: values,
  });
  const start = [1, 5, 1, 1, 1, 1, 1, ...Array(11).fill(-1)];
  assert.deepEqual(read(1, start).reached, []);
  assert.deepEqual(read(2, Object.assign([...start], { 1: 0 })).reached, ['took-microfilm', 'submarine']);
  const key = Object.assign([...start], { 5: 0 });
  assert.deepEqual(read(1, key).reached, []);
  assert.deepEqual(read(2, key).reached, ['submarine', 'storage-key']);
  assert.deepEqual(read(2, key, 38).reached, ['submarine', 'storage-key', 'scuba-gear']);
  assert.deepEqual(read(2, key, -1, 1).reached, ['submarine', 'storage-key', 'scuba-gear', 'launched-dive']);
  const awards = Object.assign([...start], { 0: 0, 2: 0, 8: 0, 14: 0 });
  assert.deepEqual(read(2, awards).reached, ['navy-id', 'briefing-envelope', 'submarine']);
  assert.deepEqual(read(3, awards).reached, ['navy-id', 'briefing-envelope', 'submarine',
    'storage-key', 'scuba-gear', 'launched-dive', 'arrived-in-tunisia', 'got-note', 'got-tranquilizer']);
  assert.equal(read(3, undefined).reason, 'missing_game_variables');
});

test('one saved outcome does not also award its former location checks', () => {
  const cases = [
    ['king-s-quest-iv-the-perils-of-rosella', { 102: 1, 160: 1 }, ['cleaned-cottage']],
    ['king-s-quest-v-absence-makes-the-heart-go-yonder', { 132: 0x8000 }, ['used-peas']],
    ['king-s-quest-vi-heir-today-gone-tomorrow', { 137: 0x1000 }, ['oracle-water']],
  ];
  for (const [game, values, expected] of cases) {
    const globals = Object.assign(Array(256).fill(0), values);
    assert.deepEqual(readState(game, { globals }).reached, expected, game);
  }
  const game = 'leisure-suit-larry-6-shape-up-or-slip-out';
  const globals = { 12: 1, 175: 1 };
  const puzzle_flags = Array(19).fill(0);
  assert.deepEqual(readState(game, { globals, puzzle_flags }).reached, []);
  puzzle_flags[16] = 0x8080;
  assert.deepEqual(readState(game, { globals, puzzle_flags }).reached,
    ['spoke-to-shamara', 'shared-champagne-with-shamara']);
  puzzle_flags[16] = 0x4000;
  assert.deepEqual(readState(game, { globals, puzzle_flags }).reached, ['gave-shamara-the-bracelet']);
});

test('score bands and positive signed counter thresholds must be bounded', () => {
  const compile = predicate => compileGameProgress('example', `
schema_version: 1
game: example
engine_id: glk
telemetry: snapshot
variables:
  score: { bank: zcode_status, key: score }
milestones:
  - id: rank
    label: Rank
    when: { variable: score, ${predicate} }
`);
  assert.deepEqual(compile('between: [1, 3]').milestones[0].when.one_of, [1, 2, 3]);
  assert.throws(() => compile('between: [2, 1]'));
  assert.throws(() => compile('between: [0, 128]'));
  for (const value of [-1, 0, 1.5, 0x80000000]) {
    assert.throws(() => compile(`at_least: ${value}`));
  }
  assert.equal(compile('at_least: 1').milestones[0].when.any.length, 31);
  assert.deepEqual(compile('at_least: 2147483647').milestones[0].when.any, [
    { bank: 'zcode_status', key: 'score', mask: -1, equals: 0x7fffffff },
  ]);
});

function mansionState(values = {}) {
  return {
    scumm_vars: Object.assign(Array(256).fill(0), values),
    object_state: Object.assign(Array(780).fill(0), { 53: 4, 136: 4 }),
  };
}

test('home story progress retains a verified milestone per copy and revision', async () => {
  const slug = 'maniac-mansion';
  const version = 'source:amiga-copy';
  const revision = getStoryProgressRevision(index, slug, false);
  assert.equal(revision, index.games[slug].revision);
  assert.equal(getStoryProgressRevision(index, 'flight-of-the-amazon-queen', false), undefined);
  const identity = { engine_id: 'scumm', game_id: 'maniac', index_md5: 'e781230da44a44e2f0770edb2b3b3633' };
  const snapshot = { schema_version: 1, room_id: 30, room_ready: true, sample_time_ms: 1,
    banks: { ...mansionState(), running_scripts: Array(64).fill(0) } };
  const events = new Map();
  let tick;
  const scope = {
    localStorage: memoryStorage(),
    indexedDB: indexedDbFixture(),
    dispatchEvent() {},
    setInterval(callback) { tick = callback; return 1; },
    clearInterval() { tick = undefined; },
    addEventListener: (type, callback) => events.set(type, callback),
    removeEventListener: type => events.delete(type),
  };
  const frame = { contentWindow: { scummwebTelemetry: { read: () => ({ identity, snapshot }) } } };
  const progress = async (copy = version, mapRevision = revision) => {
    const story = (await readLocalActivity(scope)).get(copy)?.story;
    return story?.slug === slug && story.revision === mapRevision ? story.percent : null;
  };
  const stop = observeStoryProgress(scope, frame, { version, slug, revision }, async (...args) => createTracker(...args));
  await Promise.resolve();
  assert.equal(await progress(), 0, 'The current lab room is only an observation');
  snapshot.banks.scumm_vars[138] = 1;
  snapshot.sample_time_ms++;
  tick();
  const entrancePercent = Math.round(100 / trackerFor(slug).report().total);
  assert.equal(await progress(), entrancePercent);
  assert.equal(await progress('source:other-copy'), null);
  assert.equal(await progress(version, 'old-revision'), null);
  snapshot.room_id = 2;
  snapshot.banks.scumm_vars[138] = 0;
  snapshot.sample_time_ms++;
  tick();
  assert.equal(await progress(), entrancePercent, 'The library retains the best measured progress after restoring an earlier save');
  snapshot.banks.running_scripts[63] = 1;
  snapshot.sample_time_ms++;
  events.get('pagehide')();
  assert.equal(await progress(), 100);
  identity.index_md5 = 'f'.repeat(32);
  snapshot.sample_time_ms++;
  tick();
  assert.equal(await progress(), null, 'a reconnected copy with another edition clears stale progress');
  stop();
  assert.equal(tick, undefined);
  assert.equal(events.size, 0);
});

test('Queen rebuilds the crossing and credits solely from the current snapshot', () => {
  const tracker = trackerFor('flight-of-the-amazon-queen');
  const read = (room_id, values = {}) => {
    const game_state = Object.assign(Array(211).fill(0), values);
    tracker.acceptSnapshot({ engine_id: 'queen' }, { room_id, banks: { game_state } });
    return tracker.report();
  };
  const six = { 3: 1, 101: 1, 123: 2, 41: 2, 67: 2, 105: 1 };
  assert.deepEqual(read(67, six).reached, ['hotel-escape', 'distracted-piranhas', 'cut-lily-stem',
    'jungle-crossing', 'amazon-rescue', 'sloth-island', 'temple', 'bypassed-valley-dinosaur', 'valley']);
  assert.equal(tracker.report().percent, 21, 'Late milestones do not imply unrelated temple or Floda puzzles');
  assert.deepEqual(read(70).reached, []);
  assert.equal(read(21, { 101: 1 }).reached.at(-1), 'jungle-crossing');
  assert.deepEqual(read(21).reached, [], 'A previous write cannot prove a crossing after restore');
  assert.equal(read(110, six).won, false, 'Credits without Frank’s confrontation do not count');
  assert.equal(read(110, { ...six, 157: 1 }).percent, 100);
  assert.equal(tracker.report().completed, 11);
  assert.equal(read(70).won, false);
});

test('Queen saves score the saved state from a native checkpoint format', async () => {
  const fixture = await readFile(new URL('../scummvm-shell/launcher/skip-intro/queen/queen.s00', import.meta.url));
  const identity = { engine_id: 'queen', game_id: 'queen' };
  const tracker = trackerFor('flight-of-the-amazon-queen');
  const opening = await readQueenSaveSnapshot(fixture.toString('base64'));
  assert.equal(opening.room_id, 70);
  tracker.acceptSnapshot(identity, opening);
  assert.equal(tracker.report().percent, 0);

  const save = gunzipSync(fixture);
  save.writeUInt16BE(21, 8766);
  save.writeInt16BE(1, 22440 + 3 * 2); // The crash site removes hotel items and sets native slot 3.
  save.writeInt16BE(-2, 22440 + 34 * 2);
  for (const encoded of [save, gzipSync(save), deflateSync(save)]) {
    const snapshot = await readQueenSaveSnapshot(encoded.toString('base64'));
    assert.equal(snapshot.room_id, 21);
    assert.equal(snapshot.banks.game_state[34], -2);
    tracker.acceptSnapshot(identity, snapshot);
    assert.equal(tracker.report().percent, 2);
  }
  const v0 = Buffer.concat([save.subarray(0, -36), save.subarray(-2)]);
  v0.writeUInt32BE(0, 4);
  v0.writeUInt32BE(v0.length - 48, 12);
  assert.equal((await readQueenSaveSnapshot(v0.toString('base64'))).banks.game_state[3], 1);
  assert.equal(await readQueenSaveSnapshot(save.subarray(0, -1).toString('base64')), null);
  assert.equal(await readQueenSaveSnapshot(gzipSync(Buffer.alloc(24655)).toString('base64')), null);
  save.writeUInt32BE(2, 4);
  assert.equal(await readQueenSaveSnapshot(save.toString('base64')), null);
});

test('Last Crusade rebuilds the library, castle and credits from independent snapshots', () => {
  const tracker = trackerFor('indiana-jones-and-the-last-crusade');
  const identity = { engine_id: 'scumm', game_id: 'indy3', index_md5: '9c0fee288ad564a7d25ec3e841810d79' };
  function read(room_id, values = {}, game = identity) {
    const banks = { scumm_vars: Object.assign(Array(100).fill(0), values), object_state: Array(157).fill(0) };
    tracker.acceptSnapshot(game, { room_id, banks });
    return tracker.report();
  }
  const grail = { 94: 1, 95: 8 };
  assert.equal(read(94, grail, { ...identity, index_md5: '0'.repeat(32) }).reason, 'edition_mismatch');
  assert.equal(read(94, { ...grail, 99: 2 }).won, false, 'Indy dies at the seal');
  assert.equal(read(82, { ...grail, 99: 4 }).won, false, 'The previous credits room is stale');
  assert.equal(read(94, { ...grail, 99: 4 }).won, true);
  assert.equal(read(94, { 99: 4 }).won, false, 'The previous Grail outcome is stale');
  assert.deepEqual(read(35).observations, ['reached-airport']);
  assert.equal(read(36).percent, 0);
  assert.deepEqual(read(22).observations, []);
  assert.deepEqual(read(22, { 93: 2 }).reached, ['venice-library', 'library-conversation']);
  assert.deepEqual(read(22, { 95: 0x20 }).reached, ['castle-brunwald']);
  assert.deepEqual(read(22, { 94: 0x100 }).reached, ['castle-brunwald', 'inside-castle']);
  assert.deepEqual(read(22, { 94: 0x80 }).reached, ['venice-library', 'venice-catacombs', 'read-venice-shield']);
  assert.deepEqual(read(22, { 92: 0x8000 }).reached, ['castle-brunwald', 'inside-castle', 'found-henry', 'henry-out-of-cell']);
  assert.equal(tracker.nextMilestone, null, 'The castle route must not prescribe the airport branch');
  assert.deepEqual(read(22).reached, []);
  assert.equal(read(84, { 93: 0x4200, 95: 1 }).reached.at(-1), 'passed-first-trial');
  assert.equal(read(85, { 93: 0x4200, 95: 3 }).reached.at(-1), 'passed-second-trial');
});

test('Fate of Atlantis tracks shared milestones and requires the surviving ending', () => {
  const tracker = trackerFor('indiana-jones-and-the-fate-of-atlantis');
  const identity = { engine_id: 'scumm', game_id: 'atlantis', index_md5: '182344899c2e2998fca0bebcd82aa81a' };
  const bits = Array(81).fill(0);
  const objects = Array(937).fill(0);
  const globals = Array(239).fill(0);
  function accept(room_id, game = identity) {
    const banks = { scumm_bit_bytes: bits, object_state: objects, scumm_vars: globals };
    tracker.acceptSnapshot(game, { room_id, banks });
  }

  accept(48, { ...identity, index_md5: '0'.repeat(32) });
  assert.equal(tracker.report().reason, 'edition_mismatch');
  accept(68);
  assert.equal(tracker.report().completed, 0);
  for (const [bit, id] of [[462, 'crete-labyrinth'], [488, 'labyrinth-map-room'], [509, 'outer-ring'],
    [609, 'canal'], [580, 'middle-ring'], [645, 'inner-ring']]) {
    bits[bit >> 3] = 1 << (bit % 8);
    accept(68);
    assert.ok(tracker.report().reached.includes(id), id);
    bits.fill(0);
  }
  bits[9] = 0x81;
  accept(10);
  assert.deepEqual(tracker.report().reached, ['new-york-theater']);
  bits[22] = 0x04;
  accept(77);
  assert.deepEqual(tracker.report().reached, ['new-york-theater', 'opened-tikal-tomb']);
  bits[23] = 0x04;
  accept(26);
  assert.ok(tracker.report().reached.includes('thawed-iceland-eel'));
  bits[26] = 0x14;
  accept(1);
  assert.equal(tracker.report().latest_milestone, "Read Plato's Lost Dialogue");
  globals[238] = 2;
  accept(1);
  assert.equal(tracker.report().reached.at(-1), 'chose-story-path');
  accept(51);
  assert.deepEqual(tracker.report().observations, ['crete-labyrinth']);
  accept(48);
  assert.ok(tracker.report().observations.includes('atlantis'));
  objects[582] = 1;
  accept(98);
  assert.equal(tracker.report().reached.at(-1), 'opened-airlock', 'The airlock exit persists across saves');
  objects[412] = 2;
  accept(36);
  assert.ok(tracker.report().reached.includes('restored-orichalcum-factory'));
  assert.ok(tracker.report().reached.includes('outer-ring'), 'An installed wheel proves earlier entry after restore');
  assert.ok(!tracker.report().reached.includes('dived-toward-atlantis'), 'Atlantis has a route through the Crete subway');
  accept(46);
  assert.ok(tracker.report().observations.includes('canal'));
  accept(94);
  assert.ok(tracker.report().observations.includes('middle-ring'));
  accept(55);
  assert.ok(tracker.report().observations.includes('inner-ring'));
  accept(23);
  assert.ok(tracker.report().observations.includes('colossus'));
  objects[264] = 3;
  accept(23);
  assert.equal(tracker.report().reached.at(-1), 'loaded-god-machine-disks');
  for (const stone of ['found-sunstone', 'found-moonstone', 'found-worldstone']) {
    assert.ok(tracker.report().reached.includes(stone), stone);
  }
  accept(24);
  assert.equal(tracker.report().won, false, 'Death is not an escape');
  accept(96);
  assert.equal(tracker.report().won, false, 'The ending room alone cannot grant completion');
  bits[4] = 0x10;
  accept(25);
  assert.equal(tracker.report().won, false, 'Starting the escape cannot grant completion');
  accept(96);
  assert.equal(tracker.report().percent, 100);
  assert.equal(tracker.nextMilestone, null);

  bits.fill(0);
  objects.fill(0);
  accept(68);
  assert.equal(tracker.report().completed, 0);
  accept(66);
  assert.ok(tracker.report().observations.includes('dived-toward-atlantis'));
  accept(82);
  assert.ok(tracker.report().observations.includes('dived-toward-atlantis'));
});

test('DreamWeb scores keyed snapshots and rebuilds progress after a restore', () => {
  const tracker = trackerFor('dreamweb');
  const identity = { engine_id: 'dreamweb', game_id: 'dreamweb' };
  const start = { progressPoints: 0, watchOn: 0, shadesOn: 0, beenMugged: 0, talkedToSparky: 0, card1Money: 0, talkedToAttendant: 0,
    talkedToBoss: 0, gunPassFlag: 0, talkedToRecep: 0, cardPassFlag: 0,
    rockstarDead: 0, generalDead: 0, sartainDead: 0, aideDead: 0,
    canMoveAltar: 0, manDead: 0, madmanFlag: 0 };
  let sampleTime = 0;
  const initialTravel = [1, 1, 0, 1, ...Array(12).fill(0)];
  const empty = Array(448).fill(0);
  const accept = (room_id, vars, travel = initialTravel, removed = empty, target = tracker) =>
    target.acceptSnapshot(identity, { room_id, sample_time_ms: ++sampleTime,
      banks: { game_vars: vars, travel, removed_set_objects: removed } });

  // One word spans the first six cart swaps. The next contains the last two and the launch.
  const early = empty.with(26 * 8 + 3, 0x0400);
  const late = early.with(26 * 8 + 3, 0xfc00).with(26 * 8 + 4, 7);
  const loaded = Array.from({ length: 8 }, (_, i) => `cart-rock-${i + 1}`);
  accept(26, start, initialTravel, empty.with(25 * 8 + 3, 0x0400).with(46 * 8, 5));
  assert.deepEqual(tracker.report().reached, []);
  accept(26, start, initialTravel, late.with(26 * 8 + 4, 3));
  assert.deepEqual(tracker.report().reached, loaded);
  for (const [changes, ids] of [[late, [...loaded, 'used-cart']], [early, ['cart-rock-1']], [empty, []]]) {
    for (const target of [tracker, trackerFor('dreamweb')]) {
      accept(24, start, initialTravel, changes, target);
      assert.deepEqual(target.report().reached, ids);
      assert.equal(target.report().percent, Math.round(100 * ids.length / 58));
    }
  }
  accept(14, { ...start, madmanFlag: 1 });
  assert.equal(tracker.report().won, true);
  accept(14, start, initialTravel, []);
  assert.equal(tracker.report().reason, 'missing_game_variables');

  for (const [slot, id] of [
    [2, 'louis-flat'], [4, 'pool-hall'], [5, 'regency'], [6, 'industries'], [7, 'chapel-house'],
    [8, 'studio'], [9, 'church'], [10, 'alley'], [11, 'car-park'], [12, 'creek'], [13, 'boathouse'],
  ]) {
    accept(0, start, initialTravel.with(slot, 1));
    const replaced = { 10: 'regency', 11: 'industries', 12: 'boathouse' }[slot];
    assert.deepEqual(tracker.report().reached, replaced ? [replaced, id] : [id]);
  }
  accept(24, { ...start, generalDead: 1, sartainDead: 1 });
  assert.deepEqual(tracker.report().reached, ['studio', 'sterling', 'sartain']);

  accept(0, { ...start, manDead: null });
  assert.equal(tracker.report().reason, 'missing_game_variables');
  accept(0, start);
  assert.equal(tracker.report().completed, 0);
  accept(23, { ...start, talkedToAttendant: 1, talkedToBoss: 1 });
  assert.deepEqual(tracker.report().reached, ['pool-hall-contact', 'spoke-to-silverman']);
  const funded = { ...start, beenMugged: 1, talkedToSparky: 1, card1Money: 12432 };
  accept(8, funded);
  assert.equal(tracker.report().completed, 3);
  const paid = { ...funded, talkedToAttendant: 1, talkedToBoss: 1, gunPassFlag: 1, card1Money: 10432 };
  accept(23, paid);
  assert.equal(tracker.report().completed, 6, 'Payment is distinct from the gun release');
  accept(0, { ...paid, gunPassFlag: 2, talkedToRecep: 1, cardPassFlag: 1 });
  assert.equal(tracker.report().completed, 9, 'Payment is distinct from the hotel keycard');
  accept(0, { ...paid, gunPassFlag: 2, talkedToRecep: 1, cardPassFlag: 2, card1Money: 2132 });
  assert.equal(tracker.report().completed, 10);
  accept(24, { ...start, rockstarDead: 1, generalDead: 2, sartainDead: 2 });
  assert.deepEqual(tracker.report().reached, ['crane', 'studio', 'sterling', 'after-sterling', 'sartain', 'after-sartain'],
    'Aftermath states count without supplying unrelated early milestones');
  const altar = { ...start, rockstarDead: 1, generalDead: 2, sartainDead: 2, aideDead: 1, canMoveAltar: 1 };
  accept(9, altar);
  assert.equal(tracker.report().completed, 8);
  accept(14, { ...altar, manDead: 2 });
  assert.equal(tracker.report().completed, 8);
  assert.deepEqual(tracker.report().observations, ['subway']);
  assert.equal(tracker.report().won, false);
  accept(14, { ...altar, madmanFlag: 1 });
  assert.equal(tracker.report().percent, 100);
  accept(9, altar);
  assert.equal(tracker.report().completed, 8, 'Loading before the subway drops credit for later milestones');
  accept(0, start);
  assert.equal(tracker.report().completed, 0);
});

function elviraTracker() {
  const tracker = trackerFor('elvira-mistress-of-the-dark');
  const identity = { engine_id: 'agos', game_id: 'elvira1', index_md5: '773f0004d21f095c7a4c25d4cd22a1a1' };
  let sampleTime = 0;
  const accept = (slots = {}, { parents, states, won = 0, detected = identity } = {}) => {
    const vars = Object.assign(Array(512).fill(0), { 97: 1000, 105: 1 }, slots);
    const item_parents = Object.assign(Array(877).fill(0), { 65: 840, 222: 638 }, parents);
    const item_states = Object.assign(Array(877).fill(0), states);
    tracker.acceptSnapshot(detected, { room_id: null, sample_time_ms: ++sampleTime,
      banks: { vars, item_parents, item_states, elvira1_outcome: { emelda_defeated: won } } });
    return tracker.report();
  };
  return { accept, tracker, identity };
}

test('Elvira I separates the title skip from the rescue and remembers equipment after dropping it', () => {
  const { accept } = elviraTracker();
  assert.deepEqual(accept({ 105: 255 }).reached, [], 'Escape during the title sets the same skip variable');
  for (const [phase, knife] of [[0, 1], [255, 1], [255, 866], [1, 866]]) {
    assert.deepEqual(accept({ 105: phase }, { parents: { 46: knife } }).reached, ['received-elviras-help']);
  }
  for (const shield of [1, 871, 0]) {
    assert.deepEqual(elviraTracker().accept({ 450: 32 }, { parents: { 550: shield } }).reached, ['recovered-shop-shield']);
  }
  assert.deepEqual(accept({ 449: -32768, 450: -32768 }).reached, ['recovered-stake', 'found-chest']);
  assert.deepEqual(accept({ 450: 16384 }).reached, ['found-maze-pond']);
  assert.equal(accept({ 449: 0xffff, 450: 0xff }).reached.filter(id => id.startsWith('recovered-')).length, 18);
  assert.deepEqual(accept().reached, []);
});

test('Elvira I requires the puzzle outcomes even when an enemy starts offstage or is still fighting', () => {
  const { accept } = elviraTracker();
  assert.deepEqual(accept({}, { parents: { 89: 0, 65: 0, 222: 0 } }).reached, []);
  const practice = ['practice-shot-1', 'practice-shot-2', 'practice-shot-3'];
  assert.deepEqual(accept({ 439: 7, 440: 2 }).reached, [...practice, 'recovered-bolt-2']);
  const active = { 432: 255, 439: 15, 449: 16384 };
  const fighting = accept(active, { parents: { 89: 684 }, states: { 222: 1, 216: 2 } });
  assert.deepEqual(fighting.reached, ['recovered-sledgehammer', 'cook-returned', ...practice, 'mastered-crossbow']);
  const cleared = { parents: { 89: 0, 65: 0, 222: 0 }, states: { 154: 1, 155: 1, 158: 1, 220: 1 } };
  const later = { ...active, 97: 33, 401: 255 };
  const after = accept(later, cleared);
  assert.deepEqual(after.reached, ['recovered-sledgehammer', 'lifted-iron-ring', 'laid-bones-to-rest',
    'returned-hot-tongs', 'cook-returned', 'threw-salt', 'defeated-cook', ...practice, 'mastered-crossbow',
    'defeated-falconer', 'defeated-vampire', 'shot-knight']);
  assert.deepEqual(elviraTracker().accept(later, cleared).reached, after.reached);
  assert.equal(accept(later, { parents: { 89: null } }).reason, 'missing_game_variables');
  assert.deepEqual(accept().reached, []);
});

test('Elvira I can recover the Quintus key when Elvira bypassed the ordinary pickup script', () => {
  const { accept } = elviraTracker();
  const kitchen = { 432: 255 };
  assert.deepEqual(accept(kitchen, { parents: { 89: 684 } }).reached, ['cook-returned']);
  const cleared = ['cook-returned', 'defeated-cook'];
  assert.deepEqual(accept(kitchen, { states: { 220: 1 } }).reached, cleared);
  for (const parent of [1, 684, 0]) {
    const restored = elviraTracker().accept(kitchen, { parents: { 220: parent } });
    assert.deepEqual(restored.reached, [...cleared, 'quintus-key']);
  }
  assert.deepEqual(accept({}, { states: { 220: 0 } }).reached, []);
});

test('Elvira I distinguishes the two magic counters from individual puzzle effects', () => {
  const { accept } = elviraTracker();
  assert.deepEqual(accept({ 447: 1 }).reached, ['mixed-first-recipe']);
  assert.deepEqual(accept({ 448: 1 }).reached, ['used-up-magic']);
  assert.deepEqual(accept({ 447: 20, 448: 20, 104: 255, 124: 255 }).reached,
    ['mixed-first-recipe', 'used-up-magic', 'grew-herb-garden', 'learned-runes']);
  assert.deepEqual(accept({ 109: 255, 112: 255, 146: 255, 147: 255, 404: 255 }).reached,
    ['fired-cannon', 'picked-ivy', 'cleared-ring-path', 'placed-elviras-ring', 'read-prayer']);
});

test('Elvira I counts the six saved key pickups independently and only a win completes the checklist', () => {
  const { accept, tracker, identity } = elviraTracker();
  assert.deepEqual(accept().reached, []);
  assert.deepEqual(accept({ 449: 32 }).reached, ['sextus-key']);
  assert.deepEqual(accept({ 449: 33 }).reached, ['primus-key', 'sextus-key']);
  assert.deepEqual(accept({ 449: 1 }).reached, ['primus-key'], 'An earlier save drops the other key');
  assert.deepEqual(accept({ 449: 2 }).reached, ['secundus-key']);
  assert.equal(tracker.nextMilestone, null);
  const keys = ['primus-key', 'secundus-key', 'tertius-key', 'quartus-key', 'quintus-key', 'sextus-key'];
  const slots = ['inserted-key-1', 'inserted-key-2', 'inserted-key-3', 'inserted-key-4', 'inserted-key-5', 'unlocked-chest'];
  for (const count of [6, 2, 1, 4, 3, 5, 0]) {
    assert.deepEqual(accept({ 449: 63, 139: count }).reached, [...keys, ...slots.slice(0, count)]);
  }
  assert.deepEqual(accept({ 139: 6, 418: 255 }).reached, slots, 'Out-of-order keys fill the slots but leave a trap');
  assert.equal(accept({ 496: 1, 499: 1 }).percent, 0, 'A death can also reach the replay prompt');
  assert.deepEqual(accept({ 435: 1 }).reached, []);
  for (const passage of [2, 3]) assert.deepEqual(accept({ 435: passage }).reached, ['unsealed-emeldas-passage']);
  assert.deepEqual(accept({ 435: 4 }).reached, ['unsealed-emeldas-passage', 'entered-emeldas-chamber']);
  for (const stage of [3, 7, 15]) assert.deepEqual(accept({ 436: stage }).reached, ['used-crusader-sword']);
  for (const stage of [31, 63]) {
    assert.deepEqual(accept({ 436: stage }).reached, ['used-crusader-sword', 'cast-ceremonial-scroll']);
  }
  const won = accept({}, { won: 1 });
  assert.equal(won.percent, 100);
  assert.equal(won.won, true);
  assert.equal(won.completed, 1, 'An ending after a script reset does not invent old evidence');
  assert.equal(accept().percent, 0, 'A fresh or restored attempt clears the winning outcome');
  assert.equal(accept({}, { won: 1, detected: { ...identity, index_md5: undefined } }).reason, 'edition_mismatch');
});

test('Elvira II counts early puzzles and studios in either order without credit for skipped milestones', () => {
  const tracker = trackerFor('elvira-ii-the-jaws-of-cerberus');
  const identity = { engine_id: 'agos', game_id: 'elvira2', index_md5: 'a144d2467e1addee1f705647dacd33df' };
  let sampleTime = 0;
  const accept = ({ studios = 0, stage = 0, outcome = 0, monsterPosition = 0, flags = [], secondary = [], items = {}, classes = {},
    detected = identity, olderRuntime = false } = {}) => {
    const vars = Array(255).fill(0);
    vars[166] = monsterPosition;
    vars[180] = studios;
    vars[186] = stage;
    const words = (count, bits) => {
      const bank = Array(count).fill(0);
      for (const bit of bits) bank[bit >> 4] |= 1 << (bit % 16);
      return bank;
    };
    const banks = { vars, elvira2_outcome: { ritual: outcome } };
    if (!olderRuntime) Object.assign(banks, {
      flag_words: words(16, flags),
      flag_words_secondary: words(15, secondary),
      item_states: Object.assign(Array(855).fill(0), { 25: 1 }, items),
      item_classes: Object.assign(Array(855).fill(0), classes),
    });
    tracker.acceptSnapshot(detected, { room_id: null, sample_time_ms: ++sampleTime, banks });
    return tracker.report();
  };

  assert.deepEqual(accept().reached, []);
  assert.deepEqual(accept({ flags: [0, 2, 11, 13, 17, 22, 56, 127, 188, 211], secondary: [75] }).reached,
    [], 'The original Amiga Start save sets opening and interface flags');
  assert.deepEqual(accept({ classes: { 455: 256, 344: 256, 436: 1, 491: 5, 492: 1, 495: 1 } }).reached,
    ['found-cleaver', 'found-kitchen-knife', 'entered-catacomb-chamber-1', 'entered-catacomb-chamber-22']);
  assert.deepEqual(accept({ classes: { 459: 256, 462: 256, 681: 256, 685: 256 } }).reached,
    ['entered-outhouse', 'entered-force-field']);
  assert.deepEqual(accept({ classes: { 851: 0xff, 836: 512 }, flags: [45] }).reached, [],
    'Other class bits and the lift animation do not prove a visit');
  assert.deepEqual(accept({ classes: { 851: 256 }, items: { 851: 1 }, secondary: [0] }).reached,
    ['reached-gatehouse', 'broke-gatehouse-window', 'entered-gatehouse']);
  assert.deepEqual(accept({ classes: { 851: 256 } }).reached, ['reached-gatehouse'],
    'An earlier save can prove the approach without proving entry');
  assert.deepEqual(accept({ classes: { 835: 260, 839: 256, 689: 260 }, secondary: [4] }).reached,
    ['entered-foyer', 'inspected-lift-controls', 'entered-directors-office']);
  assert.equal(accept({ classes: { 851: null } }).reason, 'missing_game_variables');
  assert.deepEqual(accept({ flags: [223] }).reached, [], 'The formula paper has not fallen out');
  assert.deepEqual(accept({ items: { 25: 0 } }).reached, []);
  assert.deepEqual(accept({ flags: [223], items: { 25: 0 } }).reached, ['found-poison-formula']);
  assert.deepEqual(accept({ flags: [90, 202] }).reached, ['cut-spider-thread', 'defeated-ant-colony']);
  assert.deepEqual(accept({ flags: [215, 220, 218], secondary: [74] }).reached,
    ['opened-bedroom-passage', 'spotted-vampires', 'found-prayer-book', 'learned-ritual']);
  assert.deepEqual(accept({ classes: { 804: 1, 809: 1, 802: 1, 840: 256 } }).reached,
    ['checked-notice-board', 'found-security-key', 'reached-keypad'], 'The board counts once even with two papers');
  assert.deepEqual(accept({ classes: { 582: 1, 584: 1, 457: 256, 458: 256 } }).reached,
    ['entered-altar-room', 'found-gold-chalice', 'found-ritual-candles']);
  assert.deepEqual(accept({ classes: { 269: 512, 262: 516, 256: 4, 268: 256 }, items: { 351: 31, 364: 2 } }).reached,
    [], 'Initial class flags, room visits and moving a closed chest do not establish discoveries or openings');
  assert.deepEqual(accept({ classes: { 269: 513, 262: 517, 256: 5 } }).reached,
    ['found-recess-269', 'found-recess-262', 'found-recess-256']);
  assert.deepEqual(accept({ classes: { 268: 1 }, items: { 268: 1 }, secondary: [55] }).reached,
    ['found-recess-268', 'unlocked-chest-268'], 'Unlocking does not prove opening the trapped chest');
  for (const state of [11, 12, 21, 22]) {
    assert.deepEqual(accept({ items: { 364: state, 235: 0 } }).reached, ['opened-trapped-chest-235'],
      'Room state survives moving or closing the chest and the second trap animation');
  }
  assert.deepEqual(accept({ items: { 455: 13, 344: 12 }, secondary: [38, 50, 51] }).reached,
    ['opened-trapped-chest-236', 'opened-trapped-chest-214', 'moved-sword-trap', 'moved-dagger-trap', 'moved-axe-trap']);
  assert.deepEqual(accept({ secondary: [33, 35] }).reached,
    ['opened-door-trap-chest-2', 'opened-door-trap-chest-6'], 'Springing a trap does not reopen its exit');
  assert.deepEqual(accept({ secondary: [37, 52] }).reached, ['reopened-level-two-exit', 'reopened-level-six-exit']);
  const chestKeys = [268, 265, 260, 261, 258, 257, 255, 250, 246];
  for (const [index, key] of chestKeys.entries()) {
    assert.deepEqual(accept({ secondary: [55 + index], items: { [key]: 1 } }).reached, [`unlocked-chest-${key}`],
      'Each unlock survives key consumption and is independent of other chests');
  }
  assert.deepEqual(accept({ items: { 802: 1 } }).reached, ['inserted-security-key']);
  assert.deepEqual(accept({ items: { 802: 2 } }).reached, ['inserted-security-key', 'opened-main-gate']);
  assert.deepEqual(accept({ secondary: [7] }).reached, ['entered-catacombs-studio']);
  assert.deepEqual(accept({ secondary: [7, 5] }).reached, ['entered-spider-studio', 'entered-catacombs-studio']);
  assert.deepEqual(accept({ secondary: [6] }).reached, ['entered-haunted-studio']);
  assert.deepEqual(accept({ items: { 367: 1, 823: 1 }, secondary: [66] }).reached,
    ['thawed-boiler-room', 'opened-attic-skylight', 'recovered-fish-tank-key']);
  assert.deepEqual(accept({ items: { 367: 1 }, flags: [209] }).reached,
    ['opened-attic-skylight', 'defeated-attic-vampire']);
  assert.deepEqual(accept({ items: { 436: 2 } }).reached, ['opened-locker-exit']);
  assert.deepEqual(accept({ items: { 436: 1 } }).reached, ['opened-locker-exit', 'defeated-locker-ghoul']);
  assert.deepEqual(accept({ flags: [199], secondary: [85] }).reached, ['animated-monster']);
  assert.deepEqual(accept({ flags: [198, 199], secondary: [85], monsterPosition: 5 }).reached,
    ['animated-monster'], 'The monster still blocks the door when the wires are cut too early');
  assert.deepEqual(accept({ flags: [198, 199], secondary: [85], monsterPosition: 6 }).reached,
    ['animated-monster', 'stopped-lab-monster']);
  assert.deepEqual(accept({ flags: [54, 86], secondary: [65, 9] }).reached,
    ['reached-spider-lift', 'defeated-second-banshee', 'opened-crypt-slab', 'passed-catacomb-sorcerer']);
  const tripwires = [
    [139, '37-57'], [119, '111-112'], [140, '198-199'], [149, '593-613'], [148, '622-642'],
    [154, '874-894'], [153, '1041-1061'], [158, '1530-1550'], [159, '1686-1687'],
    [160, '1725-1745'], [161, '1895-1896'], [171, '2126-2127'], [172, '2174-2175'],
  ];
  for (const [bit, cells] of tripwires.toReversed()) {
    assert.deepEqual(accept({ flags: [bit] }).reached, [`cut-catacomb-wire-${cells}`],
      'Restoring a different catacomb snapshot replaces the checked tripwires');
  }
  assert.deepEqual(accept({ studios: 1, flags: [103] }).reached, ['resolved-catacombs-studio']);
  assert.deepEqual(accept({ studios: 2, flags: [103, 113] }).reached,
    ['resolved-spider-studio', 'resolved-catacombs-studio']);
  assert.deepEqual(accept({ studios: 1, flags: [222] }).reached, ['resolved-haunted-studio'],
    'Restoring a different route replaces the checked studios');
  assert.deepEqual(accept({ studios: 2, flags: [222, 113] }).reached,
    ['resolved-spider-studio', 'resolved-haunted-studio']);
  assert.equal(tracker.nextMilestone, null);
  assert.deepEqual(accept({ flags: [217], items: { 176: 2 } }).reached,
    ['revived-priest', 'prepared-pentacle', 'blessed-implements']);
  assert.deepEqual(accept({ classes: { 824: 256 } }).reached, ['found-janitor']);
  const candles = accept({ flags: [226], items: { 176: 2 } });
  assert.deepEqual(candles.reached, ['revived-priest', 'prepared-pentacle']);
  assert.deepEqual(candles.observations, ['lit-ritual-candles']);
  const turned = accept({ items: { 176: 2 } });
  assert.equal(turned.percent, candles.percent, 'Turning away clears the flames without costing progress');
  assert.deepEqual(turned.observations, []);
  assert.deepEqual(accept({ stage: 3 }).reached, [], 'The ritual also requires a verified rescue');

  const rescued = { studios: 3, flags: [103, 113, 222] };
  assert.equal(accept(rescued).reached.at(-1), 'rescued-elvira');
  assert.equal(accept({ ...rescued, stage: 1 }).reached.at(-1), 'summoned-cerberus');
  assert.ok(tracker.report().observations.includes('lit-ritual-candles'),
    'Summoning proves the candles were lit even after the flag clears');
  assert.equal(accept({ ...rescued, stage: 2 }).reached.at(-1), 'bound-cerberus');
  assert.equal(accept({ ...rescued, stage: 3 }).reached.at(-1), 'used-lance');
  assert.equal(accept({ ...rescued, stage: 3, outcome: 2 }).reached.at(-1), 'used-lance');
  assert.equal(accept({ ...rescued, stage: 20, outcome: 2 }).reached.at(-1), 'rescued-elvira');
  assert.equal(accept({ outcome: 1 }).percent, 100, 'The scripted Start load resets vars during the winning sequence');
  assert.deepEqual(accept({ studios: 1, flags: [113] }).reached, ['resolved-spider-studio']);
  assert.equal(accept({ olderRuntime: true }).reason, 'missing_game_variables');
  assert.equal(accept({ detected: { ...identity, index_md5: '0'.repeat(32) } }).reason, 'edition_mismatch');
});

test('Sierra maps match their edition and distinguish the winning branches', async t => {
  const editions = [
    ['space-quest-the-sarien-encounter', 'agi', 'sq1', '0b216d931e95750f1f4837d6a4b821e5', 64, { vars: { 1: 63 } }],
    ['space-quest-the-sarien-encounter-sq1sci', 'sci', 'sq1sci', '1dd1b7c042f0c7345730a94633d283fe', 2, { globals: { 12: 68 } }],
    ['space-quest-ii-chapter-ii-vohaul-s-revenge', 'agi', 'sq2', '28add5125484302d213911df60d2aded', 93,
      { vars: { 96: 11, 144: 2 }, flag_bytes: { 14: 8, 24: 32 } }, 95],
    ['space-quest-iii-the-pirates-of-pestulon', 'sci', 'sq3', 'cc1a975fa0f80941b9485866ee6ff634', 117, { globals: { 12: 116 } }],
    ['space-quest-iv-roger-wilco-and-the-time-rippers', 'sci', 'sq4', 'bd29d3fb8ea4a8ee638edaf40aa5f5ed', 540, { globals: { 12: 556 } }],
    ['space-quest-v-the-next-mutation', 'sci', 'sq5', 'ea937aae231c4acdaeb249dea8f71060', 1041, { globals: { 12: 1060 } }],
    ['space-quest-6-roger-wilco-in-the-spinal-frontier', 'sci', 'sq6', 'ed5ad1dfcfcae482072634c9a69c6a53', 960, { globals: { 12: 540 } }],
    ['king-s-quest-quest-for-the-crown', 'sci', 'kq1sci', 'fcf6a00f2ff4715bf8ea65388458179d', 85, { globals: { 12: 53 } }],
    ['king-s-quest-ii-romancing-the-throne', 'agi', 'kq2', 'b866f0fab2fad91433a637a828cfa410', 107, { flag_bytes: { 4: 4 } }],
    ['king-s-quest-iii-to-heir-is-human', 'agi', 'kq3', '8ab343306df0e2d98f136be4e8cfd0ef', 74, { vars: { 220: 26 } }],
    ['king-s-quest-iv-the-perils-of-rosella', 'sci', 'kq4sci', '53cceea993dc02611cc3cfb3f1c548bb', 694, { globals: { 160: 0 } }],
    ['king-s-quest-v-absence-makes-the-heart-go-yonder', 'sci', 'kq5', 'a8a854af430e25c70e2b986f02239710', 123, { globals: { 12: 120 } }],
    ['king-s-quest-vi-heir-today-gone-tomorrow', 'sci', 'kq6', '8ac79732f6f759158cda43e0b8b1988e', 740, { globals: { 12: 180 } }],
    ['king-s-quest-vii-the-princeless-bride', 'sci', 'kq7', 'a000858d91155b948bf3b23fa71ff79a', 2210, { globals: { 12: 2208 } }],
    ['police-quest-in-pursuit-of-the-death-angel', 'agi', 'pq1', 'cfa93e5f2aa7378bddd10ad6746a2ffb', 104, { vars: { 139: 4 } }, 104],
    ['police-quest-in-pursuit-of-the-death-angel-pq1sci', 'sci', 'pq1sci', '1bddd987b230086a13da172f85908d2c', 60, { globals: { 12: 58 } }],
    ['police-quest-2-the-vengeance', 'sci', 'pq2', '499de78ae72b7ce219f944c5e7ef0c5b', 91, { globals: { 12: 133 } }],
    ['police-quest-3-the-kindred', 'sci', 'pq3', '5bd82ed17c41e596df61782f850c6ade', 33, { globals: { 12: 57 } }],
    ['police-quest-iv-open-season', 'sci', 'pq4', '069123b257f9e7655f13eb768397c345', 778, { globals: { 12: 755 } }],
    ['police-quest-iv-open-season', 'sci', 'pq4', '069123b257f9e7655f13eb768397c345', 779, { globals: { 12: 778 } }],
  ];
  for (const [slug, engine_id, game_id, index_md5, ending, changes, otherRoom = ending] of editions) {
    await t.test(`${game_id} ending room ${ending}`, () => {
      const tracker = trackerFor(slug);
      const banks = engine_id === 'agi'
        ? { vars: Array(256).fill(0), flag_bytes: Array(32).fill(0), object_locations: Array(256).fill(0) }
        : { globals: Array(800).fill(0) };
      if (game_id === 'pq4') banks.puzzle_flags = Array(8).fill(0);
      if (game_id === 'kq4sci') banks.globals[160] = 1;
      let sample_time_ms = 0;
      function accept(room_id, md5 = index_md5) {
        tracker.acceptSnapshot({ engine_id, game_id, index_md5: md5 }, { room_id, sample_time_ms: ++sample_time_ms, banks });
        return tracker.report();
      }
      assert.notEqual(accept(otherRoom).percent, 100);
      for (const [bank, values] of Object.entries(changes)) Object.assign(banks[bank], values);
      assert.equal(accept(ending, '0'.repeat(32)).reason, 'edition_mismatch');
      const victory = accept(ending);
      assert.equal(victory.percent, 100);
      assert.equal(victory.reached.at(-1), 'winning-ending');
    });
  }
});

test('Sierra progress uses saved state and rejects credits reached on a losing route', async t => {
  const cases = [
    {
      slug: 'king-s-quest-quest-for-the-crown', engine: 'sci', game: 'kq1sci', md5: 'fcf6a00f2ff4715bf8ea65388458179d',
      steps: [
        [1, {}, []],
        [58, { 155: 256 }, ['found-magic-chest']],
        [77, { 154: 256, 155: 256 }, ['found-magic-chest', 'found-magic-shield']],
        [51, { 155: 2048 }, ['found-magic-mirror']],
        [85, { 12: 53 }, ['found-magic-mirror', 'found-magic-chest', 'found-magic-shield', 'returned-to-castle', 'winning-ending']],
        [1, {}, []],
      ],
    },
    {
      slug: 'king-s-quest-vii-the-princeless-bride', engine: 'sci', game: 'kq7', md5: 'a000858d91155b948bf3b23fa71ff79a',
      steps: [
        [1000, { 122: 0 }, []],
        [35, { 122: 4, 12: 20, 134: 0x0002 }, []], // Chapter selection seeds flag 126.
        [5100, { 122: 5, 134: 0x0002 }, []],
        [35, { 122: 3, 12: 5300 }, ['reached-chapter-4']],
        [35, { 122: 4, 12: 2202 }, ['reached-chapter-5']],
        [35, { 122: 2, 12: 2550 }, ['used-enchanted-rope', 'reached-chapter-3']],
        [1000, { 160: 0x0400 }, ['reached-chapter-2']],
        [1000, { 122: 0 }, []],
      ],
    },
    {
      slug: 'king-s-quest-vi-heir-today-gone-tomorrow', engine: 'sci', game: 'kq6', md5: '8ac79732f6f759158cda43e0b8b1988e',
      steps: [
        [670, {}, ['crossed-with-charon']],
        [510, { 145: 0x0040 }, ['picked-white-rose']],
        [710, {}, ['castle-dungeon']],
        [740, { 12: 730 }, []],
        [740, { 12: 180 }, ['reached-duel', 'winning-ending']],
      ],
    },
    {
      slug: 'laura-bow-2-the-dagger-of-amon-ra', engine: 'sci', game: 'laurabow2', md5: 'eb41961ba4446d6f484edb9de91224b3',
      steps: [
        [750, {}, ['reached-inquest']],
        [630, { 195: 0x1000 }, []], // Examining the trunk also sets the inquest flag.
        [780, { 12: 790, 126: 2 }, ['reached-inquest']],
        [780, { 12: 785, 126: 3 }, ['reached-inquest']],
        [500, { 262: 795 | 0x1000, 228: 796 }, ['collected-bifocals', 'collected-red-hair']],
        [525, { 231: 800 }, ['collected-grapes']],
        [500, { 227: 795, 263: 796 }, []], // Neither adjacent notebook tab counts.
        [780, { 12: 785, 126: 1 }, ['collected-wire-cutters', 'collected-bifocals', 'collected-red-hair',
          'collected-grapes', 'recovered-dagger', 'reached-inquest', 'solved-murders', 'solved-full-case', 'winning-ending']],
        [780, { 12: 785, 126: 4 }, ['collected-wire-cutters', 'collected-bifocals', 'collected-red-hair',
          'collected-grapes', 'reached-inquest', 'solved-murders', 'winning-ending']],
      ],
    },
    {
      slug: 'conquests-of-camelot-the-search-for-the-grail', engine: 'sci', game: 'camelot', md5: '1c48034c50d35cf5088460c300baa94d',
      steps: [
        [15, { 200: 4, 252: 0x1000 }, ['broke-gawaine-shackles']], // Breaking the chains cannot prove he lived.
        [70, { 262: 2 }, ['rescued-galahad']],
        [31, { 254: 0x4000 }, ['flower-room', 'rescued-launcelot']],
        [80, {}, ['grail-chamber']],
        [92, { 12: 80 }, ['rescued-gawaine', 'flower-room', 'rescued-launcelot', 'rescued-galahad', 'grail-chamber', 'winning-ending']],
      ],
    },
    {
      slug: 'laura-bow-the-colonel-s-bequest', engine: 'sci', game: 'laurabow', md5: '5812747f683e098ce33ec787cd237c65',
      steps: [
        [49, { 440: 8 }, ['read-lillians-diary']],
        [23, { 123: 4 }, ['found-gloria']],
        [58, { 440: 0x4000 }, ['pried-loose-board', 'found-hidden-bible']],
        [786, { 12: 785 }, []],
        [786, { 12: 784 }, ['departure-after-case', 'winning-ending']],
      ],
    },
    {
      slug: 'conquests-of-the-longbow-the-legend-of-robin-hood', engine: 'sci', game: 'longbow', md5: '52944b462328558070bf02fb371618e2',
      steps: [
        [420, {}, ['judgement']],
        [160, { 214: 2 }, ['helped-poacher']],
        [160, { 214: 4 }, ['helped-woman']],
        [160, { 211: 0x4000 }, ['resolved-jeweler']],
        [160, { 211: 0x4000, 213: 0x0080 }, ['resolved-jeweler', 'spared-jeweler']],
        [97, { 12: 801 }, []],
        [97, { 12: 421, 151: 20 }, []],
        [97, { 12: 421, 151: 10 }, ['judgement', 'winning-ending']],
      ],
    },

  ];
  for (const { slug, engine, game, md5, steps } of cases) {
    await t.test(slug, () => {
      const tracker = trackerFor(slug);
      const identity = { engine_id: engine, game_id: game, index_md5: md5 };
      let time = 0;
      for (const [room, values, expected] of steps) {
        const bank = Object.assign(Array(engine === 'agi' ? 256 : 450).fill(0), values);
        const banks = engine === 'agi' ? { vars: bank, flag_bytes: Array(32).fill(0) } : { globals: bank };
        tracker.acceptSnapshot(identity, { room_id: room, sample_time_ms: ++time, banks });
        assert.deepEqual(detections(tracker), expected);
      }
    });
  }
});

test('AGI milestones distinguish reused bits and partial endings', async t => {
  const cases = [
    ['king-s-quest-ii-romancing-the-throne', 'kq2', 'b866f0fab2fad91433a637a828cfa410', [
      [56, {}, { 13: 0x10 }, ['passed-snake']],
      [56, {}, { 13: 0x20 }, ['passed-snake']],
      [58, {}, { 13: 0xa0 }, ['passed-snake', 'took-cave-key']],
      [51, {}, { 12: 2 }, ['reached-neptune']],
      [2, {}, { 11: 128 }, ['reached-neptune', 'opened-neptune-clam']],
      [15, {}, { 8: 8 }, ['read-first-riddle']],
      [20, {}, { 16: 64 }, ['read-second-riddle']],
      [32, {}, { 9: 8 }, ['read-third-riddle']],
      [56, { 87: 1 }, {}, ['received-carpet']],
      [56, { 87: 2 }, {}, ['received-carpet', 'received-sword']],
      [56, { 87: 3 }, {}, ['received-carpet', 'received-sword', 'received-bridle']],
      [91, { 75: 4 }, {}, ['tower-entrance']], // The lion is attacking.
      [90, { 75: 2 }, {}, ['overcame-lion', 'tower-entrance', 'valanice-room']],
      [90, { 75: 3 }, {}, ['overcame-lion', 'tower-entrance', 'valanice-room']],
      [93, {}, {}, ['tower-entrance']],
      [92, {}, {}, ['tower-entrance']],
      [91, {}, {}, ['tower-entrance']],
      [90, {}, {}, ['tower-entrance', 'valanice-room']],
      [42, {}, { 10: 128 }, ['opened-first-door', 'opened-second-door', 'opened-third-door']],
    ]],
    ['gold-rush', 'goldrush', 'a1d4de3e75c2688c1e2ca2634ffc3bd8', [
      [20, { 40: 1 }, {}, ['booked-passage']],
      [20, { 40: 2 }, {}, ['booked-passage']],
      [21, { 40: 3 }, {}, ['booked-passage']],
      [119, { 40: 3, 106: 33 }, { 9: 0x80 }, ['booked-passage', 'green-river',
        'locked-wagon-wheels', 'crossed-green-river']],
      [113, { 40: 3 }, { 5: 8 }, ['booked-passage', 'sacramento']],
      [162, { 129: 4 }, { 15: 128 }, ['found-jake', 'opened-cavern-passage']],
      [193, { 225: 33 }, {}, []],
      [193, { 225: 34 }, {}, ['found-jake', 'opened-cavern-passage', 'winning-ending']],
    ]],
    ['king-s-quest-iii-to-heir-is-human', 'kq3', '8ab343306df0e2d98f136be4e8cfd0ef', [
      [78, { 128: 20 }, { 28: 8 }, ['pirate-ship']],
      [86, {}, { 24: 32 }, []], // The mice and treehouse both use flag 197.
      [8, {}, { 14: 8 }, ['caught-spider']],
      [83, {}, { 25: 16 }, ['escaped-hold']],
      [62, {}, { 6: 48, 21: 64 }, ['reached-beach', 'entered-mountain-caves', 'crossed-mountains']],
      [73, {}, { 23: 32, 24: 64 }, ['gnome-celebrated', 'entered-castle']],
      [43, {}, { 19: 0x20 }, ['prepared-invisibility']],
      [43, {}, { 19: 0x01 }, ['prepared-flying']],
      [8, { 128: 20 }, { 19: 8, 28: 8 }, ['prepared-cat-cookie', 'defeated-manannan']],
      [66, {}, { 22: 64 }, []], // Rosella can be untied too early.
      [66, {}, { 22: 192 }, ['prepared-storm', 'defeated-dragon', 'untied-rosella']],
    ]],
    ['space-quest-the-sarien-encounter', 'sq1', '0b216d931e95750f1f4837d6a4b821e5', [
      [12, {}, {}, []], // Failed escape into space.
      [30, {}, {}, ['reached-kerona']],
      [29, {}, { 19: 4, 22: 4 }, ['activated-translator', 'passed-acid-drops']],
      [39, {}, { 6: 16, 9: 2 }, ['reached-kerona', 'ulence-flats', 'met-salesman', 'found-buckazoids']],
      [61, {}, { 21: 128, 25: 72 }, ['reached-kerona', 'ulence-flats', 'deltaur-sighting', 'reached-deltaur',
        'wore-jetpack', 'answered-guard', 'reached-launch-bay']],
      [50, {}, { 26: 1 }, ['reached-kerona', 'ulence-flats', 'deltaur-sighting', 'reached-deltaur', 'disabled-force-field']],
    ]],
    ['space-quest-ii-chapter-ii-vohaul-s-revenge', 'sq2', '28add5125484302d213911df60d2aded', [
      [46, {}, {}, []], // The cockpit is accessible before launch.
      [3, {}, { 25: 2 }, ['used-watch-communicator']],
      [28, {}, { 10: 2, 11: 16 }, ['felled-tree', 'reached-gem-cave']],
      [28, {}, { 25: 32 }, ['reached-gem-cave', 'dived-from-cave']],
      [52, {}, { 12: 64 }, ['labion-landing', 'approached-asteroid', 'left-vehicle-bay']],
      [70, {}, { 26: 108 }, ['labion-landing', 'approached-asteroid', 'got-plunger', 'escaped-acid-trap',
        'got-toilet-paper', 'found-lighter']],
      [86, {}, { 13: 128 }, ['labion-landing', 'approached-asteroid', 'reached-clone-controls']],
      [88, {}, { 14: 1 }, ['labion-landing', 'approached-asteroid', 'reached-clone-controls', 'vohaul-jar',
        'disconnected-life-support']],
      [89, {}, { 14: 4 }, ['labion-landing', 'approached-asteroid', 'reached-clone-controls', 'vohaul-jar',
        'disconnected-life-support', 'witnessed-launch']],
      [56, {}, { 14: 16 }, ['labion-landing', 'approached-asteroid', 'boarded-escape-pod']],
      [48, {}, {}, ['labion-landing', 'approached-asteroid']],
      [95, {}, { 8: 16 }, []], // The hidden cheat command reaches room 95.
      [93, { 96: 11, 144: 0 }, { 24: 32 }, ['labion-landing', 'approached-asteroid', 'entered-sleep-chamber']],
      [93, { 96: 11, 144: 2 }, { 14: 8, 24: 32 },
        ['labion-landing', 'approached-asteroid', 'reached-clone-controls', 'aborted-clone-launch', 'entered-sleep-chamber', 'winning-ending']],
    ]],
    ['manhunter-new-york', 'mh1', '92c6183042d1c2bb76236236a7d7a847', [
      [114, { 60: 1 }, { 4: 16, 8: 2 }, ['unlocked-bellevue', 'unlocked-empire-state']],
      [151, { 60: 1 }, { 5: 2, 10: 5 }, ['unlocked-cemetery', 'unlocked-pawn-shop', 'knife-game']],
      [111, { 60: 4 }, { 20: 15 }, ['second-assignment', 'third-assignment', 'fourth-assignment']],
      [151, {}, { 20: 8 }, ['destroyed-flight-target-4']],
      [162, {}, { 20: 7 }, ['destroyed-flight-target-1', 'destroyed-flight-target-2', 'destroyed-flight-target-3']],
      [162, {}, { 20: 15 }, ['destroyed-flight-target-1', 'destroyed-flight-target-2',
        'destroyed-flight-target-3', 'destroyed-flight-target-4', 'winning-ending']],
    ]],
    ['police-quest-in-pursuit-of-the-death-angel', 'pq1', 'cfa93e5f2aa7378bddd10ad6746a2ffb', [
      [3, {}, { 12: 64 }, []],
      [6, {}, { 9: 128 }, ['found-trunk-evidence']],
      [104, { 139: 3 }, {}, ['reached-bains-trial', 'reached-award-ceremony']],
      [104, { 139: 4 }, {}, ['reached-bains-trial', 'reached-award-ceremony', 'winning-ending']],
    ]],
    ['the-black-cauldron', 'bc', '0c5a9acbcc7e51127c34818e75806df6', [
      [66, {}, {}, ['hen-wen-refuge']],
      [20, {}, { 6: 4 }, ['delivered-hen-wen']],
      [20, { 35: 1 }, {}, ['neutralized-cauldron']],
      [60, { 102: 69 }, {}, ['neutralized-cauldron', 'reached-cauldron-chamber']],
      [71, {}, {}, []],
      [71, { 1: 12 }, {}, ['neutralized-cauldron', 'winning-ending']],
    ]],
  ];
  for (const [slug, game_id, index_md5, steps] of cases) {
    await t.test(slug, () => {
      const tracker = trackerFor(slug);
      for (const [room_id, vars, flags, reached] of steps) {
        tracker.acceptSnapshot({ engine_id: 'agi', game_id, index_md5 }, {
          room_id, sample_time_ms: 1, banks: {
            vars: Object.assign(Array(256).fill(0), vars),
            flag_bytes: Object.assign(Array(32).fill(0), flags),
            object_locations: game_id === 'mh2' ? sanFranciscoInventory() : Array(256).fill(0),
          },
        });
        assert.deepEqual(detections(tracker), reached);
        assert.equal(tracker.report().won, reached.includes('winning-ending'));
      }
    });
  }
});

test('Mother Goose identifies rhymes in any order and keeps the Banbury crossing separate', () => {
  const game = 'mixed-up-mother-goose';
  const flag_bytes = Array(32).fill(0);
  const read = count => readState(game, { vars: { 3: count }, flag_bytes });
  assert.equal(read(0).percent, 0);
  flag_bytes[8] = 8; // Logic 68, flag 67
  assert.deepEqual(read(1).reached, ['restored-ride-a-cockhorse']);
  flag_bytes[4] = 32;
  assert.deepEqual(read(1).reached, ['restored-ride-a-cockhorse', 'west-crossing']);
  for (let flag = 50; flag <= 67; flag++) flag_bytes[flag >> 3] |= 1 << (flag & 7);
  assert.equal(read(17).won, false);
  assert.equal(read(18).percent, 100);
  assert.equal(read(18).completed, 20);
});

test('Deluxe keeps requests and first pickups through swaps and counts only completed rhymes toward the ending', () => {
  const game = 'mixed-up-mother-goose-deluxe';
  const tracker = trackerFor(game);
  const goal_told = Array(19).fill(0);
  const goal_seen = Array(18).fill(0);
  const read = count => {
    tracker.acceptSnapshot({ engine_id: 'sci', ...tracker.map.edition }, { room_id: 37, sample_time_ms: 1,
      banks: { globals: { 15: count }, goal_told, goal_seen } });
    return tracker.report();
  };
  goal_told[18] = 1; // Excluded from the game's new-game reset.
  assert.equal(read(0).percent, 0);
  goal_told[1] = goal_seen[17] = 1;
  assert.deepEqual(read(0).reached, ['heard-mouse', 'found-horse']);
  for (const count of [...Array(19).keys(), 2, 0]) {
    const report = read(count);
    assert.equal(report.completed, count + 2);
    assert.equal(report.percent, count === 18 ? 100 : Math.round((count + 2) * 100 / 54));
  }
  goal_told.fill(0);
  goal_seen.fill(0);
  assert.equal(read(0).percent, 0);
});

test('Quest for Glory I editions track side quests independently and use the actual award flag', async t => {
  const editions = [
    ['quest-for-glory-i-so-you-want-to-be-a-hero', 'qfg1', 'b7e0bea010b7e9f635ba940858590a59', 350],
    ['quest-for-glory-i-so-you-want-to-be-a-hero-qfg1vga', 'qfg1vga', 'a5a29ff0038a27e4f791fc918f5dc18d', 290],
  ];
  for (const [slug, game_id, index_md5, base] of editions) {
    await t.test(slug, () => {
      const tracker = trackerFor(slug);
      const identity = { engine_id: 'sci', game_id, index_md5 };
      const accept = (room_id, ...flags) => {
        const globals = Array(400).fill(0);
        for (const flag of flags) globals[base + (flag >> 4)] |= 0x8000 >> (flag & 15);
        tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1, banks: { globals } });
        return tracker.report();
      };
      assert.deepEqual(accept(311, 724, 726).reached,
        ['signed-the-adventurers-log-book', 'checked-the-guild-board']);
      assert.deepEqual(accept(1, 724).reached, ['signed-the-adventurers-log-book']);
      assert.deepEqual(accept(1, 633, 634).reached, ['opened-the-safe', 'took-the-silver-from-the-safe']);
      assert.deepEqual(accept(1, 633).reached, ['opened-the-safe']);
      assert.deepEqual(accept(1, 681, 698).reached, ['gathered-green-fur', 'gathered-flying-water']);
      assert.deepEqual(accept(1, 689).reached, ['gathered-fairy-dust']);
      assert.equal(accept(600).won, false, 'Room entry precedes the verified award');
      const award = accept(600, 713, 734);
      assert.equal(award.won, true);
      assert.equal(award.percent, 100);
      assert.deepEqual(award.reached, ['rescued-elsa', 'winning-ending'], 'A win does not grant unrelated side quests');
      assert.equal(accept(1).percent, 0);
    });
  }
});

test('Quest for Glory II and III retain independent progress through a save restore', async t => {
  const editions = [
    ['quest-for-glory-ii-trial-by-fire', 'qfg2', 'c51b24526747dedc29f3841f9b3ab816', 700,
      [[4, [623], ['captured-water-elemental']], [5, [622, 626], ['captured-fire-elemental', 'captured-air-elemental']],
        [490, [714], ['defeated-ad-avis']]], 840, 822],
    ['quest-for-glory-iii-wages-of-war', 'qfg3', '70f7ae052f2a06ae7e94c6943ab59fc0', 500,
      [[5, [260, 327], ['received-heart-gift', 'collected-feather']],
        [180, [325], ['waterfall', 'crossed-waterfall']]], 52, 880],
  ];
  for (const [slug, game_id, index_md5, base, steps, ending, previous] of editions) {
    await t.test(slug, () => {
      const tracker = trackerFor(slug);
      const accept = (room_id, flags, prior = 0) => {
        const globals = Array(750).fill(0);
        for (const flag of flags) globals[base + (flag >> 4)] |= 0x8000 >> (flag & 15);
        globals[12] = prior;
        tracker.acceptSnapshot({ engine_id: 'sci', game_id, index_md5 }, {
          room_id, sample_time_ms: 1, banks: { globals },
        });
        return tracker.report();
      };
      for (const [room, flags, reached] of steps) assert.deepEqual(accept(room, flags).reached, reached);
      assert.equal(accept(ending, []).won, false, 'The generic character export screen is not enough');
      assert.equal(accept(ending, [], previous).percent, 100);
      assert.equal(accept(1, []).percent, 0);
    });
  }
});

test('SCI32 endings require the numbered-map identity and the winning route', async t => {
  const editions = [
    ['the-beast-within-a-gabriel-knight-mystery', 'gk2', 'b527742646e358218b5861ac392a604d', 92, { 12: 1300 }],
    ['leisure-suit-larry-7-love-for-sail', 'lsl7', '63fe61e2fa7b019d5e202045e6a29d24', 152, { 12: 150 }],
    ['lighthouse-the-dark-being', 'lighthouse', '9a02b315bbbacdf03f77ee64d233f573', 380, { 137: 7 }],
    ['phantasmagoria', 'phantasmagoria', 'abeb9a32ad6dcf9e4371d4f9897f8694', 92, { 12: -18056 }],
    ['phantasmagoria-2-a-puzzle-of-flesh', 'phantasmagoria2', 'b200596c2dc7277d0510dee44bac9ee0', 9401, { 12: -23504, 145: 0x0010 }],
    ['rama', 'rama', 'a60b844ff796efb2a1afac2893104fab', 1300, { 12: 5209, 309: 0x0004 }],
    ['shivers', 'shivers', '5dc3653b80fee5c69f7c850c990cbbcc', 923, { 12: 935, 547: 10 }],
    ['torin-s-passage', 'torin', '1e28b9e1a0f897d9d31980fc347c427b', 51500, { 12: -14136 }],
  ];
  for (const [slug, game_id, index_md5, room_id, values] of editions) {
    await t.test(slug, () => {
      const tracker = trackerFor(slug);
      const identity = { engine_id: 'sci', game_id, index_md5 };
      const globals = Array(550).fill(0);
      const sample = { room_id, sample_time_ms: 1, banks: { globals, puzzle_flags: Array(20).fill(0) } };
      tracker.acceptSnapshot(identity, sample);
      assert.notEqual(tracker.report().percent, 100);
      Object.assign(globals, values);
      tracker.acceptSnapshot({ ...identity, index_md5: '0'.repeat(32) }, sample);
      assert.equal(tracker.report().reason, 'edition_mismatch');
      tracker.acceptSnapshot(identity, sample);
      assert.equal(tracker.report().percent, 100);
      globals.fill(0);
      tracker.acceptSnapshot(identity, { ...sample, room_id: 1 });
      assert.equal(tracker.report().percent, 0);
    });
  }
});

test('Lighthouse restores proven progress and distinguishes the bomb and capture routes', () => {
  const tracker = trackerFor('lighthouse-the-dark-being');
  const identity = { engine_id: 'sci', game_id: 'lighthouse', index_md5: '9a02b315bbbacdf03f77ee64d233f573' };
  const accept = (room_id, flags = {}) => {
    tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1,
      banks: { globals: Object.assign(Array(200).fill(0), flags) } });
    return tracker.report();
  };

  assert.deepEqual(accept(800).observations, ['reached-dark-domain']);
  assert.deepEqual(accept(820, { 139: 0x40 }).reached, ['opened-amandas-cage']);
  assert.deepEqual(accept(380, { 137: 4 }).reached, ['reached-dark-domain', 'rescued-krick'],
    'Restored Krick rescue proves the Domain, but cannot prove Amanda is still safe');
  assert.notEqual(accept(380, { 137: 6 }).percent, 100, 'The uncontained creature leads to the partial reunion');
  assert.notEqual(accept(380, { 137: 1, 140: 1 }).percent, 100, 'The explosion without Krick is a loss');
  assert.notEqual(accept(380, { 137: 4, 140: 1, 141: -32768 }).percent, 100, 'Dying in the explosion is a loss');
  const bombWin = accept(380, { 137: 4, 140: 1 });
  assert.equal(bombWin.percent, 100, 'Krick and the safe explosion suffice');
  assert.ok(!bombWin.reached.includes('captured-dark-being'), 'The bomb and capture are separate routes');
  assert.equal(accept(380, { 137: 7 }).percent, 100, 'The captured-creature reunion also wins');
  assert.deepEqual(accept(1).reached, []);
});

function mickeyState(preagi) {
  return {
    preagi: { rocks_thrown: 0, story_shown: 0, temple_open: 0, ...preagi },
    items: Array(11).fill(0), used_items: Array(11).fill(0),
    room_pictures: Array(160).fill(0), room_menus: Array(160).fill(0), room_objects: Array(160).fill(-1),
  };
}

test('Mickey recovers trades and both rock pickups after the items leave inventory', () => {
  const banks = mickeyState({ crystals: 0, completed: 0, rocks_thrown: 1 });
  const read = () => readState('mickey-s-space-adventure', banks).reached;
  banks.room_objects[64] = 18;
  banks.room_menus[119] = 1;
  assert.deepEqual(read(), ['got-scarf', 'gave-scarf', 'picked-first-rock', 'threw-first-rock']);
  banks.room_menus[112] = 1;
  banks.preagi.rocks_thrown = 2;
  assert.deepEqual(read(), [
    'got-scarf', 'gave-scarf', 'picked-first-rock', 'picked-second-rock', 'threw-first-rock', 'threw-second-rock',
  ]);
});

test('A spent receipt and installed module retain their acquisition evidence', () => {
  const object_locations = sanFranciscoInventory();
  object_locations[5] = 0;
  assert.deepEqual(readState('manhunter-2-san-francisco', { object_locations, vars: Array(256).fill(0) }).reached,
    ['got-laundry-receipt', 'used-laundry-receipt']);
  const flag_bytes = Array(32).fill(0);
  flag_bytes[13] = 0x10;
  assert.deepEqual(readState('manhunter-new-york', {
    object_locations: Array(32).fill(0), flag_bytes, vars: Array(256).fill(0),
  }).reached, ['got-module-a', 'installed-module-a']);
});

test('AGI inventory milestones survive consumption only with independent evidence', () => {
  function fromSave(slug, held, flags = {}) {
    const object_locations = Array(100).fill(0);
    for (const id of held) object_locations[id] = 255;
    return readState(slug, {
      vars: Array(256).fill(0), object_locations,
      flag_bytes: Object.assign(Array(32).fill(0), flags),
    }, 0).reached;
  }
  const kq2 = 'king-s-quest-ii-romancing-the-throne';
  assert.deepEqual(fromSave(kq2, [64]), []); // Full bottle.
  assert.deepEqual(fromSave(kq2, [65]), ['opened-bottle']);
  const sq1 = 'space-quest-the-sarien-encounter';
  assert.deepEqual(fromSave(sq1, [0, 3, 5]), ['took-cartridge', 'found-keycard', 'found-translator']);
  assert.deepEqual(fromSave(sq1, [], { 22: 8 }), ['took-cartridge', 'reached-kerona', 'read-cartridge']);
  assert.deepEqual(fromSave(sq1, [6, 11, 12, 19, 22]), ['collected-glass', 'opened-survival-kit', 'took-plant']);
  assert.deepEqual(fromSave(sq1, [14, 15, 17]), ['found-sarien-id', 'signed-out-pulseray', 'found-remote']);
  const sq2 = 'space-quest-ii-chapter-ii-vohaul-s-revenge';
  assert.deepEqual(fromSave(sq2, [26, 34, 36]), ['got-keycard', 'got-whistle', 'got-cage-key']);
  assert.deepEqual(fromSave(sq2, [], { 26: 32 }), ['labion-landing', 'approached-asteroid', 'found-lighter']);
  assert.deepEqual(fromSave(sq2, [32, 33, 39], { 26: 32 }), ['labion-landing', 'approached-asteroid',
    'got-glass-cutter', 'found-lighter', 'picked-up-lighter', 'got-oxygen-mask']);
});

test('Laura Bow recovers independent notebook clues across flag words', () => {
  const globals = Array(512).fill(0);
  globals[440] = 0x40;
  globals[441] = 0x800;
  assert.deepEqual(readState('laura-bow-the-colonel-s-bequest', { globals }).reached,
    ['checked-handkerchief', 'saw-dagger']);
});

test('Grim requires story evidence alongside movies and Escape distinguishes dart targets', () => {
  const banks = {
    puzzle_flags: Array(64).fill(0), cutscenes_enabled: Array(40).fill(1), story_state: { final_cutscene_unlocked: 0 },
  };
  assert.deepEqual(readState('grim-fandango', banks).reached, []);
  banks.puzzle_flags[15] = 1;
  assert.deepEqual(readState('grim-fandango', banks).reached, ['defeated-beavers', 'terry-arrested']);
  const story_state = { ...escapeState(), scu_dart_fish: 1, scu_dart_front: 1 };
  assert.deepEqual(readState('escape-from-monkey-island', { story_state }).reached, ['scu-dart-fish', 'scu-dart-front']);
});

test('Mickey keeps independent tool, room and crystal evidence after using the rope', () => {
  const game = 'mickey-s-space-adventure';
  const banks = mickeyState({ crystals: 0, completed: 0 });
  banks.room_pictures[1] = 200;
  assert.deepEqual(readState(game, banks).reached, ['untied-rope']);
  banks.room_menus[1] = 3;
  banks.used_items[1] = 1;
  banks.preagi.crystals = 2;
  banks.preagi.temple_open = 1;
  assert.deepEqual(readState(game, banks).reached,
    ['untied-rope', 'took-rope', 'crystals-1', 'used-rope', 'opened-temple', 'crystals-2']);
});

test('PreAGI distinguishes a full collection from returning it and restores progress', async t => {
  const editions = [
    ['mickey-s-space-adventure', 'mickey', 'b6ec04c91a05df374792872c4d4ce66d',
      26, { crystals: 9, completed: 0 }, 26, { completed: 1 }, { crystals: 0, completed: 0 }],
    ['troll-s-tale', 'troll', '62903f264b3d849be4214b3a5c42a2fa',
      6, { treasures: 16, completed: 0 }, 6, { completed: 1 }, { treasures: 0, completed: 0 }],
    ['winnie-the-pooh-in-the-hundred-acre-wood', 'winnie', '2e7900c1ccaa7671d65405f6d1efed30',
      2, { returned_objects: 10, missing_objects: 0 }, 58, {}, { returned_objects: 0, missing_objects: 10 }],
  ];
  for (const [slug, game_id, index_md5, beforeRoom, before, finalRoom, ending, reset] of editions) {
    await t.test(slug, () => {
      const tracker = trackerFor(slug);
      const identity = { engine_id: 'agi', game_id, index_md5 };
      function accept(room_id, preagi) {
        const banks = game_id === 'mickey' ? mickeyState(preagi) : { preagi };
        if (game_id === 'winnie') banks.winnie_flags = Array(40).fill(0);
        if (game_id === 'troll') banks.treasures_found = Array(16).fill(preagi.treasures ? 1 : 0);
        tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1, banks });
        return tracker.report();
      }
      const pending = accept(beforeRoom, before);
      assert.equal(pending.completed, { mickey: 9, troll: 16, winnie: 10 }[game_id]);
      assert.ok(pending.percent < 100);
      assert.equal(accept(finalRoom, { ...before, ...ending }).percent, 100);
      assert.equal(accept(beforeRoom, reset).percent, 0);
    });
  }
});

test('PreAGI scores only the identified treasure and dialogue flags present in the snapshot', () => {
  const treasures_found = Object.assign(Array(16).fill(0), { 1: 1, 9: 1 });
  assert.deepEqual(readState('troll-s-tale', { preagi: { completed: 0 }, treasures_found }).reached,
    ['found-bag-of-gold', 'found-penny']);
  const winnie_flags = Object.assign(Array(40).fill(0), { 9: 1, 13: 1, 16: 1, 31: 1 });
  const banks = { preagi: { returned_objects: 2, missing_objects: 8 }, winnie_flags };
  assert.deepEqual(readState('winnie-the-pooh-in-the-hundred-acre-wood', banks).reached,
    ['kanga', 'toys', 'returned-1', 'returned-2']);
});

function escapeState() {
  return {
    saw_balloon: 0, hm_painting_seen: 0, looked_at_banana_picker: 0, lua_satdown: 0,
    scu_dart_fish: 0, scu_dart_kit: 0, scu_dart_skull: 0, scu_dart_right: 0, scu_dart_front: 0,
    met_charles: 0, fed_pretzels: 0, found_cushy: 0, bank_robbed: 0, vau_looked_at_safe: 0,
    vau_got_grog: 0, vau_pried_hinge: 0, vau_pried_crack: 0, vau_grogged_sponges: 0,
    vau_door_open: 0, pegnose_gotmap: 0, know_mysts: 0, guybrush_knows_ozzie_framed: 0,
    mat_greased: 0, recovered_loot: 0, lua_pig: 0, lua_jam_boats: 0, showed_cymbals: 0,
    broke_catapult: 0, guybrush_read_marley_letter: 0, caught_pegnose: 0, curr_act: 1,
    been_in_lua_bar: 0, rock_beach: 0, rock_canyon: 0, rock_lava: 0, credits_end_game: 0,
  };
}

test('Escape reads individual saved vault outcomes without treating menu credits as a win', () => {
  const game = 'escape-from-monkey-island';
  const story_state = { ...escapeState(), bank_robbed: 1, vau_pried_hinge: 1, vau_door_open: 1 };
  const report = readState(game, { story_state });
  assert.deepEqual(report.reached, ['bank-robbed', 'vau-pried-hinge', 'vau-door-open']);
  assert.equal(report.won, false);
  assert.deepEqual(readState(game, { story_state: { ...escapeState(), curr_act: 3 } }).reached,
    ['reached-act-2', 'reached-act-3']);
});

test('LucasArts snapshot maps recognize the documented endings', async t => {
  const cases = [
    ['maniac-mansion', 'maniac', 'e781230da44a44e2f0770edb2b3b3633', 0, { ...mansionState({ 108: 2, 138: 1, 162: 3 }), running_scripts: { 63: 1 } }],
    ['loom', 'loom', '5d88b9d6a88e6f8e90cded9d01b7f082', 51, { scumm_bit_bytes: { 8: 0, 9: 0, 6: 0, 11: 0, 12: 0, 13: 0, 14: 2 } }],
    ['the-secret-of-monkey-island', 'monkey', '2d1e891fe52df707c30185e52c50cd92', 89,
      { scumm_bit_bytes: Object.assign(Array(57).fill(0), { 49: 64, 56: 32 }), object_state: { 272: 1 }, running_scripts: { 138: 1 } }],
    ['monkey-island-2-lechuck-s-revenge', 'monkey2', '132bff65e6367c09cc69318ce1b59333', 110, { scumm_bit_bytes: Array(95).fill(0), object_classes: { 232: 2 },
        object_state: { 519: 0 }, running_scripts: { 160: 1 } }],
    ['day-of-the-tentacle', 'tentacle', '4167a92a1d46baa4f4127d918d561f88', 88, { scumm_bit_bytes: Object.assign(Array(45).fill(0), { 1: 6, 32: 16 }),
        object_state: { 225: 0, 545: 0, 596: 0 } }],
    ['sam-and-max-hit-the-road', 'samnmax', 'd917f311a448e3cc7239c31bddb00dd2', 90, {
      scumm_bit_bytes: Array(28).fill(0),
      object_state: { 522: 0, 523: 0, 524: 0, 525: 0, 839: 1 },
    }],
    ['full-throttle', 'ft', '09820417db26687bb7fe0c83cc4c553b', 153,
      { scumm_bit_bytes: Object.assign(Array(40).fill(0), { 8: 128, 9: 3, 34: 128, 38: 128, 39: 1 }), object_owners: { 119: 0, 523: 0 }, running_scripts: { 439: 1 } }],
    ['the-dig', 'dig', 'd8323015ecb8b10bf53474f6e6b0ae33', 110, { scumm_bit_bytes: Object.assign(Array(30).fill(0), { 15: 1, 29: 16 }) }],
    ['the-curse-of-monkey-island', 'comi', 'fe60d6b5ff51b0553ac59963123b5777', 86, { scumm_bit_bytes: Object.assign(Array(85).fill(0), { 84: 1 }), object_state: { 1299: 2 } }],
    ['grim-fandango', 'grim', '444f05f2af689c1bffd179b8b6a632bd', null,
      { cutscenes_enabled: Array(40).fill(0), puzzle_flags: Object.assign(Array(64).fill(0), { 55: 1 }), story_state: { final_cutscene_unlocked: 1 } }, 'grim'],
    ['escape-from-monkey-island', 'monkey4', '61959da91d864bf5f4588daa4a5a3019', null,
      { story_state: { ...escapeState(), broke_catapult: 1, guybrush_read_marley_letter: 1, caught_pegnose: 1,
        curr_act: 3, been_in_lua_bar: 1, rock_beach: 1, rock_canyon: 1, rock_lava: 1, credits_end_game: 2 } }, 'grim'],
  ];
  for (const [slug, game_id, index_md5, room_id, banks, engine_id = 'scumm'] of cases) {
    await t.test(slug, () => {
      const tracker = trackerFor(slug);
      const identity = { engine_id, game_id, index_md5 };
      const empty = Object.fromEntries(Object.entries(banks).map(([bank, values]) =>
        [bank, Object.fromEntries(Object.keys(values).map(key => [key, 0]))]));
      // SCUMM v7 assigns objects to the room (255) before pickup. Zero means removed.
      if (game_id === 'maniac') empty.object_state = mansionState().object_state;
      if (game_id === 'ft') empty.object_owners = { 119: 255, 523: 255 };
      tracker.acceptSnapshot(identity, { room_id: 1, sample_time_ms: 1, banks: empty });
      assert.equal(tracker.report().percent, 0);
      const ending = { room_id, sample_time_ms: 2, banks };
      tracker.acceptSnapshot({ ...identity, index_md5: '0'.repeat(32) }, ending);
      assert.equal(tracker.report().reason, 'edition_mismatch');
      tracker.acceptSnapshot(identity, ending);
      assert.equal(tracker.report().percent, 100);
    });
  }
});

test('Loom, Larry 6 and The Dig recover puzzle outcomes outside the original scenes', () => {
  const cases = [
    ['loom', 56, 49, { scumm_bit_bytes: { 8: 0, 9: 0, 6: 4, 11: 65, 12: 0, 13: 1, 14: 0 } },
      ['crystalgard', 'shepherds', 'bishop', 'revived-rusty']],
    ['leisure-suit-larry-6-shape-up-or-slip-out', 620, 600,
      { globals: { 12: 620, 175: 0 }, puzzle_flags: Object.assign(Array(19).fill(0), { 10: 0x800, 14: 0x21 }) },
      ['received-room-key', 'unlocked-hotel-room', 'picked-flowers']],
    ['the-dig', 78, 75, { scumm_bit_bytes: Object.assign(Array(30).fill(0), { 15: 1 }) },
      ['activated-eye']],
  ];
  for (const [slug, scene, later, banks, expected] of cases) {
    const tracker = trackerFor(slug);
    const { engine_id, edition } = tracker.map;
    const accept = room_id => {
      tracker.acceptSnapshot({ engine_id, ...edition }, { room_id, banks, sample_time_ms: 1 });
      return tracker.report().reached;
    };
    assert.deepEqual(accept(later), expected, slug);
    const flags = banks.puzzle_flags ?? banks.scumm_bit_bytes;
    for (const key of Object.keys(flags)) flags[key] = 0;
    if (banks.puzzle_flags) flags[14] = 0x20; // Opening the door with the key already awarded flag 234.
    assert.deepEqual(accept(scene), banks.puzzle_flags ? ['unlocked-hotel-room'] : [], slug);
  }
});

test('Full Throttle counts the repair parts independently and checks the credits against the turret outcome', () => {
  const tracker = trackerFor('full-throttle');
  const identity = { engine_id: 'scumm', game_id: 'ft', index_md5: '09820417db26687bb7fe0c83cc4c553b' };
  const accept = (room_id, bits, ending = 0, object_owners = { 119: 255, 523: 255 }) => {
    tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1, banks: {
      scumm_bit_bytes: Object.assign(Array(40).fill(0), bits), object_owners, running_scripts: { 439: ending },
    } });
    return tracker.report();
  };
  assert.deepEqual(accept(19, { 9: 1 }).reached, ['delivered-forks']);
  assert.deepEqual(accept(19, { 8: 128, 9: 2 }).reached, ['delivered-gas', 'delivered-welding-torch']);
  assert.deepEqual(accept(43, { 36: 1 }).reached, [], 'The ranch room and temporary bit 288 do not score');
  assert.deepEqual(accept(43, { 17: 128 }, 0, { 119: 1, 523: 0 }).reached, []);
  assert.deepEqual(accept(65, {}, 0, { 119: 0, 523: 0 }).reached, ['mink-ranch'], 'Skipping the ride bypasses bit 143');
  assert.deepEqual(accept(65, { 39: 1 }).reached, ['corleys-will', 'loaded-will']);
  assert.equal(accept(153, { 34: 8 }, 1).won, false, 'The fire command is consumed before the real shot');
  assert.equal(accept(153, { 34: 128 }, 1).won, true);
});

test('Zak scores device parts in either order and starts with an empty device', () => {
  const tracker = trackerFor('zak-mckracken-and-the-alien-mindbenders');
  const identity = { engine_id: 'scumm', game_id: 'zak', index_md5: 'e94c7cc3686fce406d3c91b5eae5a72d' };
  const start = Object.assign(Array(648).fill(0), {
    17: 1, 26: 1, 33: 1, 55: 1, 79: 1, 81: 3, 126: 2, 268: 8, 392: 4, 400: 2, 623: 10,
    427: 10, 428: 10, 429: 11, 430: 10, 431: 11, 432: 8, 470: 4, 647: 10,
  });
  const accept = (parts = {}, ending = 0, detected = identity) => {
    tracker.acceptSnapshot(detected, { room_id: 25, sample_time_ms: 1, banks: {
      object_state: { ...start, ...parts }, object_owners: { 33: 15, 56: 15 }, running_scripts: { 66: 0, 149: ending },
    } });
    return tracker.report();
  };
  assert.deepEqual(accept().reached, []);
  assert.deepEqual(accept({ 106: 8 }).reached, [], 'The card was pushed under the desk');
  assert.deepEqual(accept({ 106: 10, 17: 11 }).reached, ['took-wallpaper', 'found-cashcard']);
  assert.deepEqual(accept({ 470: 0, 471: 3 }).reached, ['opened-fuse-box']);
  assert.deepEqual(accept({ 431: 1, 430: 0 }).reached, ['installed-white-crystal', 'installed-blue-crystal']);
  assert.deepEqual(accept({ 429: 1 }).reached, ['installed-yellow-crystal']);
  assert.ok(!accept({ 427: 2, 428: 2, 429: 3, 430: 2, 431: 3 }).reached.includes('activated-device'));
  assert.ok(accept({ 432: 0 }).reached.includes('activated-device'), 'The effect outlasts script 66');
  const finished = accept({}, 1);
  assert.equal(finished.won, true);
  assert.ok(finished.reached.includes('installed-yellow-crystal'));
  assert.ok(!finished.reached.includes('learned-yellow-crystal'));
  assert.deepEqual(accept().reached, []);
  assert.equal(accept({}, 1, { ...identity, index_md5: '0'.repeat(32) }).reason, 'edition_mismatch');
});

test('Maniac Mansion distinguishes the publishing, Meteor Police and trunk routes', () => {
  const tracker = trackerFor('maniac-mansion');
  const identity = { engine_id: 'scumm', game_id: 'maniac', index_md5: 'e781230da44a44e2f0770edb2b3b3633' };
  const accept = (values = {}, victory = 0, room_id = 2) => {
    tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1, banks: {
      ...mansionState(values), running_scripts: { 63: victory },
    } });
    return tracker.report();
  };
  assert.deepEqual(accept().reached, [], 'The pool room is not the entrance');
  for (const stage of [1, 3]) assert.deepEqual(accept({ 108: stage }).reached, ['lab-confrontation']);
  assert.deepEqual(accept({ 101: 4, 108: 2, 138: 1 }, 1).reached,
    ['entered-mansion', 'earned-meteor-contract', 'lab-confrontation', 'freed-dr-fred', 'offered-meteor-contract', 'winning-ending']);
  assert.deepEqual(accept({ 162: 3 }, 1).reached, ['meteor-police-arrest', 'winning-ending']);
  assert.deepEqual(accept({ 152: 1 }).reached, [], 'The car can launch without the meteor');
  assert.deepEqual(accept({ 152: 1, 162: 2 }, 1).reached,
    ['detached-meteor', 'loaded-meteor-in-trunk', 'launched-meteor-in-car', 'winning-ending']);
});

test('Monkey Island 2 tracks the map pieces independently and after Wally takes them', () => {
  const tracker = trackerFor('monkey-island-2-lechuck-s-revenge');
  const identity = { engine_id: 'scumm', game_id: 'monkey2', index_md5: '132bff65e6367c09cc69318ce1b59333' };
  const accept = (bits, antiques = 0, room_id = 8, matchbook = 0x20000) => {
    tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1, banks: {
      scumm_bit_bytes: Object.assign(Array(95).fill(0), bits), object_classes: { 232: matchbook },
      object_state: { 519: antiques }, running_scripts: { 160: 0 },
    } });
    return tracker.report().reached;
  };
  assert.deepEqual(accept({ 7: 128, 8: 2 }), ['delivered-hair', 'delivered-clothes']);
  assert.deepEqual(accept({ 8: 5 }), ['delivered-spit', 'delivered-bone']);
  assert.deepEqual(accept({ 40: 2, 45: 64 }), ['map-pieces', 'coffin-map-piece']);
  assert.deepEqual(accept({ 40: 2, 8: 32 }, 1), ['map-pieces', 'mansion-map-piece', 'antiques-map-piece']);
  assert.deepEqual(accept({ 40: 2, 6: 128 }), ['map-pieces', 'dog-map-piece']);
  assert.deepEqual(accept({ 42: 32 }), ['map-pieces', 'coffin-map-piece', 'mansion-map-piece',
    'antiques-map-piece', 'dog-map-piece', 'delivered-map-pieces']);
  assert.deepEqual(accept({}, 0, 67), []);
  assert.deepEqual(accept({ 88: 8 }, 0, 86, 0x20002), ['found-wallys-cell', 'dinky-island']);
  for (const bits of [{ 91: 32 }, { 91: 64 }, { 91: 128 }, { 92: 1 }]) {
    assert.deepEqual(accept(bits, 0, 93), ['explored-tunnels']);
  }
  assert.deepEqual(accept({}, 0, 110), [], 'The epilogue room without the confrontation is not enough');
});

test('Day of the Tentacle scores the two machines and human show results independently', () => {
  const tracker = trackerFor('day-of-the-tentacle');
  const identity = { engine_id: 'scumm', game_id: 'tentacle', index_md5: '4167a92a1d46baa4f4127d918d561f88' };
  const accept = (bits, object_state = { 225: 0, 545: 0, 596: 2 }) => {
    tracker.acceptSnapshot(identity, { room_id: 29, sample_time_ms: 1, banks: {
      scumm_bit_bytes: Object.assign(Array(45).fill(0), bits), object_state,
    } });
    return tracker.report().reached;
  };
  assert.deepEqual(accept({}), []);
  assert.deepEqual(accept({ 5: 2 }), [], 'Starting the final act does not deliver the patent letter');
  assert.deepEqual(accept({ 44: 8 }), ['delivered-patent-letter']);
  assert.deepEqual(accept({ 1: 2 }), ['powered-hoagies-chron-o-john']);
  assert.deepEqual(accept({ 1: 4 }), ['started-hamster-generator', 'connected-generator-cord',
    'connected-chron-o-john-cord', 'powered-lavernes-chron-o-john']);
  assert.deepEqual(accept({ 3: 4, 10: 8 }), ['disqualified-harold', 'won-best-smile']);
  assert.deepEqual(accept({ 3: 4, 10: 2 }), ['disqualified-harold', 'won-best-hair']);
  assert.deepEqual(accept({}, { 225: 1, 545: 0, 596: 2 }), ['signed-contract', 'funded-diamond', 'replaced-diamond']);
});

test('Monkey Island tracks trials in either order and recovers their credit from a ship or island save', () => {
  const tracker = trackerFor('the-secret-of-monkey-island');
  const identity = { engine_id: 'scumm', game_id: 'monkey', index_md5: '2d1e891fe52df707c30185e52c50cd92' };
  const accept = (room_id, trials = 0, memo = 0) => {
    tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1, banks: {
      scumm_bit_bytes: Object.assign(Array(57).fill(0), { 10: trials }),
      object_state: { 272: memo }, running_scripts: { 138: 0 },
    } });
    return tracker.report().reached;
  };

  assert.deepEqual(accept(64, 0x40), ['completed-treasure-trial']);
  assert.deepEqual(accept(42, 0x60), ['completed-theft-trial', 'completed-treasure-trial']);
  assert.deepEqual(accept(61, 0x10), ['completed-sword-trial']);
  assert.deepEqual(accept(42, 0x30), ['completed-sword-trial', 'completed-theft-trial']);
  assert.deepEqual(accept(8), [], 'The ship alone cannot award points through implications');
  assert.equal(tracker.report().observations.at(-1), 'departed-melee');
  assert.deepEqual(accept(24, 0, 1).slice(0, 3),
    ['completed-sword-trial', 'completed-theft-trial', 'completed-treasure-trial']);
  assert.equal(accept(24, 0, 1).at(-1), 'reached-monkey-island');
  assert.deepEqual(accept(1), []);
});

test('Beneath a Steel Sky scores saved script variables and the winning credits room', () => {
  const tracker = trackerFor('beneath-a-steel-sky');
  const identity = { engine_id: 'sky', game_id: 'sky' };
  const vars = Array(838).fill(0);
  let sampleTime = 0;
  const accept = (room_id, completed, changes = {}, message) => {
    Object.assign(vars, changes);
    tracker.acceptSnapshot(identity, { room_id, sample_time_ms: ++sampleTime, banks: { script_vars: vars } });
    assert.equal(detections(tracker).length, completed, message);
  };

  accept(0, 0, { 640: 1, 798: 1 });
  assert.equal(tracker.report().total, 60);
  accept(33, 3, { 190: 42, 336: 42, 798: 2 });
  accept(36, 4, { 190: 69, 830: 1 });
  assert.deepEqual(tracker.report().reached, ['learned-port', 'read-report', 'unlocked-shed', 'stole-glass']);
  accept(0, 0, { 190: 0, 336: 0, 798: 1, 830: 0 });
  accept(92, 3, { 492: 42, 789: 1, 809: 1 });
  assert.deepEqual(tracker.report().reached, ['read-news', 'visited-court', 'loosened-lid']);
  accept(92, 1, { 492: 0, 789: 0, 809: 0, 515: 24828 });
  assert.equal(tracker.report().percent, 0);
  accept(0, 0, { 515: 0 });
  accept(2, 1, { 125: 42 });
  accept(4, 2, { 420: 42 });
  accept(12, 3, { 440: 42 });
  accept(7, 4, { 268: 42 }, 'Cutting the cable leaves it to be picked up');
  accept(29, 5, { 268: 69 });
  accept(14, 6, { 451: 42 });
  accept(20, 7, { 483: 42 });
  accept(14, 7, { 258: 1 }, 'A promised jammer is still pending');
  accept(14, 8, { 258: 42 });
  accept(10, 9, { 335: 42 });
  accept(26, 9, { 256: 1 }, 'Arranging surgery leaves the port uninstalled');
  accept(26, 10, { 256: 42 });
  accept(92, 11, { 519: 24829 }, 'The report can be decrypted first');
  accept(92, 12, { 523: 24830 });
  accept(92, 13, { 515: 24828 });
  accept(10, 14, { 480: 1 });
  accept(31, 15, { 348: 1 });
  accept(26, 16, { 787: 42 });
  accept(40, 17, { 822: 1 });
  accept(38, 18, { 814: 1 });
  accept(37, 20, { 810: 1, 813: 1, 814: 2 }, 'Loosening the grille leaves the passage closed');
  assert.ok(!tracker.report().reached.includes('subway-passage'));
  accept(65, 21, { 813: 2 });
  accept(67, 22, { 681: 1 });
  accept(72, 23, { 698: 1 });
  accept(73, 24, { 702: 1 }, 'The circuit board can be taken before the red card');
  assert.ok(!tracker.report().reached.includes('red-linc-card'));
  accept(73, 25, { 703: 1 });
  accept(94, 26, { 640: 0 });
  accept(95, 27, { 641: 1 });
  accept(74, 28, { 642: 1 });
  accept(76, 29, { 713: 1 });
  accept(76, 30, { 714: 1 });
  accept(75, 31, { 706: 1 });
  accept(80, 33, { 719: 2, 707: 1 }, 'Infected tissue still needs to be applied to LINC');
  accept(85, 33, {}, 'The credits room alone does not prove the final action');
  accept(81, 34, { 707: 2 });
  accept(82, 34);
  accept(102, 34, {}, 'The death screen does not complete the game');
  accept(85, 35);
  assert.equal(tracker.report().percent, 100);
  vars.fill(0);
  accept(4, 2, { 125: 42, 420: 42, 640: 1 }, 'Restoring an earlier save rebuilds the score');
});

test('SCI awards use each edition’s bit order and survive a room change without the score', () => {
  for (const [slug, game_id, index_md5, words, expected] of [
    // Pepper's Main.points flags 194 and 423 count from the low bit.
    ['pepper-s-adventures-in-time', 'pepper', '57de1ece1b3544d974a7df6c61e9bd4a',
      { 146: 0x0004, 160: 0x0080 }, ['gave-lockjaw-water', 'picked-up-the-glasses']],
    // Camelot's SetScore flags 248 and 275 count from the high bit.
    ['conquests-of-camelot-the-search-for-the-grail', 'camelot', '1c48034c50d35cf5088460c300baa94d',
      { 265: 0x0080, 267: 0x1000 }, ['asked-the-hunter-about-the-black-knight', 'fed-the-urchin']],
  ]) {
    const identity = { engine_id: 'sci', game_id, index_md5 };
    const read = (tracker, room_id, values) => {
      const globals = Object.assign(Array(300).fill(0), values);
      tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1, banks: { globals } });
      return tracker.report().reached;
    };
    const tracker = trackerFor(slug);
    assert.deepEqual(read(tracker, 120, words), expected);
    assert.deepEqual(read(trackerFor(slug), 11, words), expected);
    assert.deepEqual(read(tracker, 120, {}), []);
  }
});

test('Shivers distinguishes spent awards from an uninitialized or cleared table', () => {
  const identity = { engine_id: 'sci', game_id: 'shivers', index_md5: '5dc3653b80fee5c69f7c850c990cbbcc' };
  const globals = Array(550).fill(0);
  const read = (tracker = trackerFor('shivers')) => {
    tracker.acceptSnapshot(identity, { room_id: 1000, sample_time_ms: 1, banks: { globals } });
    return tracker.report().reached;
  };
  const tracker = trackerFor('shivers');
  assert.deepEqual(read(tracker), []);
  globals.fill(2500, 350, 370).fill(250, 370, 416).fill(300, 416, 430)
    .fill(350, 430, 480).fill(625, 480, 490).fill(1000, 490, 493)
    .fill(1500, 493, 510).fill(2750, 510, 517).fill(6500, 517, 520).fill(300, 520, 527);
  assert.deepEqual(read(tracker), []);
  globals[417] = globals[464] = globals[475] = 0;
  assert.deepEqual(read(tracker), ['played-narration-11', 'monitor-view-1', 'monitor-view-12']);
  globals[417] = 300;
  globals[464] = globals[475] = 350;
  assert.deepEqual(read(tracker), []);
  globals[493] = globals[360] = 0;
  assert.deepEqual(read(tracker), ['pulled-the-mailbox-chain', 'found-water-part']);
  globals[350] = 0;
  assert.deepEqual(read(), ['pulled-the-mailbox-chain', 'found-water-part', 'found-both-water-parts']);
  globals[360] = 2500;
  assert.deepEqual(read(tracker), ['pulled-the-mailbox-chain', 'found-water-part']);
  globals.fill(0);
  assert.deepEqual(read(tracker), []);
});

test('Shivers credits each captured Ixupi and retains the verified win in the museum tour', () => {
  const tracker = trackerFor('shivers');
  const identity = { engine_id: 'sci', game_id: 'shivers', index_md5: '5dc3653b80fee5c69f7c850c990cbbcc' };
  const accept = (room_id, captured, flags = 0, previous = 0, tour = false) => {
    const globals = Array(550).fill(0);
    Object.assign(globals, { 12: previous, 104: flags, 214: tour ? 0x0100 : 0, 547: captured });
    tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1, banks: { globals } });
    return tracker.report();
  };

  assert.deepEqual(accept(39001, 1, 0x80).reached, ['captured-water']);
  assert.deepEqual(accept(39001, 2, 0x280).reached, ['captured-water', 'captured-wax']);
  assert.deepEqual(accept(39001, 1, 0x200).reached, ['captured-wax']);
  assert.equal(accept(935, 10, 0x3ff).won, false);
  assert.equal(accept(923, 10, 0x3ff, 935).won, true);
  assert.equal(accept(39260, 10, 0x3ff, 923, true).won, true, 'Only the ending menu can enter the tour');
  assert.equal(accept(39260, 10, 0x3ff).won, false, 'A full count alone does not prove the ending');
  assert.deepEqual(accept(900, 0).reached, []);
});

test('The Island of Dr. Brain can be finished without maximum points', () => {
  const tracker = trackerFor('the-island-of-dr-brain');
  const identity = { engine_id: 'sci', game_id: 'islandbrain', index_md5: '2388efef8430b041b0f3b00b9050e4a2' };
  const accept = (room_id, previous, score, flags = {}) => {
    const globals = Object.assign(Array(260).fill(0), { 12: previous, 15: score }, flags);
    tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1, banks: { globals } });
    return tracker.report();
  };

  assert.deepEqual(accept(100, 0, 5, { 250: 0x0080 }).reached, ['solved-gears']);
  assert.deepEqual(accept(100, 0, 5, { 250: 0x4000 }).reached, ['solved-magic-square']);
  assert.equal(accept(100, 0, 390).won, false);
  assert.deepEqual(accept(420, 400, 260).reached, ['winning-ending']);
  assert.deepEqual(accept(420, 400, 390).reached, ['earned-full-puzzle-score', 'winning-ending']);
});

test('Torin’s Passage distinguishes the chapter picker from solving the previous chapter', () => {
  const tracker = trackerFor('torin-s-passage');
  const identity = { engine_id: 'sci', game_id: 'torin', index_md5: '1e28b9e1a0f897d9d31980fc347c427b' };
  const accept = (room_id, prior) => {
    tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1, banks: { globals: { 12: prior }, puzzle_flags: Array(15).fill(0) } });
    return tracker.report();
  };
  assert.deepEqual(accept(50000, -4436).reached, [], 'Room 61100 is the chapter picker');
  assert.deepEqual(accept(50000, -24636).observations, ['reached-chapter-5']);
  assert.equal(tracker.report().percent, 0);
  assert.equal(accept(50001, -15536).percent, 0);
  assert.equal(accept(51500, -4436).won, false, 'The chapter picker can also open the credits');
  assert.deepEqual(accept(51500, -14136).reached, ['reached-lycentia', 'reunited-family', 'winning-ending']);
  assert.deepEqual(tracker.report().observations, []);
});

test('Manhunter 2 does not fill the lava maze or earlier stages when the pursuit is won', () => {
  const tracker = trackerFor('manhunter-2-san-francisco');
  const identity = { engine_id: 'agi', game_id: 'mh2', index_md5: 'b412e8a126368b76696696f7632d4c16' };
  const accept = (room_id, previous, route) => {
    const vars = Object.assign(Array(256).fill(0), { 1: previous, 90: route });
    tracker.acceptSnapshot(identity, { room_id, sample_time_ms: 1, banks: { vars, object_locations: sanFranciscoInventory() } });
    return tracker.report();
  };
  assert.deepEqual(accept(186, 185, 0).observations, ['lava-maze', 'escaped-maze']);
  assert.equal(accept(187, 183, 1).won, false);
  assert.deepEqual(accept(187, 183, 4).reached, ['winning-ending']);
  assert.deepEqual(tracker.report().observations, ['ferry-building']);
});

function readState(game, banks, room_id = 1) {
  const tracker = trackerFor(game);
  const { engine_id, edition } = tracker.map;
  tracker.acceptSnapshot({ engine_id, ...edition }, { room_id, sample_time_ms: 1, banks });
  return tracker.report();
}

test('saved dialogue choices remain independent of the current SCUMM room and neighboring topics', () => {
  for (const [game, first, second, ids] of [
    ['full-throttle', 67, 69, ['asked-the-bartender-where-the-gang-went', 'asked-the-bartender-about-the-keys']],
    ['day-of-the-tentacle', 95, 96, ['asked-red-edison-why-he-looked-familiar', 'asked-red-edison-about-ben-franklin']],
    ['sam-and-max-hit-the-road', 27, 28, ['asked-the-carnival-owners-about-bruno', 'asked-the-carnival-owners-about-trixie']],
    ['the-secret-of-monkey-island', 310, 311, ['asked-the-price-of-the-sword', 'asked-the-price-of-the-shovel']],
  ]) {
    const tracker = trackerFor(game);
    const accept = (...flags) => {
      const bits = Array(60).fill(0);
      for (const flag of flags) bits[flag >> 3] |= 1 << (flag & 7);
      const banks = {
        scumm_bit_bytes: bits, running_scripts: { 138: 0, 439: 0 },
        object_owners: { 119: 255, 523: 255 }, object_state: Array(840).fill(0),
      };
      tracker.acceptSnapshot({ engine_id: 'scumm', ...tracker.map.edition },
        { room_id: 1, sample_time_ms: 1, banks });
      const report = tracker.report();
      assert.deepEqual(report, readState(game, banks));
      return report.reached;
    };
    assert.deepEqual(accept(second, first), ids, game);
    assert.deepEqual(accept(second), [ids[1]], game);
    assert.deepEqual(accept(), [], game);
  }
});

test('SCI32 puzzle words survive leaving a scene without granting skipped chapters or an ending', () => {
  const read = (game, words) => readState(game, {
    globals: { 12: 1 }, puzzle_flags: Object.assign(Array(20).fill(0), words),
  });
  const torin = 'torin-s-passage';
  assert.deepEqual(read(torin, { 7: 0x8004, 9: 1 }).reached,
    ['reached-chapter-3', 'reached-chapter-4', 'reached-chapter-5']);
  assert.deepEqual(read(torin, { 2: 4 }).reached, ['reached-chapter-2']);
  assert.deepEqual(read(torin, { 14: 0x1000 }).reached, ['reached-lycentia', 'reunited-family']);
  const larry = 'leisure-suit-larry-7-love-for-sail';
  assert.deepEqual(read(larry, { 1: 4 }).reached, ['boarded-ship', 'competition-finale']);
  assert.deepEqual(read(larry, { 1: 8 }).reached, ['boarded-ship', 'competition-finale', 'showed-certificate']);
  assert.deepEqual(read(larry, { 1: 0x1200, 5: 64 }).reached, ['unlocked-cuffs', 'broke-window', 'boarded-ship', 'won-dice']);
});

test('saved SCI flags prove visits even with an unrelated current and previous room', () => {
  for (const [game, index, mask, id] of [
    ['conquests-of-camelot-the-search-for-the-grail', 263, 0x0800, 'temple'],
    ['ecoquest-the-search-for-cetus', 159, 0x0100, 'council'],
    ['gabriel-knight-sins-of-the-fathers', 147, 0x0040, 'germany'],
    ['king-s-quest-vii-the-princeless-bride', 154, 0x0004, 'reached-etheria-gate'],
    ['rama', 305, 0x4000, 'reached-hub-camp'],
    ['space-quest-6-roger-wilco-in-the-spinal-frontier', 252, 0x0040, 'funeral'],
    ['space-quest-iv-roger-wilco-and-the-time-rippers', 116, 0x1000, 'time-pod'],
    ['space-quest-v-the-next-mutation', 184, 0x0800, 'wd40-ship'],
    ['the-island-of-dr-brain', 252, 0x0100, 'microscope'],
    ['leisure-suit-larry-in-the-land-of-the-lounge-lizards', 111, 0x2000, 'penthouse'],
    ['police-quest-in-pursuit-of-the-death-angel-pq1sci', 135, 0x1000, 'hotel-delphoria'],
  ]) {
    const globals = Array(700).fill(0);
    assert.deepEqual(readState(game, { globals }).reached, [], game);
    globals[index] = mask;
    assert.deepEqual(readState(game, { globals }).reached, [id], game);
  }
  const game = 'phantasmagoria-2-a-puzzle-of-flesh';
  const globals = Array(300).fill(0);
  globals[205] = 5;
  assert.deepEqual(readState(game, { globals }).reached,
    ['reached-chapter-2', 'reached-chapter-3', 'reached-chapter-4', 'reached-chapter-5']);
});

function sanFranciscoInventory() {
  const object_locations = [199, 112, 124, 112, 122, 111, 127, 111, 134, 132, 133, 109, 115,
    115, 117, 125, 128, 118, 136, 138, 142, 144, 123, 165, 136, 170, 147, 123, 123, 123, 123, 123];
  return object_locations;
}

test('Manhunter 2 checks carried objects and the full underground control configuration', () => {
  const object_locations = sanFranciscoInventory();
  const vars = Array(256).fill(0);
  const read = () => readState('manhunter-2-san-francisco', { object_locations, vars }).reached;
  assert.deepEqual(read(), []);
  object_locations[17] = object_locations[8] = 255;
  Object.assign(vars, { 149: 91, 150: 22, 151: 22 });
  assert.deepEqual(read(), ['camera', 'walking-stick']);
  vars[152] = 22;
  assert.deepEqual(read(), ['camera', 'walking-stick', 'underground-control']);
});

test('Curse of Monkey Island recovers the part from later puzzles without filling optional tasks', () => {
  const banks = { scumm_bit_bytes: Array(85).fill(0), object_state: Array(1300).fill(0) };
  const read = () => readState('the-curse-of-monkey-island', banks);
  banks.scumm_bit_bytes[14] = 0x40;
  assert.deepEqual(read().reached, ['part-2', 'part-3', 'part-4', 'reached-skull-island']);
  banks.scumm_bit_bytes[14] = 0;
  banks.object_state[1299] = 2;
  assert.deepEqual(read().reached, ['part-2', 'part-3', 'part-4', 'part-5', 'part-6', 'prepared-rum-keg']);
});
