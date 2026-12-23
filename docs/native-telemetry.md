# Native game state for milestone maps

The [snapshot query](maintaining-scummweb.md#querying-game-state) reads the
running engine. The engine restores its own data when a save loads. The next
sample reflects that state, including a return to an earlier point in the
story. Map revisions can read these fields from old saves once the game has
loaded them. ScummWEB adds no milestone IDs or progress counters to saves.

## Choosing evidence

Check the exact edition. Record a sample before an action, after it, after
leaving the room or using the item, and after loading both earlier and later
saves into a fresh session. Include a route that skips the action if possible.
Use a field for [scoring](game-progress.md#what-counts-toward-progress) only
when these checks distinguish the outcomes. For example, an object's current
parent can prove that the player holds it. After a drop, the same parent
might be indistinguishable from the initial state. A separate persistent
attribute or a later mandatory consequence can still establish the pickup.

Each sample replaces the previous one. A bank can be absent during startup,
when a table is empty, or when an edition uses a different representation.
A missing key or a null slot is unknown. Keep it distinct from a known zero.
For variable-length lists with `inventory_counts`, a zero `primary` or
`secondary` count identifies a known empty list. Indexed banks preserve
native indices unless explicitly described below.
Each bank has at most 4,096 entries. The shared sampler also limits the
combined number of named values to 4,096 per sample.

## Additional banks by engine

The table lists additions to the [existing providers](../patches/scummvm/20-extend-native-game-telemetry.patch)
in the [expansion patch](../patches/scummvm/zzzz-telemetry-expansion.patch).
Some additions are fields within an existing named bank. Availability varies
by game and scene. Inventory can mean a native item table, an ordered list of
carried items, a bit mask or a set of menu slots. Check the interpretation
before reusing a rule in another game.

| Engine | Banks | Meaning and limits |
| --- | --- | --- |
| access | `inventory` | Native item values, including used items |
| adl | `room_visited`, `item_rooms`, `item_states` | Inverse of the room's first-time flag and two tables keyed by item ID. Missing items are -1. In Mystery House room 254 means carried and state 1 records movement even after dropping the item |
| agi | `object_locations`, `items`, `used_items`, `room_pictures`, `room_menus`, `room_objects`, `inventory`, `treasures_found`, `object_rooms`, `winnie_flags`, `preagi` | AGI object locations. Mickey has item and use flags, saved picture, menu and signed object IDs by room, story and temple flags, and the saved `preagi.rocks_thrown` count. Troll exposes both ordered inventory and 16 membership flags indexed by treasure ID minus one. Winnie exposes object rooms, a held object and the saved fGame bytes at their original indices |
| agos | `item_parents`, `item_states`, `item_classes`, `flag_words`, `flag_words_secondary`, `flag_words_tertiary`, `item_locations` | Object parents, state and packed flags where present. The mapped Amiga edition of Elvira II also exposes saved item class flags. Personal Nightmare uses its own location table |
| ags | `inventory`, `room_visited` | Current player quantities and room history. Unallocated rooms count as unvisited |
| bbvs | `inventory`, `loogie` | Adventure item status, or minigame state, level, hits and score in Loogie |
| cge | `sprite_kept` | Pocket flag keyed by tracked sprite reference |
| cge2 | `sprite_kept` | Pocket flag keyed like sprite scenes, including replacement references |
| cine | `object_costumes` | Costume or state by object |
| composer | `libraries` | Active library IDs in list order |
| cruise | `object_states`, `scene` | Loaded overlay and object variable index, state table cursor and dialogue object |
| draci | `item_status` | Item status by native index |
| drascula | `inventory` | Inventory slots including the final chapter sample |
| dreamweb | `object_locations`, `object_types`, `object_on` | Dynamic object location, first map byte and switch state |
| freescape | `game_bits` | Packed state word |
| glk | `zcode_globals`, `zcode_parents`, `zcode_attributes` | Zork I to III. Signed globals start at variable 16 in slot zero. Object zero is reserved. Attributes 0 to 15 are stored most significant bit first |
| gnap | `inventory_bits` | Carried item mask |
| gob | `item_objects`, `script` | Goblin item mapping where available and current script environment |
| got | `player` | Inventory mask and score |
| grim | `cutscenes_enabled`, `scene_state`, `story_state` | Grim Fandango cutscene unlocks and Escape from Monkey Island numeric story flags from `glob`, including each Scumm Bar dart target and the vault, marsh and Lua Bar puzzles. Story credits require an end-game argument. Both games expose engine mode |
| groovie | `bit_flags`, `script` | Packed flags and current instruction |
| hopkins | `inventory` | Saved inventory slots |
| hugo | `inventory`, `object_rooms`, `object_states`, `player` | Carried flags, room, state and player score |
| kyra | `inventory`, `location` | Character or party inventory. Eye of the Beholder exposes six consecutive party records of 27 slots each, dungeon level and direction |
| lab | `room_words` | Packed discovered rooms |
| lure | `hotspot_flags`, `hotspot_rooms` | Flags and room or owner by hotspot ID |
| made | `object_flags`, `script` | One-based database object flags and active script object |
| mads | `inventory_counts`, `inventory` | Active inventory entries |
| mohawk | `location`, `page` | Myst and Riven stack IDs disambiguate cards. Living Books exposes subpage and mode |
| mortevielle | `inventory` | Inventory slots |
| neverhood | `location` | Scene entrance |
| ngi | `inventory` | Quantities by item ID |
| parallaction | `inventory_counts`, `inventory`, `location_flag_words`, `global_flag_word`, `location_flags`, `intgrotta_flags`, `story` | Inventory indices can include verbs. Nippon Safes exposes character, completed parts and credits. The cave and six named puzzle locations resolve by saved name regardless of visit order. Unvisited locations read zero |
| pegasus | `inventory_counts`, `inventory` | Carried item IDs |
| plumbers | `game_vars` | Endgame and decision state |
| queen | `item_names`, `item_states`, `object_names`, `object_states` | One-based numeric name IDs and state words. Negative object names mean hidden, zero means deleted |
| saga | `inventory_counts`, `inventory` | Inventory item IDs |
| sci | `script_locals`, `object_properties`, `puzzle_flags`, `inventory_values`, `iceman`, `goal_seen`, `goal_told` | Numeric script slots, SCI32 puzzle words, Iceman inventory and dive state, and Mother Goose Deluxe goals |
| scumm | `object_owners`, `object_rooms`, `object_classes`, `inventory` | Object ID indexes ownership, room when available, and unsigned class bits. Inventory slots contain object IDs |
| sherlock | `inventory_flags`, `player` | Inventory requirements and visible holdings count |
| sky | `compact_status`, `compact_screens` | Status words and screen IDs keyed by saved compact ID, restricted to typed object records |
| sword1 | `inventory` | Script pocket slots starting at POCKET_1 |
| sword2 | `inventory_counts`, `inventory` | Icon resource IDs in the current master menu |
| sword25 | `room_first_enter`, `room_flags` | FirstEnter values by room and 51 selected Lua booleans by `Room.Field`. A first visit clears `FirstEnter`. Missing or nonboolean fields are omitted. |
| teenagent | `inventory` | Inventory section of the saved game data |
| tinsel | `inventory_counts`, `inventory`, `inventory_secondary` | Occupied slots in each of the two inventories |
| titanic | `story` | Passenger class, season and PET activation |
| toltecs | `script_resources` | Loaded resource IDs by script slot |
| tony | `inventory_counts`, `inventory` | Active inventory item codes |
| toon | `inventory` | Inventory slots |
| touche | `inventory` | Item information table |
| tsage | `object_rooms` | Scene numbers in the engine's inventory list order |
| tucker | `inventory` | Item state table |
| voyeur | `phone_calls`, `room_hotspots` | Received calls and enabled hotspots |
| wintermute | `inventory` | Per-item membership flags |
| zvision | `inventory` | All 49 inventory slots |

## SCI keys

Code-Name: Iceman exposes 18 `inventory_values` slots from the inventory
list at global 9. An item starts with its point value. The first acquisition
clears that value to zero, which survives giving the item away. Absent slots
are -1. Only the first three slots keep their meanings throughout the game.
Check global 101 before interpreting a later slot. For example, slot 8 is
the electronic device aboard the submarine and the tranquilizer gun in
Tunisia. A new stage discards the previous inventory.

In the Amiga edition, script 314 stores the scuba gear destination in
`iceman.suit_room` (38 for the escape hatch, -1 if unavailable).
`iceman.dive_started` checks the numeric air supply in global 102.
The intro uses that slot for a sound object. Script 50 initializes
the air supply, which remains positive through a successful dive.

Mixed-Up Mother Goose Deluxe uses the saved script 600 list in global 249.
`goal_told` contains 19 request flags and `goal_seen` contains 18 pickup
flags in list order. A partial list yields neither bank. The map uses only
indices 0 through 17 because the new-game cleanup skips the extra Peter
conversation. Swapping an item clears possession but preserves its pickup
flag. Use the rhyme total for completed returns because replay can change
an individual return flag.

The SCI32 sampler reads saved puzzle outcomes into `puzzle_flags` as
unsigned 16-bit words. Torin’s Passage (15 words) and Leisure Suit Larry 7
(20 words) use an object in script 64017. Leisure Suit Larry 6 high resolution
(19 words) creates its flag object at startup. The sampler follows global 137
on each read so it also finds the restored object after loading a save.
Police Quest IV uses global 115 for its eight words of point awards. The
ordinary game flags in global 114 are a separate array with overlapping
flag numbers. The demo does not use this mapping.

Flag N uses index `floor(N / 16)` and mask `0x8000 >> (N % 16)`. For example,
Larry 6 awards flag 239 when Larry picks the flowers. Word 14 retains bit
`0x0001` after he leaves his hotel room. The sampler follows the game's two-slot
stride. An absent or invalid array leaves the bank unavailable.

Games that pack their own flags into `globals` choose their own word
offset and bit order. For example, Pepper's Adventures in Time uses
global `134 + floor(N / 16)` and mask `1 << (N % 16)`. Check the edition's
flag writer before mapping a point award. In Shivers, a spent award is
zero. Require global 478 to hold its initialized value of 350 before
interpreting zeros in the award table.

Use decimal `script:slot` keys for locals and `script:objectOffset:slot` keys
for object properties. The offset belongs to the script resource. Heap
segment numbers can change across loads. Script zero's locals already appear
in `globals`. The sampler skips deleted scripts, freed objects and nonnumeric
registers. It visits scripts in ascending resource order and objects in
ascending offset order. An unloaded script or a value beyond the sample
limit can disappear from the snapshot. Test the exact edition and a later
room before relying on a property. The sampler never loads a script to answer
a query.
