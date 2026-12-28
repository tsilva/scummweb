# Evidence from the milestone expansion

Use these cases to decide which native state to investigate. The [maps](../../../../data/game-internals/)
and [regression cases](../../../../test/game-progress.test.mjs) identify the exact
editions. Recheck other editions against their own writers and save layouts.

## Distinct actions and automatic credit

Torin’s Passage uses puzzle flags to distinguish solved chapter exits from
the chapter picker. Leisure Suit Larry 7 records meeting the Captain and
presenting the certificate separately. Police Quest IV awards separate points
for opening the trunk and taking the evidence case. Mixed-Up Fairy Tales
tracks each tale's stage in a saved object, so switching tales preserves
unfinished work. EcoQuest II counts 81 E-corder entries individually. Entry 45
is excluded because the tutorial can register it automatically. Its village,
bat and global award routines use different flag tables. Trace the actual
writer before interpreting a point number.

In Sfinx the game picks up the sand and sifts it in one interaction. Only
sifting earns credit. Borrowing the sieve is a separate step, proved by either
the carried sieve or its retirement after use. Dragon History keeps a location
unlocked through each phase of its map animation, so revealing it counts once.

## Awards, item lifetimes and initial state

In Shivers, taking a vessel part spends its award even if the player later
swaps it. An unused slot distinguishes the initialized table from zero-filled
memory at startup and in the museum tour. See [SCI keys](../../../../docs/native-telemetry.md#sci-keys)
for table layouts, chapter-specific inventory slots and opposite bit orders.

Manhunter 2 uses the locations of items that stay in the inventory after
pickup. The laundry receipt starts in room 111. Its move to zero proves
both pickup and use. Mystery House can put a dropped note back in its
starting room. The saved movement flag distinguishes those two states.
A hidden item alone can also be an untouched item.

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

## Routes, reused fields and transient evidence

An airport visit in The Last Crusade is observable only while Indy is there.
A rescue can prove an earlier castle visit after he leaves. Fate of Atlantis
uses one map for Team, Wits and Fists. An optional submarine visit cannot be
inferred from a shared later chapter. Quest for Glory class awards remain
individual goals even when one character cannot earn them all.

In Full Throttle, skipping the ride can bypass bit 143. Both paths through
script 118 remove objects 523 and 119 at the ranch. Their saved owners change
to zero, distinct from the initial room owner (255) and Ben (1). In Zak,
the player can remove the blue and yellow crystals from the device. Their
installation credit reflects the current assembly until the completed device
proves it. In King’s Quest III, flag 197 is shared by the treehouse and the
mice. It proves neither alone.

In the mapped Space Quest I edition, room 12 is a failed escape and room 30
is the crash site. In Space Quest II, the cockpit is accessible before launch.
The Curse of Monkey Island title cards need a later puzzle outcome to establish
progress through their part. Check for selectable chapters and resettable
minigames before relying on an apparent sequence.

The GrimE maps cover imported full Windows releases. Distinguish saved story
variables and the end-game argument from movies available through menus.
For chapter or character changes, identify which variables survive and which
take on a new meaning. Recheck the item table after restoring a later save.

## Bundled editions and their winning conditions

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

For Nippon Safes, finishing Dino’s part proves the approved sumo contract.
Finishing Doug’s proves obtaining the crypt key, exchanging it for the warrant
and earning the meditation ability. Optional offers stay unscored. Restore
saves with different visit orders to catch dependencies on numeric slots.

## Elvira investigations

[Elvira I](../../../../data/game-internals/elvira-mistress-of-the-dark.yaml) combines
permanent pickup flags with saved puzzle variables, item states and locations.
Skipping the title can briefly set variable 105 without the knife. Check for
the knife entering play. Compare playing and skipping the rescue. A shield
dropped back in its original room still has the pickup bit set.
The Quintus key can bypass the pickup script, so the tracker also checks
whether Elvira retrieved it after the cook was defeated. The chest counts
insertions even in the wrong order. Filling all six slots can still leave
a trap. Practice shots and bolt retrievals use different saved bits, so
firing a bolt gives no credit for collecting it again. Only defeating
Emelda awards 100%.

[Elvira II](../../../../data/game-internals/elvira-ii-the-jaws-of-cerberus.yaml)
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

In Elvira II, approaching the notice board gives no credit, examining one
cutting gives one and checking another gives no additional credit. Verify
that a pre-change save restores the same discoveries with a fresh tracker.
