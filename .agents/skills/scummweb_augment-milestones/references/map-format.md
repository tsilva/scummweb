# Writing a story map

Use the [skill](../SKILL.md) for what earns credit and the
[compiler](../../../../lib/game-progress/compile.mjs) for accepted predicates.
Keep one YAML file per launch slug in [the map directory](../../../../data/game-internals/).
Keep drafts outside that directory. The generator compiles every YAML file there.
The filename without its extension must equal `game`.

## Identity

For edition matching, use the checksum reported in `identity.index_md5`.
SCI hashes the complete `resource.map` when present. For numbered SCI32
volumes, hash the ASCII manifest of matching `resmap.000` through
`resmap.099` files in volume order. Each line is the lowercase filename,
a colon, its complete lowercase MD5, and a line feed. The original English
Windows GrimE games hash the first 5,000 bytes of `vox0001.lab` or
`artall.m4b`, respectively.

Elvira I and II require the complete Amiga `gameamiga` fingerprint.
Use the detected native `edition.game_id` and `edition.index_md5` when a rule
depends on particular script or data layouts.

## Fields and predicates

Define `schema_version: 1`, `telemetry: snapshot`, `game`, `engine_id`, and ordered `milestones`
with stable IDs and display labels. Name engine state in the optional maps below.

| Mapping | Definition | Example predicate |
| --- | --- | --- |
| `rooms` | Native room ID | `{ room: ending-credits }` |
| `variables` | `{ bank, index }` or snapshot `{ bank, key }` | `{ variable: ending-outcome, one_of: [1, 3, 4] }` |
| `flags` | `{ bank, index, mask }` with one bit set | `{ flag: escaped-atlantis, equals: false }` |
| `objects` | Numeric object ID | `{ object: airlock-exit, equals: 1 }` |

Rules support numeric `room_id`, `room_ready`, direct bank predicates,
`all`, `any`, and references to earlier milestones. Snapshot rules can scan
contiguous ranges, for example
`{ bank: globals, start: 228, length: 35, mask: 0x0fff, includes: 795 }`.
For an inclusive band of up to 128 consecutive integers, use
`{ variable: score, between: [26, 50] }`. The compiler expands the band
to a list of accepted values. For a signed 32-bit counter that keeps
increasing after an event, use a positive threshold such as
`{ variable: searches, at_least: 5 }`. The compiler translates this to
bit masks that cover every value from the threshold through 2,147,483,647.

An entry has an `id`, a `label` and a `when` predicate. Use lower-case
hyphenated IDs unique across both lists. A direct masked test compares the
masked value with `equals`. For example, `{ bank: hotspot_flags, key: "10040",
mask: 0x80, equals: 0x80 }` checks a keyed bit. Verify word order, signedness,
bit numbering and the bank's indexing scheme in the [native state reference](../../../../docs/native-telemetry.md).
A missing slot differs from a known zero. Even alternative branches in a
scoring rule need their referenced bank slots present.

## Ordering and proof

- Omit `scoring` for a checklist. Set `completion_milestone` to the final ID
  for an explicit win. Linear `scoring: highest_stage` cannot combine with
  `completion_milestone` or `implies`. See [completion and rounding](../SKILL.md#how-progress-is-calculated).
- `{ milestone: earlier-id }` tests an earlier direct match. The tracker then
  follows `implies: [earlier-id]` backwards, transitively. Use this only if every
  matching route requires that earlier action. Prove each prerequisite separately
  where possible. Different outcomes may share a prerequisite.
- A top-level `observations` list requires an explicit checklist ending. Its
  rules run after intermediate steps and before that ending. Observations may
  have `implies`, and an ending may imply a scene. A milestone predicate cannot
  require an observation. A temporary match cannot grant points through
  `implies`.
- Current rooms, running scripts and previous rooms (SCI `globals[12]`, AGI
  `vars[1]`) are temporary. Mark reversible named flags, direct indexed bank
  equality checks or entire intermediate checklist entries with `temporary: true`.
  A temporary branch of `any` leaves lasting alternatives eligible. An `all`
  requiring temporary evidence cannot score by itself. Never remove the room
  guard to make the other half of the conjunction score. A later saved outcome
  can still prove the earlier step.
