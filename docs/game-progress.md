# Game internals and story progress

[`data/game-internals/`](../data/game-internals/) contains the supported
game maps. Each YAML file is the source for its edition, native identifiers,
and milestone rules. The tracker evaluates one complete [native snapshot](maintaining-scummweb.md#evaluator-telemetry)
at a time. A fresh tracker and a running tracker given the same identity, map
revision and snapshot must return the same report. After loading a save, the
restored engine state supplies the evidence for the current map.

### What counts toward progress

`reached` lists scored IDs in map order. `completed` is its length and
`latest_milestone` names the furthest scored milestone. `total` includes
the ending and checkpoints with an independent scoring rule or proof from
a later intermediate checkpoint. There is no fixed limit on the number of
milestones. The tracker rounds the completed fraction to a whole percent
and caps it at 99% until the winning milestone or final linear stage is
reached. With 199 of 200 checkpoints complete, the tracker still shows
99%. A verified win gives 100% even if the player skipped optional
checkpoints. A plain checklist without a designated ending requires all
scored checkpoints for 100%.

Optional and character-specific actions count toward the same total. For
example, a fighter in Quest for Glory can earn combat awards that another
character skips. A map revision can change the percentage for an existing
save. The tracker evaluates the new rules against the restored state and
never needs to migrate a list of earned IDs.

Every entry in a published map's `milestones` list contributes to the total.
The report's `observations` lists temporary details and milestones whose
current evidence is still too weak to score. For example, an airport visit
in The Last Crusade appears here while Indy is there. A rescue can prove
an earlier castle visit after he leaves.

An ending can require a credits
room or a running script together with a specific outcome. Such a win is
only detectable while the engine exposes the winning state.

Every current map has at least one intermediate milestone backed by game
state. Torin’s Passage uses puzzle flags to distinguish solved chapter exits
from the chapter picker. Leisure Suit Larry 7 records meeting the Captain
and presenting the certificate separately. Manhunter 2 uses the locations
of items that stay in the inventory after pickup. For a spent item,
check its starting location before interpreting zero. The laundry receipt
starts in room 111. Its move to zero proves both pickup and use.

Use a separate checkpoint for each outcome the game can distinguish.
Police Quest IV awards separate points for opening the trunk and taking
the evidence case. Mixed-Up Fairy Tales tracks each tale's stage in a
saved object, so switching tales preserves unfinished work. EcoQuest II
counts 81 E-corder entries individually. Entry 45 is excluded because
the tutorial can register it automatically.

Check that two state changes represent separate actions. In Sfinx the
game picks up the sand and sifts it in one interaction. Only sifting
earns credit. Borrowing the sieve is a separate step, proved by either
the carried sieve or its retirement after use.

Prefer a game's one-time award flags over the player's current inventory
or a guess based on total points. In Shivers, taking a vessel part spends
its award even if the player later swaps it. An unused slot distinguishes
the initialized table from zero-filled memory at startup and in the museum
tour. Dragon History keeps a location unlocked through each phase of its
map animation, so revealing it counts once.

For AGI games, check the edition’s initial object locations and every script
that can move an item. In Space Quest I, the keycard stays in inventory after
use. The cartridge leaves inventory when inserted into the console, so its
pickup also checks the saved read flag. In King’s Quest II, the genie’s gift
counter records all three gifts even after Graham gives up the sword.

In Mixed-Up Mother Goose, AGI flags 50 through 67 identify the individual
rhymes in any order. Deluxe keeps a separate record of requests and pickups.
It can credit finding the mouse before hearing the clock’s request.
Troll’s Tale identifies each treasure by its inventory ID. The interpreter
has no native save function, so this recovers progress within a running game.
Winnie the Pooh combines saved conversations with the number of objects
returned. Returning the last object and reaching the party are separate steps.

Mickey’s Space Adventure combines a cumulative crystal count with
independent room changes and tool uses. A trade removes the scarf but
leaves a replacement object in the room. The throw counter survives the
rock menu resetting. Returning nine crystals to Earth wins the game.
Manhunter: New York uses saved travel unlocks, so leaving a destination
keeps credit. Installing a module also proves its earlier pickup.

An engine may also overwrite a value, deduct points or reset a puzzle. A
snapshot can only establish facts still represented by the game. For example,
Zak can remove the blue and yellow crystals from the device. Their installation
credit reflects the current assembly until the completed device proves it.

## Authoring maps

See the [native state reference](native-telemetry.md) for inventory, object,
room and script fields and how to check their behavior after a restore.
An engine can supply snapshots even when a game has no milestone map.

Define `schema_version: 1`, `telemetry: snapshot`, `game`, `engine_id`, and ordered `milestones`
with stable IDs and display labels. Edition-specific maps require the native
game ID and index MD5. Name engine state in the optional maps below.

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

- Omit `scoring` for independent checklist outcomes. A verified
  `completion_milestone` reports `won: true` and 100% even if the ending
  resets state or a route bypasses optional steps. The completed list and count
  still reflect verified milestones.
- Use `scoring: highest_stage` for linear checkpoints where the furthest
  verified stage proves the earlier stages. Use a checklist for mixed routes.
- Add `implies: [earlier-id]` only when every matching route proves the
  earlier outcome. Use saved flags or counters where available.
- Put details with no lasting proof in a separate top-level `observations`
  list. Each entry has an `id`, `label`, `when` and optional `implies`.
  These rules run after intermediate milestones and before the ending.
  An ending can imply a scene. No milestone can require a scene observation
  in its predicate. Missing values used exclusively for observations leave
  the score available. Keyed flags can use a direct masked test such as
  `{ bank: hotspot_flags, key: "10040", mask: 0x80, equals: 0x80 }`.
- Prefer a different saved outcome over a temporary scene. Give the new
  outcome its own ID. If a chapter clears its flags, use a completed part
  to prove only mandatory steps. In Nippon Safes, Doug needs the crypt key
  to obtain his introduction and board the monastery lift. The finished
  part proves these steps. Optional offers stay in `observations`.
- Current rooms, SCI and AGI previous-room slots, and running scripts
  provide observations. Mark reversible flags, direct indexed bank equality
  checks or intermediate checklist entries with `temporary: true`. For example,
  Zork III can observe a carried object and score the lasting pickup flag
  even after the player drops it. A temporary branch of `any` leaves other
  branches eligible. An `all` requiring a temporary condition cannot score
  on its own. A temporary match cannot grant points through `implies`.
  A later saved outcome can still prove the earlier step.

Trace predicates to native scripts and check initial values and later writes.
Check the skip path for cutscenes too. In Full Throttle, skipping the ride
can bypass bit 143. Both paths through script 118 remove objects 523 and 119
at the ranch. Their saved owners change to zero, distinct from the initial
room owner (255) and Ben (1).

Cover distinct outcomes across each chapter. Combine equivalent outcomes
across alternate routes and use native totals when individual items are
unavailable. Keep research drafts outside the map directory. Test the matching
edition, alternate routes, restores, and the real ending before adding a win
rule. Run `node --test test/game-progress.test.mjs`. The catalog test replays
synthetic predicate combinations through fresh and reused trackers, restores
earlier states and clears temporary evidence. It checks that every milestone
can score and that omitting observation data preserves progress. It rejects
two intermediate checkpoints with identical direct saved evidence, even
when their room alternatives differ. Use `implies` for prerequisites that
can also be established independently. It removes each required
value in turn after a win to check that an incomplete snapshot clears stale
results. Verify real save serialization and later script writes separately
for the target edition.

## Browser tracker

`pnpm prepare` publishes the tracker and index. Run
`node scripts/generate-game-progress.mjs` to regenerate them separately.

1. Read `/game-progress/index.json`. Its schema v1 lists launch slugs with
   `telemetry`, `edition_specific`, and content-derived `revision`.
2. Import `/game-progress/v1.mjs?v=<revision>` from the same origin and call
   `createTracker(slug, revision)` once per session. A mismatched revision fails.
3. Call `acceptSnapshot(identity, snapshot)` with a complete sample. Story
   scoring requires no event queue or previously recorded milestone IDs.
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

All 14 bundled full games have an explicit winning milestone. Each map
reserves 100% for its winning condition. A maximum score or every earlier
checkpoint can still leave the game in progress. The tracker recomputes
`won` on restore, while Recently Played retains the highest observed
percentage for that revision.

Beneath a Steel Sky requires the credits room after infecting LINC. Flight of
the Amazon Queen requires the credits room after the final confrontation.
DreamWeb tracks saved travel destinations, encounters and returns to Eden's
apartment. Its winning subway reel requires Ryan to be alive. A destination
becoming available proves that Ryan can travel there. The alley, car park
and creek also prove the destinations they replaced.

The other 11 use the following snapshots for the bundled copies only.

| Game | Progress evidence | Winning condition |
| --- | --- | --- |
| Broken Sword 2.5 | Conversations, actions and first visits in Lua `room_flags` | Either chapter-ending `chh` outro movie is loaded. Menu credits and the death movie do not count. |
| Dragon History | Puzzle stages, searches, repairs and ingredients in `vars` | Room 38 (native index 37), gate 4. The earlier gates in that room play effects. |
| Drascula | Chapter-specific flags and required steps from previous chapters | The final animation sets flag 5 after the drink (flag 6) in chapter 6. |
| Lure of the Temptress | Saved room and item discoveries and puzzle values. The FOUND bit records discovery. Current axe ownership is a separate observation. | The script invokes endgame method 14. |
| Mystery House | Puzzle variables, item locations and movement flags that survive dropping items | The game prints victory message 164 in room 1 with the jewels held and the attacker stopped. |
| Nippon Safes, Inc. | Character-specific actions, finished parts and three independent cave placements | All three parts are complete and the shared story reaches `final`. |
| Sfinx | Sprite locations across pickups, uses and object renames | The child is delivered and the reunion sprite appears in scene 24. |
| Sołtys | Carried and retired sprites | The final script sets the congratulatory `FINIS` flag. |
| Zork I, II and III | Signed V3 scores for ranks and potential, room discoveries in I and III, and object attributes in all three games. | The story checksum, input instruction and caller return address match the victory path. Death can reach the same restart prompt. |

Some games enter a blocking animation or replay prompt before their next
normal frame. The native sampler publishes a complete snapshot at those
transitions. When updating an edition, recheck the ending against the
game scripts and compare it with a nearby non-winning state. In particular,
retrace Z-machine addresses whenever the story image changes.

The Zork maps check the story checksum before reading object attributes.
I and III use the room's discovery bit where the game leaves it set. In
II, picking up the lamp sets a bit that survives dropping it. An explosion
can clear room discoveries in II, so those visits do not count.

In Zork III, ordinary pickups set a flag that survives dropping the item.
Some gifts bypass the pickup routine. Possession alone is an observation.
Reaching the corridor behind the Dungeon Master proves all seven required
items were acquired, independently of the seven points of potential.

In Nippon Safes the completed parts persist separately from ordinary save
slots. Loading an earlier slot keeps those parts while restoring the active
character's flags. Items placed in the cave use the saved `intgrotta` flags.
Each location's numeric slot depends on visit order. Read the named
`location_flags` entries for Doug's puzzles. Either rope can make the
parachute, so taking both ropes earns one pickup. A finished part also
proves mandatory steps once the active location flags have cleared.

Use the [map directory](../data/game-internals/) for the exact edition and
rules, or `/game-progress/index.json` for available launch slugs. Fate of
Atlantis uses one map for the Team, Wits, and Fists routes. The GrimE maps
cover imported full Windows releases. Elvira I and II use edition-specific
checklists and require the complete `gameamiga` fingerprint.

[Elvira I](../data/game-internals/elvira-mistress-of-the-dark.yaml) combines
the game’s permanent pickup flags with saved puzzle variables, item states
and item locations. For example, dropping a shield preserves pickup credit.
The Quintus key can bypass the pickup script, so the tracker also checks
whether Elvira retrieved it after the cook was defeated. The chest counts
insertions even in the wrong order. Filling all six slots can still leave
a trap. Practice shots and bolt retrievals use different saved bits, so
firing a bolt gives no credit for collecting it again. Only defeating
Emelda awards 100%.

[Elvira II](../data/game-internals/elvira-ii-the-jaws-of-cerberus.yaml)
records first visits in bit 8 (mask 256) of each room’s saved item class
flags. A visit still counts after leaving. The spider maze and catacomb
tunnels each share one room across many cells, so this bit proves only
entry. The 22 side chambers have separate room IDs and first-visit
awards. Visiting one gives no credit for opening its chest.
Item class bit 0 can also record examination, so the tracker
counts discoveries without assuming the player kept an item. Objects
marked at the start of the game do not qualify.

The catacombs distinguish discovering a key, unlocking a chest, opening
it and reopening a trapped exit. Some rooms record a sprung trap in the
tens digit of their state while the units track chest position. The
two-chest room uses both digits for position and is excluded from that
rule. Turning away from the pentacle clears the candle flag. Lighting
the candles appears as an observation, so turning away costs no progress.
Only a successful ritual awards 100%.

For edition matching, use the checksum reported in `identity.index_md5`.
SCI hashes the complete `resource.map` when present. For numbered SCI32
volumes, hash the ASCII manifest of matching `resmap.000` through
`resmap.099` files in volume order. Each line is the lowercase filename,
a colon, its complete lowercase MD5, and a line feed. The original English
Windows GrimE games hash the first 5,000 bytes of `vox0001.lab` or
`artall.m4b`, respectively.
