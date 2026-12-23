// Shared by ScummWEB and the published browser module. Keep this free of Node dependencies.
export function leaves(rule) {
  const children = rule.all ?? rule.any;
  return children ? children.flatMap(leaves) : [rule];
}

function matches(rule, direct, test) {
  if (rule.all) return rule.all.every(child => matches(child, direct, test));
  if (rule.any) return rule.any.some(child => matches(child, direct, test));
  return rule.milestone ? direct.has(rule.milestone) : test(rule);
}

// A win can imply an earlier scene. Evaluate observations just before
// the ending so all implications still point backwards.
export function orderedRules({ milestones, observations }) {
  if (!observations?.length) return milestones;
  return [...milestones.slice(0, -1), ...observations, milestones.at(-1)];
}

function hasValue(banks, rule) {
  return typeof banks?.[rule.bank]?.[rule.key ?? rule.index] === typeof (rule.equals ?? rule.one_of[0]);
}

function matchesSnapshot(rule, { room_id, room_ready, banks }) {
  if ('room_id' in rule) return room_id === rule.room_id &&
    (rule.room_ready === undefined || room_ready === rule.room_ready);
  if (!hasValue(banks, rule)) return false;
  const value = banks[rule.bank][rule.key ?? rule.index];
  if (rule.one_of) return rule.one_of.includes(value);
  if (rule.mask) return (value & rule.mask) === rule.equals;
  return value === rule.equals;
}

// Ignore temporary evidence branch by branch. An alternative saved flag can
// still prove a visit. Never strip the room guard from a conjunction.
function temporary(rule) {
  return 'room_id' in rule || rule.bank === 'running_scripts' || rule.temporary;
}

function includePrerequisites({ scoring, milestones }, direct, rules) {
  if (scoring === 'highest_stage') {
    const last = milestones.findLastIndex(({ id }) => direct.has(id));
    return new Set(milestones.slice(0, last + 1).map(({ id }) => id));
  }
  // All implications point backwards. Do this after testing direct references.
  for (let i = rules.length - 1; i >= 0; i--) {
    const { id, implies } = rules[i];
    if (implies && direct.has(id)) for (const prior of implies) direct.add(prior);
  }
  return direct;
}

export class GameProgress {
  constructor(map) {
    this.map = map;
    this.rules = orderedRules(map);
    this.variableRules = map.milestones.flatMap(({ when }) => leaves(when)).filter(rule => 'bank' in rule);
    this.ending = map.completion_milestone ?? (map.scoring === 'highest_stage' ? map.milestones.at(-1).id : null);
    // Count a checkpoint if it has a scoring branch or a later nonterminal
    // outcome proves it. The ending itself always has a place in the total.
    this.counted = this.provenBy(() => true);
    if (this.ending) this.counted.add(this.ending);
    this.reached = new Set();
    this.reason = this.variableRules.length ? 'missing_game_variables' : 'missing_room_telemetry';
  }

  get usesSnapshots() {
    return this.map.telemetry === 'snapshot';
  }

  provenBy(test, endingReached = false) {
    const direct = new Set();
    for (const { id, when, temporary: transient } of this.map.milestones) {
      if (id !== this.ending && !transient && matches(when, direct, rule => !temporary(rule) && test(rule))) {
        direct.add(id);
      }
    }
    if (endingReached) direct.add(this.ending);
    return includePrerequisites(this.map, direct, this.rules);
  }

  acceptSnapshot(identity, snapshot) {
    const { engine_id, edition } = this.map;
    this.reached = new Set();
    this.observations = [];
    if (identity.engine_id !== engine_id) {
      this.reason = 'engine_mismatch';
    } else if (edition && (identity.game_id !== edition.game_id || identity.index_md5 !== edition.index_md5)) {
      this.reason = 'edition_mismatch';
    } else if (!this.variableRules.every(rule => hasValue(snapshot.banks, rule))) {
      this.reason = 'missing_game_variables';
    } else if (!this.variableRules.length && snapshot.room_id == null) {
      this.reason = 'missing_room_telemetry';
    } else {
      this.reason = null;
      const test = rule => matchesSnapshot(rule, snapshot);
      const direct = new Set();
      for (const { id, when } of this.rules) {
        if (matches(when, direct, test)) direct.add(id);
      }
      const observed = includePrerequisites(this.map, direct, this.rules);
      // Explicit winning conditions can require a credits room or ending
      // script. Only the complete, guarded rule can grant a win.
      const proven = this.provenBy(test, observed.has(this.ending));
      for (const { id } of this.rules) {
        if (this.counted.has(id) && proven.has(id)) this.reached.add(id);
        else if (observed.has(id)) this.observations.push(id);
      }
    }
  }

  report() {
    const { game, milestones, completion_milestone } = this.map;
    const total = this.counted.size;
    const info = { game, total };
    if (!total) return { ...info, state: 'unavailable', reason: 'no_scoring_milestones' };
    if (this.reason) return { ...info, state: 'unavailable', reason: this.reason };
    const complete = this.ending ? this.reached.has(this.ending) : this.reached.size === total;
    const reached = [...this.reached];
    return { ...info, state: 'tracked', completed: reached.length,
      percent: complete ? 100 : Math.min(99, Math.round(reached.length * 100 / total)),
      ...(completion_milestone && { won: complete }),
      latest_milestone: milestones.findLast(m => this.reached.has(m.id))?.label ?? null,
      reached, observations: [...this.observations] };
  }

  get nextMilestone() {
    if (this.map.completion_milestone) return null;
    return this.map.milestones.find(({ id }) => this.counted.has(id) && !this.reached.has(id))?.label ?? null;
  }
}
