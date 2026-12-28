---
name: scummweb_augment-milestones
description: Add, expand, audit or explain ScummWEB story milestones and progress percentages. Use for snapshot recovery, observation replacements, edition-specific game maps and evidence gaps in native telemetry.
---

# Augment ScummWEB milestones

Maximize the distinct accomplishments recoverable from **one current native
snapshot**. A fresh tracker and a reused tracker given the same edition, map
revision and snapshot must agree, even after loading an older save. Never
reconstruct progress from event history, elapsed time, a library best, prior
samples or extra fields in native saves. A revised map can reinterpret an old
save without migrating it. Progress can fall after a rollback or loss of proof.

## Establish scope and coverage

- Keep explanation and audit-only requests read-only. Identify the requested
  games by launch slug in [the maps](../../../data/game-internals/). Check engine,
  platform, language, release, game ID and fingerprint against the actual edition.
  Separate demos, remakes and imports. Engine support alone says nothing about
  map coverage. For catalog gaps compare launch slugs with the current catalog,
  grouping bundled and imported full games and demos separately.
- From the repository root, run the following before and after edits. Omit slugs
  for the whole catalog. Each JSON line describes one game, followed by totals
  including endings. Use `--ids` for ordered IDs and revisions. Compare IDs as
  well as net counts to catch replacements and unexpected losses.

  ```sh
  node .agents/skills/scummweb_augment-milestones/scripts/coverage.mjs
  node .agents/skills/scummweb_augment-milestones/scripts/coverage.mjs --ids elvira-ii-the-jaws-of-cerberus
  ```

- For a broad pass, look first for missing intermediate progress, sparse chapters,
  generic counters and observation-only scenes. Revisit unchanged games by engine
  after finding a new evidence source. A small map can be complete and a large one
  can still miss a chapter. There is no milestone quota or upper limit.

## Decide what earns credit

1. Trace each candidate to the edition's native scripts, data and save/load code.
   Record the initial value, writer, polarity, later writes and resets, scope,
   serialization and what the field proves. Cite the writer or native source
   beside non-obvious rules. Check skips,
   retries, different orders, character changes, alternate routes and failure paths.
   Use [the engine examples](references/evidence.md) to identify likely traps.
2. Count a separate discovery, conversation, puzzle step, acquisition, use,
   first visit or other outcome when the game distinguishes it independently.
   Label the narrowest fact proved. Merge equivalent routes, automatic side effects,
   renames and repeated interactions. Two flags set by the same action can still
   describe one outcome. Exclude automatic intro, tutorial and initial inventory credit.
3. Prefer saved one-time awards, discovery flags, named outcomes and persistent
   stage changes. Check whether an item can be dropped, consumed or acquired by
   another route. Use an aggregate only for what its value establishes when
   individual outcomes cannot be identified. Replace generic counts when named
   evidence becomes available. Never score both representations of the same work.
4. Seek a durable alternative for a fleeting scene, then a later mandatory
   consequence. If neither exists, keep useful detail as an observation. A
   different recoverable action gets a new ID, even in the same chapter. Preserve
   existing valid IDs, labels, relative order and endings. Explain corrections,
   removals and reclassifications. Leave genuinely ambiguous outcomes unscored.
5. If the game saves a fact the sampler omits, inspect [native fields](../../../docs/native-telemetry.md)
   and the [query interface](../../../docs/maintaining-scummweb.md#querying-game-state).
   Within scope, expose the smallest read-only native field at a safe update boundary.
   Preserve native indices and types, handle absent objects and resolve references
   again after load. Check sampling limits and make sure adding a field cannot
   displace an existing one. Avoid synthetic history, loading resources just to inspect them
   or exporting puzzle logic from the engine. Follow [$scummweb_upgrade-scummvm](../scummweb_upgrade-scummvm/SKILL.md)
   for patch memory, rebuild and runtime validation. Otherwise report the missing
   signal and the evidence needed to use it.

## How progress is calculated

Use the [map format](references/map-format.md) for rule syntax and ordering.
The [tracker](../../../lib/game-progress/tracker.mjs) implements these rules.

- A mismatched engine or required edition, incomplete required state or no
  scoring milestones gives unavailable progress. Clear stale results. A known
  zero is valid. Missing observation-only values cannot invalidate the score.
- Each scored ID has equal weight. The denominator includes optional, mutually
  exclusive and character-specific outcomes and the designated ending. A scored
  intermediate step needs its own lasting evidence or proof from a later
  intermediate step. A win alone cannot make an otherwise unprovable step count.
  Observations contribute to neither numerator nor denominator.
- A checklist credits verified outcomes and mandatory prerequisites. For a truly
  linear `highest_stage` map the furthest proven stage credits the entire prefix.
  `reached` lists the unique credited IDs in map order, `completed` is its length
  and `latest_milestone` is the furthest credited label.
- Unfinished progress is `min(99, round(100 × completed / total))`. Even 199 of
  200 stays at 99%. Completion gives 100% without filling in skipped goals.
  An explicit checklist requires its verified `completion_milestone` and reports
  `won`. A linear map requires its final stage. A plain checklist without a
  designated ending requires all scored entries.
- Guard victory with the actual winning branch. Compare death, failure, menu
  credits, chapter selection, replay and the state just before victory. Full
  points alone can leave a puzzle unsolved. A guarded ending may be visible only
  during a script or credits scene. Check the sample before a blocking transition.

## Verify and report

- Add focused positive and near-miss cases to [the tests](../../../test/game-progress.test.mjs).
  Check exact IDs as well as percentages. Exercise fresh and reused trackers,
  earlier and later saves, moving away, stopping scripts, item loss, alternate
  paths, edition mismatch, missing required slots after a win, missing optional
  fields and the real ending when changing its rule.
- Run `node --test test/game-progress.test.mjs` and `git diff --check`. The
  [catalog audit](../../../test/helpers/story-snapshots.mjs) exercises synthetic
  snapshots, duplicate direct proofs and rollback. Every published milestone
  must score and every game needs intermediate progress. Run
  `node scripts/generate-game-progress.mjs` to refresh local browser assets after
  map changes. For provider changes also run `node --test test/native-telemetry.test.mjs`
  against the rebuilt assets. Follow repository checks for affected consumers.
- With matching game data, check the real opening for zero credit, then compare
  before, after, after leaving or spending the item and on a bypass. Use isolated
  native saves. Load earlier and later slots in a fresh engine with fresh trackers.
  Wait for the restored state and compare the relevant fields, reached IDs, totals
  and win state. A successful load request alone proves nothing about recovery.
  Ignore unrelated animation and timer changes. Include a pre-change save when available.
  Distinguish games without native saves and endings that cannot be saved.
- Report per-game and aggregate changes, unchanged targets and why, observation
  changes, new signals, revisions and unresolved gaps. Separate script inspection,
  synthetic tests, launch checks, constructed save round trips, actual gameplay
  restores and verified endings. A constructed save tests serialization. A
  zero-progress reload tests the opening. Neither proves late-game reachability.
  For live checks, compare the deployed index and the exact module loaded by
  the [browser tracker](../../../docs/game-progress.md#browser-tracker) against
  the intended build, including the versioned CDN bytes.
