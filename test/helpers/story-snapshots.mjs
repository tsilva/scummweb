// Build synthetic witnesses for the compiled predicates. A satisfiable predicate
// need not describe a reachable game state, so keep native route tests too.
import assert from 'node:assert/strict';
import { leaves } from '../../lib/game-progress/tracker.mjs';

function branches(rule, byId) {
  if (rule.milestone) return branches(byId.get(rule.milestone).when, byId);
  if (rule.any) return rule.any.flatMap(child => branches(child, byId));
  if (rule.all) return rule.all.reduce((prefixes, child) => {
    const suffixes = branches(child, byId);
    return prefixes.flatMap(prefix => suffixes.map(suffix => [...prefix, ...suffix]));
  }, [[]]);
  if (rule.one_of) return rule.one_of.map(equals => [{ ...rule, equals }]);
  return [[rule]];
}

function blankSnapshot(tracker) {
  const banks = {};
  const rules = tracker.rules.flatMap(({ when }) => leaves(when));
  for (const { bank, index, key, equals } of rules.filter(rule => rule.bank)) {
    if (key !== undefined) (banks[bank] ??= {})[key] = typeof equals === 'boolean' ? false : 0;
    else {
      const values = banks[bank] ??= [];
      while (values.length <= index) values.push(0);
      if (typeof equals === 'boolean') values[index] = false;
    }
  }
  return { schema_version: 1, room_id: null, sample_time_ms: 1, banks };
}

function witness(template, branch) {
  const snapshot = structuredClone(template);
  for (const rule of branch) {
    if ('room_id' in rule) {
      snapshot.room_id = rule.room_id;
      if ('room_ready' in rule) snapshot.room_ready = rule.room_ready;
    } else {
      const bank = snapshot.banks[rule.bank];
      const slot = rule.key ?? rule.index;
      bank[slot] = rule.mask ? (bank[slot] & ~rule.mask) | rule.equals : rule.equals;
    }
  }
  // Reject contradictory alternatives, including overlapping bits of one slot.
  for (const rule of branch) {
    if ('room_id' in rule) {
      if (rule.room_id !== snapshot.room_id ||
          ('room_ready' in rule && snapshot.room_ready !== rule.room_ready)) return;
    } else {
      const value = snapshot.banks[rule.bank][rule.key ?? rule.index];
      if ((rule.mask ? value & rule.mask : value) !== rule.equals) return;
    }
  }
  return snapshot;
}

export function auditStorySnapshots(create) {
  const tracker = create();
  const { game, engine_id, edition } = tracker.map;
  const milestones = tracker.rules;
  const identity = { engine_id, ...edition };
  const byId = new Map(milestones.map(entry => [entry.id, entry]));
  const template = blankSnapshot(tracker);
  const check = (subject, snapshot) => {
    subject.acceptSnapshot(identity, snapshot);
    return [subject.report(), subject.nextMilestone];
  };
  const baseline = check(create(), template);
  const cases = [];
  const credited = new Set();
  const directProofs = new Map();
  const ending = milestones.at(-1).id;
  const slotId = rule => rule.bank + '/' + (rule.key ?? rule.index);
  const required = new Set(tracker.variableRules.map(slotId));
  const optional = (tracker.map.observations ?? []).flatMap(({ when }) => leaves(when))
    .filter(rule => rule.bank && !required.has(slotId(rule)));
  const temporary = tracker.variableRules.filter(rule => rule.temporary);
  let winningState;
  for (const { id, when } of milestones) {
    const name = game + '/' + id;
    let count = 0;
    const proofs = new Set();
    for (const branch of branches(when, byId)) {
      const snapshot = witness(template, branch);
      if (!snapshot) continue;
      // Ignore room alternatives and other transient witnesses. Only compare
      // direct evidence. Different actions can imply the same prerequisite.
      if (branch.every(rule => rule.bank && rule.bank !== 'running_scripts' && !rule.temporary)) {
        proofs.add(JSON.stringify(branch.map(rule => JSON.stringify([
          rule.bank, rule.key ?? rule.index, rule.mask, rule.equals,
        ])).sort()));
      }
      const cold = check(create(), snapshot);
      assert.ok(cold[0].reached?.includes(id) || cold[0].observations?.includes(id), name);
      const report = cold[0];
      assert.equal(report.completed, report.reached.length, name);
      assert.ok(report.completed <= report.total && report.total > 0, name);
      assert.equal(report.percent === 100, report.reached.includes(ending), name);
      assert.ok(!report.observations.some(x => report.reached.includes(x)), name);
      if (optional.length) {
        const partial = structuredClone(snapshot);
        for (const { bank, index, key } of optional) delete partial.banks[bank][key ?? index];
        const [withoutDetails] = check(create(), partial);
        assert.deepEqual(withoutDetails.reached, report.reached, name + ' without observations');
        assert.equal(withoutDetails.percent, report.percent, name + ' without observations');
      }
      if (report.reached.includes(ending)) {
        winningState = snapshot;
      } else {
        for (const x of report.reached) credited.add(x);
        // Move away and stop running scripts without changing the saved flags.
        // Only clear marked bits. The same word can contain lasting flags.
        const next = structuredClone(snapshot);
        next.room_id = 65535;
        next.room_ready = false;
        if (next.banks.running_scripts) next.banks.running_scripts.fill(0);
        for (const { bank, index, mask } of temporary) {
          if (mask) next.banks[bank][index] &= ~mask;
          else next.banks[bank][index] = -1;
        }
        const [moved] = check(create(), next);
        assert.deepEqual(moved.reached, report.reached, name + ' after leaving');
        assert.equal(moved.percent, report.percent, name + ' after leaving');
      }
      assert.deepEqual(check(tracker, snapshot), cold, name + ' after prior state');
      assert.deepEqual(check(tracker, template), baseline, name + ' rollback');
      assert.deepEqual(check(tracker, snapshot), cold, name + ' restore');
      count++;
    }
    assert.ok(count, name + ' has no satisfiable branch');
    if (proofs.size && tracker.counted.has(id) && id !== ending && !byId.get(id).temporary) {
      const signature = JSON.stringify([...proofs].sort());
      assert.ok(!directProofs.has(signature), name + ' repeats the saved evidence for ' + directProofs.get(signature));
      directProofs.set(signature, id);
    }
    cases.push({ id, count, scored: tracker.counted.has(id) });
  }
  credited.add(ending);
  assert.deepEqual(credited, tracker.counted, game + ' scoring coverage');
  // Check each missing slot after a win, including slots tested against zero.
  const slots = new Set();
  for (const { bank, index, key } of tracker.variableRules) {
    const slot = key ?? index;
    const name = game + '/' + bank + '/' + slot;
    if (slots.has(name)) continue;
    slots.add(name);
    tracker.acceptSnapshot(identity, winningState);
    const partial = structuredClone(winningState);
    partial.banks[bank][slot] = null;
    tracker.acceptSnapshot(identity, partial);
    assert.equal(tracker.report().reason, 'missing_game_variables', name);
    assert.equal(tracker.reached.size, 0, name);
    assert.deepEqual(tracker.observations, [], name);
    assert.deepEqual(check(tracker, template), baseline, name + ' after missing telemetry');
  }
  if (edition) {
    tracker.acceptSnapshot({ ...identity, index_md5: '' }, template);
    assert.equal(tracker.report().reason, 'edition_mismatch', game);
  }
  return cases;
}
