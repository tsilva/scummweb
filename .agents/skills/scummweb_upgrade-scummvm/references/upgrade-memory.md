# Upgrade memory

This file holds reusable upgrade knowledge. The machine-checked
[patch ledger](patches.json) owns individual adaptations. Read current source and
tests when porting; do not treat an old implementation shape as the requirement.

## Source and build boundaries

- `scripts/scummvm-version.sh` pins the release tag, peeled upstream commit and
  numeric Emscripten SDK. A tag or SDK alias alone is not a reproducible pin.
- `scripts/build_scummvm_web.sh` owns checkout verification, the ordered native
  patch series, dynamic engine/subengine configuration and codec/toolchain setup.
  Its engine arrays and subengine checks are the current support inventory;
  do not replace them with upstream defaults or duplicate their list here.
  Apply dependent patches one at a time in both checkout preparation and the
  verifier's temporary index. Filenames sort lexicographically; follow-up patches
  must sort after any headers or changes they extend. Validate the full series
  against the pin before compiling.
- Preserve Ogg/Vorbis, FLAC, MAD/MP3, PNG, JPEG, zlib and Theora configuration and
  the intentional disabled external MIDI/synth paths. Rebuild codec libraries
  when SDK/ABI compatibility requires it. Keep upstream license notices.
- Full builds publish the source inputs alongside the browser binaries. Keep
  the pinned upstream archive, ScummWEB patch and build-source ZIP, library
  source inputs and checksums in sync. Update the source packager when linked
  libraries change. A project commit from a local worktree can be absent from
  the public remote and cannot stand in for the build-source ZIP.
- `SCUMMVM_REUSE_CATALOG=1` preserves tracked game configuration/catalog and the
  launcher assets while rebuilding code. Do not redetect every game, download
  replacement packages, or migrate artwork as a side effect of an engine upgrade.
- Edit templates in `web-shell/`, source patches in `patches/scummvm/`, and the
  generated-audio adapter in `scripts/patch_scummvm_audio.py`. The build stages
  `dist/` and syncs `scummvm-shell/`; app preparation stages the latter to `public/`.
  Do not hand-edit generated JS/Wasm or substitute upstream shell templates.
- The audio adapter deliberately matches exact generated SDL3 patterns and fails
  when they change. Port it semantically after an SDK/SDL upgrade rather than
  weakening its match or bypassing it. Test silence, finite/clamped samples,
  suspended audio and the gesture that starts audio without skipping a cutscene.
- The SDL3 stream asks for the remaining deficit after resampling. Treating
  that deficit as the next mixer block size leads to short reads. Refill SDL's
  FIFO by one full opened device period at a time, keeping decoding on the
  engine timer and allowing SDL to retain surplus samples. Use the actual Web
  Audio rate and frame count, which can differ from the unopened SDL device.
- A full SDL stream can still jitter when Chromium misses ScriptProcessor
  deadlines during main-thread stalls. Give the audio renderer several
  complete periods on its own clock via scheduled AudioBufferSource nodes.
  Supply a period only when SDL can fill it, apply mute to already queued
  audio through the downstream gain, and keep SDL's gesture fallback. Measure
  audio after rendering during the Hand of Fate intro under repeatable load.
- Streaming FLAC can leave the STREAMINFO sample count at zero. Queen's shipped
  lossless clips use that form. Preserve decoding through EOF when the count is
  unknown. Compare browser speech with music and effects muted, since a game
  reaching its opening and an external decoder matching PCM miss truncation
  inside the runtime. Queen's voiced subtitles follow the speech handle.

## Browser/runtime compatibility

- Hosted rotating autosaves capture complete native slot files and companions
  through the existing diagnostic MEMFS save path. Keep these captures out of
  normal save listings and publish one checksummed record per rotation entry.
  Startup uses the isolated native checkpoint read path. Verify that a failed
  capture leaves old checkpoints and manual files intact and that a malformed
  checkpoint cannot prevent selecting an older one.
  Check the native save guard before opening temporary storage. A blocked
  checkpoint stays due, and a completed capture starts the next interval.
  The shared backend dispatches queued Continue before checking the timer.
  Keep SCUMM's overlay alive through its native read and suppress the native
  automatic save only where the hosted scheduler owns the supported slot.
  Drascula presents frames during chapter setup and reads the startup slot
  again for the saved chapter. Lure presents a blank frame before its startup
  read. Keep both checkpoints available until the native gameplay signal, even
  on imported launches without a host gameplay listener. Verify Continue with
  an older manual file in the same slot and an exit autosave at a different
  position, then confirm the in-game load list still shows the manual file.
  Lands of Lore also presents a frame between checking the startup save header
  and reading the saved state. Keep its checkpoint mounted until the native
  load succeeds. Older web builds could then capture an uninitialized level
  zero with a valid header and checksum. Reject it before modifying engine
  state, preserve the saved files, and try the next most recent eligible save.
  Hand of Fate presents its CD-loading screen before reopening the startup
  slot. Keep its temporary checkpoint mounted until the engine finishes
  startup and enters the game loop, including when no manual slot exists.

- Host cloud transfers run in a dedicated MEMFS service before plugin or GUI
  initialization. Keep native provider implementations enabled with `--enable-cloud`.
  Dropbox PKCE tokens belong to the site's app, so renew directly with its public
  client ID rather than ScummVM's broker. Never log authorization headers, form
  values or OAuth JSON. Immutable, checksum-named archives keep timestamp-based
  overwrite policy away from browser saves; the host resolves concurrent changes and retains recovery copies.
  `/saves/` is the only cloud folder and accepts checksum-named archives only;
  desktop ScummVM files use host import/export. Never broaden native paths to
  accept arbitrary filenames. Content hashes, rather than size/mtime, identify bytes.
  A headless service must upload from an explicit filesystem stream: the generic
  path overload searches engine archives. Native downloads must close atomic
  output before callbacks and reject transport errors even with HTTP 200.

- Imported archives can contain installers beside nested game data. Web auto-detection
  must prefer the root, then recurse and pass the selected detection path into launch
  settings. Upstream rejects recursive auto-detect; enabling recursion alone still
  launches from the wrong directory. Keep detection failures terminal only after the
  complete search and preserve archive fingerprints and version save namespaces.

- GrimE dialogue confirmation uses Enter in both Grim Fandango and Escape from
  Monkey Island; EMI's exploration Use key is U and does not choose a line.
  Patch 98 publishes choice availability from the live raw Lua
  `system.buttonHandler` after Lua updates. Match `Dialog.buttonHandler` or a
  dialogue object inheriting from `Dialog` through its raw `parent` chain,
  following `LuaBase::callback`'s function/object dispatch. Keep
  this independent of evaluation telemetry and preserve Lua stack blocks.
  Conversation-running flags and visible subtitles also cover spoken responses,
  so they cannot identify when the player can select a dialogue choice.

- Shell mounts must remain visible to the POSIX backend. Preserve BrowserFS
  operation receiver binding and WASI errno translation for Emscripten 4, default
  config initialization, per-version save directories, and current save-access
  coordination. Existing browser saves are user data, not disposable fixtures.
- Keep local game handoff origin/source validation and support either archive or
  runtime becoming ready first. Archive completion must not overwrite the active
  inline-fallback URL: that causes valid first-frame messages to be rejected.
- OpenGL draws alone are not proof of a game frame: ScummVM draws its splash and
  GUI through the same renderer. Patch 12 signals after actual refresh with an
  engine, no visible overlay, and a completed splash or prior GUI launch. Its
  `splash`, `_launched`, `_overlayVisible` and refresh lifecycle references are
  explicit porting points. Patch 23 skips the native splash for browser games
  and still marks it complete. Preserve game-owned intros. Dark game
  frames are valid; brightness polling alone can miss them or cleared WebGL
  backbuffers. Keep the shell/native callback contract and software fallbacks.
- Defer only nonfatal compatibility prompts when the player iframe opts in.
  Keep the translated native text and show every distinct warning for that
  launch. Fatal startup errors and dialogs requiring a game or file choice
  must retain their native behavior.
  Engine-specific notices can bypass the shared unsupported-game helpers:
  SCI calls `showScummVMDialog` for King's Quest VII subtitles and MIDI. Patch
  99zz routes these and optional font, audio, instrument and codec notices through
  the same host bridge. Return to Zork uses the shared
  `Engine::warnMissingExtractedCDAudio` path. Defer the notice there while
  preserving each engine's track detection. Audit each call site and keep
  fatal errors and original game choices modal.
- Return to Zork's first two PMVs, scripted credits and first wizard movie
  share one Skip intro action. Closing it after each PMV drops clicks between
  scenes. Keep the action available through those handoffs and clear it when
  the request is accepted or the first wizard movie ends. Preserve original
  click and Escape handling and keep Continue free of the action.
- A hosted game can request Return to Launcher without terminating the runtime.
  Patch 14 guards native launcher construction and explicitly signals successful
  main teardown. Emscripten's keepalive runtime can bypass both `Module.quit` and
  `Module.onExit`; input/Escape heuristics cannot establish a real exit. Preserve
  the native host callback, synchronous canvas hiding, and idempotent navigation.
- Cached archives use validated atomic manifest/payload records and Blob slices.
  Do not reintroduce ZIP extraction/checksumming on every launch, all-file MEMFS
  copies, or unbounded preloading. Preserve 8 MiB local cache eviction, optional
  small-file prewarm/fallback, byte-exact range/BOM/EOF behavior, and current
  archive/path/size validation. Runtime/theme/translation hints must fail safely.
- Preserve content-addressed JS/Wasm/engine URLs and exact-version immutable
  caching. HTML revalidates; incorrect versions cannot receive immutable caching.
  Regenerate both runtime manifests and the per-file data index after rebuilding.
- `test/scummvm-shell-output.test.mjs`, `test/runtime-bootstrap.test.mjs`,
  `test/scummvm-filesystem.test.mjs`, `test/first-frame.test.mjs`,
  `test/game-route-frame.test.mjs`, `test/audio-start-control.test.mjs` and save
  tests provide local regression coverage. Node tests do not replace gameplay,
  audible output, real save/resume or launch-time measurements in Brave.

- The web save bridge (patch 13) must retain actual detected identities and per-version save paths. Capability flags alone are insufficient: PreAGI and non-Myst/Riven Mohawk titles are excluded. Keep nonexistent autosave placeholders, bundled intro bytes, Kyrandia restart saves and Groovie reserved slot zero out of Continue. Native filename getters may need fixed engine prefixes for engines whose saves ignore target names. Query mode uses a temporary configuration; it must not rewrite user targets. Route query iframes to the actual shell, initialize the backend and graphics overlay, resolve the configured metadata plugin and return through normal backend cleanup. AGS save metadata can decode thumbnails and use the overlay pixel format. Run the query after standard graphics setup, before the engine launch loop. Do not run game detection in a save query: the archive is intentionally absent, and AGS requires game files to detect even a known target. The native CLI listing branch runs too early for this dynamic WebAssembly backend; do not substitute it for the web query path. Save timestamps and index validation remain in the shell/library contract.

- Save completion (patch 15) belongs at the shared save-manager output lifetime,
  not Engine::saveGameState or finalize alone: original dialogs can bypass the
  former and Lure deletes its stream without the latter. BrowserFS LocalStorage
  persists buffered bytes at descriptor close. Finalize compression and destroy
  the wrapped stream before native listing; do not reenter native listing from
  FS.close. Preserve the shell's close-error observer, pending filenames written
  before truncation, retryable metadata persistence and exclusive save-session
  lock. Metadata does not make multi-key filesystem writes crash-atomic.

- Intro skip is edition-specific. Patch 24 uses the engine's normal first-scene transition or native intro abort and keeps original input and menu choices. Patch 97 deliberately bypasses the bundled Castle Master DOS demo's character prompt and selects the prince on both ordinary and skipped intros; keep that choice before native game-state initialization and outside save restoration. Exercise both paths and keep the original Play path for fresh launches.
- Patch 41 separates intro completion from first-frame readiness. Report at the native transition to player input or a preserved selection screen. Recheck the exact first playable states when a bundled edition changes. A rendered frame, cursor alone, or elapsed time cannot establish that the intro ended.
- A demo can report control during a publisher logo or reuse a room for both
  a scripted opening and its menu. Match the detected edition and the active
  native script or cutscene. Compare launches with and without input, and
  verify the original choice remains accessible. In Tinsel, resolve scene
  IDs using the edition's resource-index shift and distinguish title idle
  credits from the story that follows the original start choice.
- In SCI, check both the native event handler and timed waits when an intro
  hands off to an original choice in the same room. A timed wait can reopen
  the browser affordance after the event handler has retired it. Confirm
  the native meaning of Escape for the detected edition and script phase.
- A compilation can accept input at its chooser before the selected game’s
  opening. Defer completion at that verified boundary, and retire an earlier
  publisher Skip request when the original chooser or help is active.
- Imported intro requests belong to the native opening sequence that owns the transition. Keep an ordinary abort path shared when it preserves the expected state. Kyrandia I's keyboard abort can restore slot zero, so its browser request uses a separate opening flag and leaves fresh launches independent of existing saves.
- Source coverage must follow each subengine and the opening after required choices. A first menu or instructions frame does not verify later intro support. Big Red Adventure has separate GUI code from Nippon Safes; Chivalry runs its title initializer after the instructions dialog. Its browser skip wakes only the verified intro script's timed waits, preserving script setup and the normal scene transition. Keep ordinary Wintermute waits and restored games outside this scope.

## Optional browser speech

- Web Speech synthesis is absent in some browsers and embedded views. Native
  manager initialization must leave an empty voice map instead of aborting game
  startup. Guard unsupported cleanup, pause/resume and status paths too. Preserve
  supported voice discovery, voice-change notifications, queues and genuine API
  failures; do not install a fake browser speech service or disable game audio.

## Native unload lifetime

- Emscripten publishes `_raise` before native constructors initialize its signal
  table. Unloading in this interval can trap with a function-signature mismatch;
  unloading earlier finds no export at all. Gate unload SIGINT on
  `runtimeInitialized`, a non-aborted runtime and the callable export. Preserve
  normal initialized signaling and real native failures. Keep the strict generated
  lifecycle adapter, actual-runtime browser reproducer and matching source offer
  when updating the SDK or upstream shell.

## Keyboard callback lifetime

- SDL 3.2.4's Emscripten unregister path dereferences the numeric window target
  sentinel as a string and skips keyboard cleanup. ScummVM display recreation
  accumulates listeners: Mystery House received six native callbacks for one
  trusted, non-repeating browser keydown. The generated keyboard adapter replaces
  only the same callback/target/type/capture registration, retaining the newest
  window userData. Do not debounce characters or suppress held-key repeat to hide
  this lifecycle bug. Apply on shell-only and full builds; test after display
  initialization and preserve independent callbacks and ordinary DOM listeners.

## Intro checkpoints

- Nippon Safes' manual codes are implemented in ScummVM's character-selection
  state, so replacing the game archive with the official freeware data does
  not remove the screen. Patch 95 turns the original test-result background,
  portraits and name frames into an interactive web selector. Load disk1 before
  its artwork, including after completed parts; keep original test-scene reveals
  and story transitions. Portrait order is Donna, Dough, Dino; name-frame order
  is Dough, Donna, Dino. Preserve pointer/touch and keyboard choices after normal
  and skipped intros. Outside clicks, Escape and quitting must not start a story.
  Release menu graphics before gameplay and close intro availability at this
  interactive boundary. Desktop character selection remains unchanged.

- Some engines save normally but do not honor startup `save_slot`. Patch 17
  uses Nippon Safes boot parameter 1 to retain language/character selection
  without the story intro, and routes Sword25 through its queued Lua persistence API after resource and
  interface initialization. Do not call Sword25's native unpersist routine from
  inside a coroutine or before its services exist. Keep the startup-script marker
  strict and retain the original behavior when no slot is requested.
- Patch 45 lets startup reads use an in-memory checkpoint without adding a
  file to the save directory or native cache. Keep save scans on ordinary
  files and end the override at gameplay. Sword25 needs the checkpoint header
  for its queued load but must restore the real slot metadata afterward.
  Delete old persisted checkpoints only on an exact byte match.

## Keeping this memory useful

When a patch is introduced or changed, update its ledger purpose, invariants,
regression verification, retirement condition and SHA-256 in the same change.
Keep generated-runtime patch adapters named `scripts/patch_scummvm_*`; the checker
covers Python, JavaScript and shell adapters. Extend coverage for new adapter kinds.
Retired entries retain the lesson and identify the upstream fix; they must not
leave an active file behind. Update this file for cross-cutting SDK, build or
browser-integration lessons. Store verified conclusions, not guesses or raw QA.

## Mortevielle and Z-Vision

- Keep Mortevielle's `mort.dat` and Z-Vision's font data in the browser filesystem index. Z-Vision requires the Emscripten FreeType port. Its DVD movie option requires MPEG-2 and A52 together, so the browser build uses the standard video tracks.
- Keep both engines in the browser's Continue capability list. The pinned native engines support save listing and loading during startup.

## Evaluator-only telemetry

- DreamWeb saves changes by real location, object type and index. Travel can
  alias the same location and replacements reuse a record. Rebuild removal
  bits from the bounded table on every sample. Recheck the sentinel, room
  stride and placement polarity against both old and newly written saves.
  A path or free object with the same index must never mark a set object.

Recheck script 600 when updating Mother Goose Deluxe. Only the complete goal list has a stable index order. Read egoSeen and egoTold again after restore. Possession changes on swaps and replay can reset egoReturned. For variable-length inventory, project occupied IDs into a fixed membership bank before matching independent pickups.

- When checking inventory telemetry, follow the restored list and distinguish
  an absent slot from an earned zero. Iceman reuses indices after chapter
  changes. Check each phase with the corresponding inventory script.
- SCI32 oFlags owns an IntArray through an object reference. The numeric
  property sampler skips that reference. Verify the array layout against
  each edition, including the reversed data and type order in Larry 7.
  Read every other word as Flags.test does. Avoid accessors that resize
  SCI3 arrays. Larry 6 hires clones its flag object at startup. Follow
  global 137 again after each restore, checking the rounded size of 304
  bits. Verify 19 words there, 15 in Torin and 20 in Larry 7 in the
  compiled plugin after a port. Police Quest IV uses global 115 for the
  128 point flags. Global 114 holds general flags with different semantics.
  Check the full SCI32 game separately from the SCI16 demo.

- Emscripten 4.0.10's dynamic loader binds consecutive `EM_ASM` arguments
  from `$0` through `$15`. Extra arguments can compile and then fail only
  when a side module runs. Keep SCUMM's table descriptor local to the
  synchronous call and run the compiled sampler test after every port.
- Check the [native state reference](../../../../docs/native-telemetry.md)
  against the built plugins and each interpreter path. A shared engine ID
  can hide separate loops, for example Eye of the Beholder and pre-AGI.
  Compare live samples before and after an inventory change and a restore.
  Treat a missing bank as unknown. Empty inventories and unloaded scripts
  can remove keys from the next complete snapshot.
- Prefer the engine's existing typed records. AGS room lookup can allocate
  unvisited rooms. SCI segment IDs can change on load, so use script number,
  resource offset and slot for numeric properties. Keep truncation independent
  of hash order and never export VM references. Leave event baselines alone.

- Trace the last observable frame. A blocking animation, quit or restart
  prompt can bypass the next poll. Force a complete sample at the transition
  and verify the previous save clears the live win. Follow CGE2 SETREF
  changes when looking up required sprite keys.
- Compare victory and death in shared Z-machine restart routines. Check the
  story checksum, input PC and caller PC against the bundled image and
  recheck the call frame layout when upgrading the interpreter.

- Use the interpreter's status format for scores. V3 Z-code can use the same
  globals for a clock. Verify signed points, time mode and restored scores.
- For Zork I, II and III, validate V3 object table bounds and keep the null slot so
  indices match the story. Recheck the high attribute word and the direct
  parent after taking and dropping an item. A touch flag can outlive ownership.
- Resolve Nippon Safes local flags by saved location name and account for
  the reserved visited bit. Test different visit orders. DreamWeb can
  replace travel destinations and Lure can display rooms remotely, so
  distinguish availability, visits and inventory transfers.
- Check that snapshot lookups have no gameplay side effects. CGE2's engine
  lookup changes the selected object, so read its sprite queues directly.
  Read Sword25 scalar fields with raw Lua lookups and balance the stack.
  Match each room field to its OnInit value and check every later assignment.
  FirstEnter clears on entry, while most puzzle awards start false and latch true.
- Trace reused flag banks to their owning chapter or character. Nippon Safes
  also saves completed parts outside normal slots. Test a missing parts file,
  a character change and an earlier save after completing a part.

- Patch 16 reports Queen room variables after display update only when an external evaluator opts in. Keep pending transitions and cutaways distinct from a ready room. Preserve the bounded transition queue and explicit overflow failure so a polling consumer cannot silently miss an endpoint. This telemetry is evaluator data, not player observations.
- Keep indexed game variables in a separate queue so existing room consumers remain compatible. Take a baseline at first presentation, queue changed writes at the setter to catch values that revert between polls, and replace the baseline on restore because Queen's deserializer writes the array directly. Verify both queues after rebuilding the native plugin.
- Include Emscripten headers before ScummVM headers that define forbidden C-library symbols. Parenthesize JavaScript object literals containing commas inside `EM_ASM`, since the C preprocessor does not group macro arguments by JavaScript braces.
- Keep opt-in engine and game identity available for every engine. SCUMM banks
  are sampled at engine ticks because the VM can write directly to its arrays.
  Publish a fresh baseline after native restore or restart. Use the physical
  room resource and detected index MD5 for edition-specific progress rules.

- Patch 19 adds opt-in, read-only snapshots for engines with known room and variable storage. Keep native bank indices, omit unavailable room IDs, and publish a whole sample at once. These samples are independent of the Queen and SCUMM evaluation queues.
- The AGOS adapter records both Elvira finales at script dispatch. Elvira I checks the successful dagger branch; its replay prompt also appears after losses. Elvira II has losing and winning branches that share a late ritual variable and replay prompt. Gate the branch IDs and saved Elvira II flag and item banks on the full Amiga database fingerprints. Preserve Elvira II’s outcome through its scripted ending load. A successful user restore or a new attempt clears the result.

- Patch 20 samples engine-owned room and game state in the remaining shipped plugins. Keep the browser query flag separate from evaluator queues. Preserve sparse keys, treat native room names and IDs as engine-specific, and keep ordinary browser launches off by default.
- AGI uses the edition fingerprint already used by its save compatibility check. SCI fingerprints the complete resource map when present. GLK's common event state is shared across interpreters, while each story's room and variables belong to its own VM.

## Agent game controls

- The shared browser fallback counts presented frames. Preserve dedicated
  engine update boundaries where they exist. Saving and loading are separate
  capabilities and the engine's current-scene checks still apply. Verify
  deferred restores after the next presented frame.
- Some save APIs use fixed filenames even when the launch target has another
  name. Keep the engine filename check alongside the native save list, and
  verify the save exists before acknowledging success. Composer must close its
  output stream so BrowserFS can publish the completed file.
- AGOS quick saves use the idle input path and the original redraw scripts.
  Plumbers checkpoints use the decision scene, its prior scene and the score.
  Keep either adapter away from unfinished transitions and cinematic frames.
- The interactive Simon II CD demo and full Elvira games consume a transient
  save slot at the first playable AGOS input boundary and use the native
  quick-restore redraw. Preserve the Simon II intro skip and fixed `simon2`
  filenames. Keep Simon I on its separate queued restore path and rescan older
  indexes for newly supported games. Background Elvira II queries need the
  detected platform or the DOS filename prefix from an isolated legacy save.
  Use the detected platform in the first native save scan for unconfigured
  imports, when the engine instance and its filename getter are unavailable.
  AGOS can render Elvira’s title before reading the slot. Keep the rotating
  checkpoint available until the native quick restore returns, including when
  the browser has already marked the first frame ready. In full Elvira II,
  preset the native opening skip only when a transient startup slot is selected.
  The fingerprinted English Amiga startup scripts pair Elvira I publisher
  picture 2702 with syncs 1 and 2, and Elvira II pictures 9500 and 9501 with
  syncs 5 and 6. Bypass each picture and its matching waits on Continue.
  Elvira I still needs sprite 2710 and sync 3 to enable the mouse. In Elvira
  II, sprite 111 in zone 1 uses variable 6 to schedule two title holds. Keep
  its sync on the next timer tick and preserve the original variable writes.
  Run initialization off-screen until the native restore attempt returns.
  Verify the original fresh opening and the first visible frame of Continue
  from an existing save in each game.
- Living Books demo saves record the page, subpage, mode and language. A book
  can number several visible pages as subpages of one logical page. Reopen
  through the original page loader once the book and resources are initialized.
  A missing destination must leave the current page available. Keep Myst and
  Riven on their own formats.
- Demo Continue can wait until the engine accepts its ordinary runtime load.
  Queue the selected slot once, let the native bridge confirm the loaded
  frame, and use diagnostic isolation for an autosave’s companion files.
  Keep the original startup path for engines with a working slot loader.

- Exact ticks belong to a supported engine update boundary. The Sky hook
  acknowledges pause only after the completed tick renders, yields while held,
  and lets queued browser input reach the first resumed update. Keep native
  save/load on that same boundary and honor engine availability checks.
- The shell scopes both native save paths and save indexes by the AgentSCUMM
  run. Scoped listings do not update the ordinary browser library. Preserve
  startup checkpoint handling and the normal save stream completion callbacks.
- Queen renders frames from nested walk, dialogue, and cutaway loops. Count
  these updates as well as updates from the main loop. Keep save and load
  between commands. Queen restores a room through its normal entry path, so
  finish the load after presentation and exclude setup frames from the tick
  count. The Pinnacle map waits for input after its fade and must acknowledge
  the load there. Queen's normal tick interval is 100 milliseconds.
- Some serializers change the active scene or rebuild graphics. Use a completed
  engine update outside renderer calls and script callbacks for these operations.
  DreamWeb redraws through its original native load path. Its save stores the
  last completed path node, so defer browser saves until Ryan finishes walking.
  Verify a mid-walk Exit followed by immediate Continue with Dropbox disconnected.
  Nippon Safes uses its
  existing location switch and keeps the progress slot reserved. The prison's
  ten-character `estcarcere` key must match the visited-room table on restore.
  Migrate older `estcarcer` entries while reading the same save layout. A
  newly visited prison still shows its native introduction. Tinsel
  reconstructs scenes over several updates, so hold the restore acknowledgment
  until that reconstruction finishes. The Discworld I DOS CD demo uses the
  Tinsel V1 scene serializer. Use the native detection fields to identify it
  and keep the existing control, cursor, movie and restore checks.
- Composer saves contain one palette index per sprite pixel. Set the format
  when rebuilding surfaces and retain the restore's dirty rectangles until the
  next draw. Sword25 uses its original persistence dispatch for load handlers.
  Temporary save listing objects must not destroy the live persistence service.

- Gnap captures a thumbnail from the live scene for an external save. Its
  native writer normally receives a thumbnail prepared by the in-game menu.
- Pegasus Prime assigns scoped saves stable filenames. Exercise a second load
  in the same session. Closing an already closed drawer could restore an
  input handler from the neighborhood destroyed by the first load.
- Return to Zork and Woodruff delegate restoration to their original scripts.
  Match the callback bytes before offering runtime checkpoints. Check the
  rendered scene and restored native variables after the script returns.
- Goblins Quest 3 commits a DOS native slot after its thumbnail is written.
  Run the original save callback through that write, rebuild the native slot
  index before replacing a name, and invalidate the cached reader after
  overwriting a slot. Route restore through the original scene exit and
  restart. Match the bytecode length used by the interpreter. Test both
  directions between the original menu and player menu.

- Late SCI uses numbered maps. Preserve the full legacy `resource.map` digest
  and hash the ordered map manifest for numbered volumes. Include only maps
  paired with a volume. Keep room IDs unsigned and numeric globals signed.
- PreAGI owns its room and story state outside the usual AGI loop. Publish
  samples at the choice and victory boundaries. Retain opt-in checks and the
  normal throttle for continuous engine loops. Mickey saves room objects
  as signed bytes. Check the room as well as the object ID, since the
  same ID in a different room can represent a different state. The saved
  rock count survives the menu reset after each throw on Io.
- Parallaction assigns local flag slots in visit order. Resolve saved
  names at sample time and test inventory ingredients independently
  before using a completed part as proof of mandatory steps.
- In both CGE engines check SEND on the target sprite as well as the
  acting item. The target can start on screen and stay retired after a
  puzzle even when the item begins and ends offstage. Count one result
  per action when several sprites leave together.
- SCUMM active global scripts belong in detached snapshots. Keep them out of
  the evaluator change queue so the baseline and event budget stay stable.
  GrimE progress reads raw Lua fields inside a balanced stack block.
  Preserve the distinction between story credits and the menu credits.
- For imported intro skipping, preserve the native boundary between a
  skippable opening segment and a gameplay or selection prompt. Never use a
  bundled save against an unverified edition. An intro skip request must
  expire when its native skip point closes.

## Shared game menu

- Runtime save support is separate from current-scene eligibility. Sample the
  native save guard at the hosted hold point, before acquiring the shared
  backend's pause token. Reuse the result while the same frame is held and
  retain the native guard on execution. Sky and Queen have dedicated hold
  points. Closing the drawer invalidates the previous scene result.

- Bug-report snapshots redirect the default save manager to nonpersistent MEMFS
  only during the native save operation. Suppress progress publication until all
  output streams close; retain the active capture after a dispatched timeout
  until its native acknowledgement. Require the native capability export before
  dispatch so mixed shell/engine versions cannot write a diagnostic player save.
  Never implement this by writing and deleting a normal library slot.
- Enumerate saved backups through the native metaengine against a temporary
  copy of the full save set. Invalidate the native filename cache whenever
  the isolated directory is reused, intercept scan callbacks before they
  can publish active metadata, and return to the normal save directory
  after native load acknowledgment. Keep companion files paired with each
  backup and do not renumber native slots.

- SCUMM's original menu imports voice mode during setup only when the active
  target contains both `subtitles` and `speech_mute`. A lone subtitle default
  can leave Full Throttle's demo in speech-only mode. Patch 99-subtitle-settings
  initializes both before hosted engine construction and changes the live mode
  through `syncSoundSettings()`. Preserve mandatory text for no-speech games
  and hide the switch when native GUI options disallow subtitle selection.
  Refresh legacy cached modes through `applyGameSettings()` before sound sync;
  retain engine-specific language and edition constraints. Neverhood must keep
  subtitle players and fonts loaded while hiding their rendered surfaces.
- Nippon Safes' startup Saved Game choice enters a separate native menu state.
  Patch 99 keeps that state alive while the hosted Load Game drawer is open,
  returns to the original choice on cancellation and leaves it after a native
  restore schedules its location. Permit startup loads only in that explicit
  state; saving still requires gameplay. Standalone and agent launches keep
  the native dialog. Pass the requested drawer page through the shell bridge.
- Hosted players share the native save and restore boundaries with AgentSCUMM
  but use the ordinary per-edition save path. Preserve the scoped protocol,
  pause behavior and captions for agent launches. List occupied slots even
  when their files are protected or hidden from the picker.
- AGOS can use a save prefix independent of the launch target. Use the
  active engine’s filename routine when available, with a matching pre-launch
  filename and caption layout for the initial list. The Feeble Files requires
  the original ORACLE setup before serialization and its redraw after restore.
- Personal Nightmare accepts the hosted restore at its text command prompt
  and uses its own LOAD command to redraw and resume. Preserve the
  eight-byte native captions and numbered slots. Demon in my Pocket and
  Swampy Adventures use one captionless native file each. Restore the pet
  through its startup redraw and the puzzle progress through the map redraw
  with its map palette. Keep the Swampy introduction outside the save boundary.
- Gob’s executable script size excludes the appended text and resource tables.
  Verify the loaded script size and callback bytes when matching a save layout.
  Use the active Gob engine’s detected edition to enumerate saves for a
  browser import. Its transient target can omit the configured edition fields.
  Refresh the Goblins Quest 3 save list after engine creation so slots from
  earlier sessions appear and stay occupied when the player reopens an import.
  For DOS CD v1.02, copy the detected edition and platform into the temporary
  target before the first scan. Continue uses a queued in-game restore, as for
  the interactive demo. The library can use a matching INTRO.STK size to
  query and upgrade an older empty index without starting gameplay.
  Goblins 3’s management callback schedules the room reload. Keep the
  validated Gob v3 reader until the later CAT.INF read, since the next
  rendered frame can close the isolated autosave directory first.
  Humongous titles may use named slots and a separate caption catalog. Check
  the exact game data before enabling slot operations, and verify restores
  through both the hosted controls and the original game menu.
- Return to Zork’s F2 save stores the save room as its current room, with the
  playable room on a property of the save-room object. Match the F2 and F3
  handlers to locate that property. Preserve this structure in drawer saves so
  the original loader and the hosted room-entry callback can use the same slot.
- Keep the hosted speed multiplier on the Emscripten engine clock and delays.
  Preserve the real audio sample rate. Apply hosted volume after SDL3 sample
  validation so mute cannot hide invalid-sample detection.


## Scripted opening input boundaries

- Nippon Safes enters an interactive bank scene at `fogne` before its
  character picker. Report that boundary independently of the later picker;
  the restore menu can also lead into this scene.
- A rendered title can still be an opening or an attract sequence. Verify the
  original next choice or first interactive scene and keep the native choice.
- A polling helper can flush input instead of handling it. MADE helper 20 is a
  debounce wait. Match the main interpreter, its exact poll offset and code
  prefix, then scope requests to observed opening objects. Release synthetic
  mouse presses before first scene input and close availability at control.
- One synthetic Escape can install a final SCI cleanup script while its native
  dialog still needs another event. Scope any follow-up to the exact cleanup
  script and send it once. Keep virtual script time continuous with saved timers.
- A Gob movie can run without blocking, disabling the video player’s own abort
  poll. Use the original script key reader for that exact movie and position.
  Carry an accepted publisher request only into known opening scripts, clear it
  outside them, and release each generated key before native debounce polls.
- Focus the native canvas for keyboard verification. A key sent to the outer
  launcher can leave the engine without the event. Check sequential archive
  handoff after releasing each prior worker’s local-game storage lock.

## Legacy Humongous movie conversions

HE packages may contain valid DXA conversions instead of their original DAT/SMK movies. Current upstream MoviePlayer only chooses Smacker or Bink; a missing DAT error alone does not establish damaged game data. Preserve patch 94’s absent-original fallback and fresh decoder selection for every load. Keep original movies authoritative and do not hide corruption in an existing original. Compare file contents and an unmodified desktop engine before removing a failed library edition.

## Legacy Full Throttle speech

ScummVM's current digital iMUSE intentionally disables games using recompressed
speech, even with FLAC linked. Decoder-symbol checks alone cannot establish
per-game support. Patch 100 reconstructs one FT SOF line as unsigned 8-bit VOC,
retaining mouth tags and original logical SOU offsets. Saved speech streams must
reconstruct the same line from the saved original offset. Keep the conversion
bounded to one line and retain native DiMUSE playback and original-SOU behavior.
Do not apply this exception to compressed DIG/COMI bundles or lossy FT formats.

- Intro availability must cover Iceman’s credits (102) and Tahiti prologue (1), ending at first beach control. Use Return for its original any-key cancellation; Escape opens Sierra’s menu. Myst must finish startup at its linking book or demo menu so later polls cannot reopen Skip intro. Verify natural completion and an explicit skip.
- The interactive Shivers demo uses the SCI32 serializer and the original
  delayed restore selector. Service the browser drawer at the interpreter
  event boundary. Keep the stack and user-control checks when allowing the
  drawer in this edition with no original save or restore menu entry.
- The voiced Space Quest 6, interactive Lighthouse, and Larry 7 dice demos also
  retain functional SCI32 save and delayed restore paths. Match their detected
  resource signatures and preserve the input and VM-stack checks. Exercise
  both a manual restore and a fresh Continue; a slot listing alone cannot
  verify that the demo restarted in the saved scene.

- The supported Myst preview draws its library from `sneak.dat` after the
  narrated introduction. Its isolated extended slots retain the active view,
  pushed return card, open book page and library puzzle values. Continue
  dispatches through the same loader as the player’s Load Game action.

- Gobliins 2’s DOS v1.01 demo shares its variable block with MENU.TOT. Use
  the script’s native checkpoint and scene-restart callbacks at the primary
  gameplay hotspots. Revalidate the menu layout, room input blocks, and
  deferred Continue after changes to the Gob interpreter.

- The original Macintosh Pegasus Prime preview can use the original
  prehistoric checkpoint stream. Use numbered files under its demo target
  so the saved slot number remains stable across scans and deferred browser
  writes. Keep the older named files for the full game and retain the demo’s
  original title menu on fresh Play.

- Gobliiins DOS v2.0 has no native save script. Capture its variables,
  actors, walk tiles and indexed surfaces within a fingerprinted puzzle input
  block. Recreate the scene resources before applying the saved data. The
  top-level Gobliiins scene loop must own the browser gameplay boundary or the
  renderer can hold the engine outside the save window.

- Engine detection can return the native Humongous game ID with mixed case.
  Compare IDs case-insensitively when selecting deferred Continue. Preserve
  the recorded native identity for existing save metadata.

Castle Master’s cold Continue can capture a rotating checkpoint before the
native pause dialog creates Freescape’s cached screenshot. Verify the complete
fresh Continue lifecycle with checkpoint capture enabled when changing the
Freescape thumbnail path. An in-session manual save can succeed while this
startup capture still aborts.

SCUMM can present an early frame before it calls the native startup loader.
Keep the selected rotating checkpoint mounted until the native loader
completes, including when a manual save uses the same numbered slot. Verify
with distinct positions so an older same-slot save cannot pass the check.

## Engine input recording

Keep the opt-in input hook at the mapped queue in DefaultEventManager. Several
polls, including empty ones, can occur within one game tick. Applying events
after the manager updates mouse and keyboard state gives a different result.
When porting, compare normal play with capture disabled, then replay an isolated
session with the same clock policy and check the first different poll or state.

AGOS first-visit credit can be stored in a room item's serialized class word.
Keep it separate from object state, parent, and current room. Recheck the
edition's initial Start file and script awards after a port. A super-room's
class word does not establish visits to its individual cells.
