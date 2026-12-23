import { parse } from 'yaml';
import { z } from 'zod';
import { leaves, orderedRules } from './tracker.mjs';

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const roomId = z.number().int().nonnegative();
const bankIndex = z.number().int().min(0).max(4095);
const integer = z.number().int();
const mask = integer.min(1).max(0x7fffffff);
const equals = z.union([integer, z.boolean()]);
const oneOf = z.array(integer).min(1).max(16);
const bankName = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const bankSlot = z.object({
  bank: bankName,
  index: bankIndex,
}).strict();
const keyedSlot = z.object({ bank: bankName, key: z.string().min(1).max(80) }).strict();
const flagSlot = bankSlot.extend({
  temporary: z.literal(true).optional(),
  mask: mask.refine(value => (value & (value - 1)) === 0, 'Expected a single-bit mask'),
});
const bankPredicate = z.union([
  bankSlot.extend({ equals, temporary: z.literal(true).optional() }),
  bankSlot.extend({ mask, equals: integer }),
  keyedSlot.extend({ mask, equals: integer }),
  bankSlot.extend({ one_of: oneOf }),
]);
const bankRangePredicate = z.object({
  bank: bankName,
  start: bankIndex,
  length: integer.min(2).max(64),
  mask: mask.optional(),
  includes: integer,
}).strict().refine(rule => rule.start + rule.length <= 4096, 'Bank range exceeds the last slot');
const roomPredicate = z.object({
  room_ready: z.boolean().optional(),
});
const predicate = z.union([
  bankPredicate,
  bankRangePredicate,
  roomPredicate.extend({ room: slug }).strict(),
  roomPredicate.extend({ room_id: roomId }).strict(),
  z.object({ variable: slug, equals }).strict(),
  z.object({ variable: slug, one_of: oneOf }).strict(),
  z.object({ variable: slug, at_least: integer.min(1).max(0x7fffffff) }).strict(),
  z.object({ variable: slug, between: z.tuple([integer, integer]).refine(
    ([low, high]) => low <= high && high - low < 128, 'Expected an inclusive range of at most 128 integers',
  ) }).strict(),
  z.object({ flag: slug, equals: z.boolean().default(true) }).strict(),
  z.object({ object: slug, equals: integer }).strict(),
  z.object({ object: slug, one_of: oneOf }).strict(),
  z.object({ milestone: slug }).strict(),
  z.object({ all: z.array(z.lazy(() => predicate)).min(1).max(16) }).strict(),
  z.object({ any: z.array(z.lazy(() => predicate)).min(1).max(16) }).strict(),
]);
const entry = z.object({
  id: slug,
  label: z.string().min(1).max(200),
  when: predicate,
  implies: z.array(slug).min(1).optional(),
}).strict();
const mapSchema = z.object({
  schema_version: z.literal(1),
  game: slug,
  engine_id: z.string().min(1).max(80),
  edition: z.object({ game_id: slug, index_md5: z.string().regex(/^[a-f0-9]{32}$/) }).strict().optional(),
  scoring: z.literal('highest_stage').optional(),
  completion_milestone: slug.optional(),
  telemetry: z.literal('snapshot'),
  rooms: z.record(slug, roomId).optional(),
  variables: z.record(slug, z.union([bankSlot, keyedSlot])).optional(),
  flags: z.record(slug, flagSlot).optional(),
  objects: z.record(slug, bankIndex).optional(),
  milestones: z.array(entry.extend({ temporary: z.literal(true).optional() })).min(1),
  observations: z.array(entry).min(1).optional(),
}).strict();

export function compileGameProgress(game, source) {
  slug.parse(game);
  const map = mapSchema.parse(parse(source, { maxAliasCount: 0, stringKeys: true }));
  const ids = new Set();
  if (map.observations && !map.completion_milestone) {
    throw new Error(`Separate observations require a checklist with an explicit ending: ${game}`);
  }
  const observationIds = new Set(map.observations?.map(({ id }) => id));
  for (const milestone of orderedRules(map)) {
    const { id, when, implies } = milestone;
    if (map.game !== game || ids.has(id) || leaves(when).some(rule => rule.milestone && !ids.has(rule.milestone))) {
      throw new Error(`Invalid game, milestone ID or milestone reference in game internals map: ${game}`);
    }
    if (!observationIds.has(id) && leaves(when).some(rule => observationIds.has(rule.milestone))) {
      throw new Error(`Milestones cannot require optional observations: ${game}:${id}`);
    }
    if (implies && (map.scoring || new Set(implies).size !== implies.length ||
        implies.some(prior => !ids.has(prior)))) {
      throw new Error(`Invalid implied milestone in ${game}:${id}; use distinct earlier checklist milestones`);
    }
    if (milestone.temporary && (map.scoring || id === map.completion_milestone)) {
      throw new Error(`Only intermediate checklist milestones can be temporary: ${game}:${id}`);
    }
    milestone.when = resolveReferences(when, map, id);
    for (const rule of leaves(milestone.when)) {
      // Native previous-room slots are as transient as the current room.
      if ((map.engine_id === 'sci' && rule.bank === 'globals' && rule.index === 12) ||
          (map.engine_id === 'agi' && rule.bank === 'vars' && rule.index === 1)) rule.temporary = true;
    }
    ids.add(id);
  }
  if (map.completion_milestone &&
      (map.scoring || map.milestones.at(-1).id !== map.completion_milestone)) {
    throw new Error(`Completion must be the final milestone of a checklist: ${game}`);
  }
  return map;
}

function resolveReferences(rule, map, milestone) {
  const lookup = (section, label) => {
    const entries = map[section];
    if (!entries || !Object.hasOwn(entries, label)) {
      throw new Error(`Unknown ${section.slice(0, -1)} "${label}" in milestone "${milestone}" for game internals map: ${map.game}`);
    }
    return entries[label];
  };
  if (rule.all) return { all: rule.all.map(child => resolveReferences(child, map, milestone)) };
  if (rule.any) return { any: rule.any.map(child => resolveReferences(child, map, milestone)) };
  if ('includes' in rule) {
    const { bank, start, length, mask, includes: equals } = rule;
    return { any: Array.from({ length }, (_, offset) => ({
      bank, index: start + offset, equals, ...(mask === undefined ? {} : { mask }),
    })) };
  }
  if ('room' in rule) {
    const { room, ...condition } = rule;
    return { ...condition, room_id: lookup('rooms', room) };
  }
  if ('variable' in rule) {
    const { variable, ...condition } = rule;
    const slot = lookup('variables', variable);
    // Lower score bands to the existing predicate so unrelated map revisions stay stable.
    if (condition.between) {
      const [low, high] = condition.between;
      return { ...slot, one_of: Array.from({ length: high - low + 1 }, (_, i) => low + i) };
    }
    if (condition.at_least) {
      // Cover the remaining signed 32-bit counter values with aligned blocks.
      // For 5+, the blocks are 5, 6-7, 8-15, 16-31, ... (at most 31 masks).
      const any = [];
      for (let first = condition.at_least; first <= 0x7fffffff;) {
        const width = first & -first;
        any.push({ ...slot, mask: -width, equals: first });
        first += width;
      }
      return { any };
    }
    return { ...slot, ...condition };
  }
  if ('flag' in rule) {
    const flag = lookup('flags', rule.flag);
    return { ...flag, equals: rule.equals ? flag.mask : 0 };
  }
  if ('object' in rule) {
    const { object, ...condition } = rule;
    return { bank: 'object_state', index: lookup('objects', object), ...condition };
  }
  return rule;
}
