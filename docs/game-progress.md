# Game internals and story progress

Use [`$scummweb_augment-milestones`](../.agents/skills/scummweb_augment-milestones/SKILL.md) to expand or audit
[story maps](../data/game-internals/). It owns the rules for milestone evidence,
scoring and verification.

## What counts toward progress

See [how progress is calculated](../.agents/skills/scummweb_augment-milestones/SKILL.md#how-progress-is-calculated)
for scored outcomes, observations, rounding and completion.

## Authoring maps

See the [map format](../.agents/skills/scummweb_augment-milestones/references/map-format.md) and
[edition examples](../.agents/skills/scummweb_augment-milestones/references/evidence.md).
The [native state reference](native-telemetry.md) lists the available fields.

## Browser tracker

`pnpm run prepare` generates the local tracker and index. Run
`node scripts/generate-game-progress.mjs` to regenerate them separately.

1. Read `/game-progress/index.json`. Its schema v1 lists launch slugs with
   `telemetry`, `edition_specific`, and content-derived `revision`.
2. The [player](../app/game-player/story-progress.mjs) imports the versioned
   CDN module when configured and falls back to `/game-progress/v1.mjs?v=<revision>`.
   Call `createTracker(slug, revision)` once per session. A mismatched revision fails.
3. Call `acceptSnapshot(identity, snapshot)` with a complete sample.
4. Call `report()` for current progress and `nextMilestone` for the next
   label when provided. Show just the percentage to avoid spoilers.

AgentSCUMM uses the tracker in its spectator and run logs. Its stop conditions
use raw evaluator telemetry.

## Recently Played

Cards can show the highest verified percentage observed for each copy and map
revision, including [activity synced through Dropbox](dropbox-save-sync.md#recently-played-across-devices).
Visible cards also check for progress in their saves. Continue opens the latest
eligible save. The revision covers both the map and the tracker code.
ScummWEB autosaves may cache a percentage alongside the native files.
Older percentages are ignored after a revision change. The next verified
snapshot supplies the new percentage. Native game saves are unaffected.
For the bundled English DOS CD edition of Flight of the Amazon Queen, a
decodable selected Continue save takes precedence. The decoder covers native
v0 and v1 saves for CEM10. Other existing saves contribute after you resume.
Imported editions need a matching fingerprint. Copies without verified
progress have no bar.

## Map coverage

Use `/game-progress/index.json` for available launch slugs and the
[coverage tool](../.agents/skills/scummweb_augment-milestones/SKILL.md#establish-scope-and-coverage) for local counts.
See [bundled editions and winning conditions](../.agents/skills/scummweb_augment-milestones/references/evidence.md#bundled-editions-and-their-winning-conditions)
for the 14 bundled full games.
