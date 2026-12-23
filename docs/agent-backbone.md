# Agent backbone

The dependency direction is **AgentSCUMM → ScummBench MCP → ScummWEB backbone**.
ScummWEB owns the mechanical driver under `agent-backbone/`: game launch,
isolated profiles, input validation, screenshots, bounded history, spectator,
native controls and evaluation receipts. ScummBench owns the public MCP endpoint,
task conditions, budgets, grading and result archives. Agents own puzzle solving.
The backbone never imports or launches AgentSCUMM.

See [engine input recording and headless replay](engine-replay.md) for local
reproducibility checks outside scored gameplay.

## Setup

The default ScummWEB install is for the site. For ScummBench or AgentSCUMM,
install the optional backbone from the ScummWEB checkout, then install
ScummBench using its documented editable setup.

```sh
pnpm install --filter scummweb --filter scummweb-agent-backbone --frozen-lockfile
```

The backbone is a separate pnpm workspace package. It uses the shared
lockfile to pin its own `playwright-core` and `zod` dependencies.
Player MCP sessions use the local input-enabled engine and extracted games.
Only the separate managed browser runner needs Chromium. Install it for that
runner with `pnpm --filter scummweb-agent-backbone exec playwright-core install chromium`.

ScummBench resolves a sibling ScummWEB checkout by default. Other layouts select
the absolute checkout with `SCUMMWEB_DIR` or:

```sh
scummbench mcp --scummweb /absolute/path/to/scummweb --games /absolute/games
```

AgentSCUMM connects to the ScummBench dashboard or standalone stdio gateway. Configure `SCUMMWEB_DIR` on that launch environment
when the checkouts are not siblings. Direct launches of
`agent-backbone/src/server.js` are refused unless managed by ScummBench.
The managed flag is a process contract, not a security sandbox.

`status.sourceRevision` identifies the ScummWEB checkout captured at server
initialization. ScummBench supplies the player-facing handshake.
`status.scummbench` supplies mediation provenance and the backbone checkout path.
These are separate from the agent checkout and the deployed ScummVM runtime.
Source pins alone do not verify deployed runtime or game-asset bytes.

## Native save acknowledgements for the managed browser runner

The browser shell dispatches a save slot once. After the engine confirms the
save, the command stays busy until browser storage commits. A paused game
stays at the same tick during that wait. If the command times out, a late
storage response cannot acknowledge a subsequent command. Check the original
request receipt before deciding how to recover from uncertain delivery.

## Browser profiles and migration

New default profiles and spectator builds live in ignored `.runs/agent-backbone/`.
An explicit `--data-dir` keeps its original location, including when resuming
an older run. Reuse the original profile and recorded run ID for Continue.
Existing game processes retain their loaded implementation and stay running;
the new dependency direction applies on the next connection. Do not restart
another player's session to migrate it.

Spectator labels and persisted protocol identifiers are retained for compatibility.
Native maps and story-progress semantics remain in ScummWEB. Evaluation conditions
and receipts remain private to the runner; player observations exclude them.

## Verification

CI explicitly installs the backbone and runs its tests alongside the site suite.
After installing the backbone, run its checks directly when working on it.

```sh
pnpm check:backbone
pnpm test:backbone
```

These checks use synthetic data and idle protocol peers. They cover validation,
history bounds, concurrent calls, cancellation and managed-only launch. They do
not establish live game completion or deterministic replay. ScummBench's checks
separately exercise grading successes and negative cases with synthetic backends.

Browser integration fixtures are separate from routine checks. With the
test browser installed, run `node --test --test-concurrency=1 agent-backbone/integration/*.test.js`.
Native macOS window tests additionally require `SCUMMWEB_TEST_NATIVE_VIEWER=1`.
No model calls, game assets or personal run data belong in the fixtures.

## Player input v2

ScummBench decodes seven tuples into hover (`mm`), click (`mc`), drag (`md`),
key or chord (`kp`), text (`kt`), wait (`w`) and capture (`s`). Its public MCP
returns an opening image and a final observation for every batch.
`agent-backbone/src/gestures.js` owns the physical key maps, timing and
per-edition control names. Aliases identify fixed bindings. Nothing in this
path inspects the scene to pick a target or action.

`planGestures` checks the entire batch before the first SDL command, including
bounds, alias expansion, duplicate physical keys and the 20 second budget.
Each gesture starts and ends with all keys and buttons released. The cursor
stays at its destination. The scheduler interpolates drags and supplies
press, dwell and release times. A failed dispatch retires its isolated worker.
Waiting advances game time. Capturing reads the parked frame without a tick.
The old absolute input adapter remains available to diagnostic callers only.
New headless recordings mark `orderedShift: true`. Each engine derives Shift
from its ordered key presses and releases before recording the native event,
including when several keys arrive in a single poll cycle. Replays without
that marker use the previous translation. The engine limits startup to three
minutes, a live step to five minutes and replay verification to ten minutes.

For hold menus, an isolated worker reproduces the current tick and
image from the session history. It shows the game's own held-button image
and is discarded immediately. The live worker stays parked with no held input.
ScummBench remembers the preview location until a left click becomes a single
drag from there with the edition's native button, or Escape cancels without advancing. Reproduction failure
stops the operation. Longer sessions take longer to reproduce.
The private MCP journal keeps the returned image. Replay checkpoints always
refer to the live game.

## Headless development sessions

ScummBench's `mcp --games /absolute/games` and batch `headless` command use `agent-backbone/src/headless.js` with
the [input-enabled runtime and extracted game directories](engine-replay.md).
There is no standalone agent launcher here. All player MCP sessions are headless and have no browser profile or native save slots.
Only private trials enable native evaluation in the worker. They drain queued
transitions at frozen boundaries and send samples privately to ScummBench.
Ordinary play and replay leave evaluation disabled.

Each worker instantiates its own Wasm memory, filesystem, plugin, input queue
and fixed-rate mixer. Game files are checked against the selected edition.
A worker sleeps inside a completed boundary until ScummBench sends more input.
During stretches without native ticks, the first timer yield after 250 virtual
milliseconds supplies a checkpoint for the interactive trace format
`headless-v1`. Replaying it uses the same rule. Browser recordings retain their
original clock and boundary behavior.

The worker reconstructs indexed, RGB565 and RGBA game surfaces from full-width
dirty strips and encodes native resolution PNGs. Cursor sprites, GUI overlays
and scaling effects are outside this diagnostic. Grim and Freescape use the
software renderer. The Escape from Monkey Island demo starts at the original
intro because its bundled save cannot load on a cold software-renderer start.
The player waits through initial blank frames on selected editions. Broken
Sword's demo requires Escape to dismiss its black splash. The player records
this startup press and release before the first observation.
Inspect frames for menus, black screens or stale
content before treating a game as playable. A matching replay alone cannot
establish useful gameplay. ScummBench compares the recorded native trace and
every captured PNG in a fresh worker. The standalone replay CLI checks the
engine trace only.

The MCP gateway passes `{ history: true }` as the sixth argument to
`pool.start` to enable recent frames. The first visible checkpoint after
startup defines time zero. Each parked frame reports `history` with
`earliest_ms`, `now_ms` and `fps`. The worker samples native pixels and
palette changes at 125 ms intervals on the virtual clock and shares
unchanged pixels. It retains up to 60 seconds within 64 MiB of pixel data.
While parked, `session.readFrames(times)` accepts one to eight ascending
integer millisecond offsets and returns ordered `{ ms, png }` samples.
Each sample comes from the latest retained tick at or before the offset.
Reads leave engine scheduling and native evidence untouched. The gateway
handles range selection and media encoding. Batch, replay and disposable
menu workers leave this buffer disabled.

For on-demand playback, pass an optional fourth argument to
`pool.verify(recording, frames, signal, { interval, write })`. The interval
is a positive integer in virtual milliseconds. The worker waits for each
PNG write to finish, including the final observation. Discard output if the
promise rejects. Ordinary verification and gameplay never open a video sink.

For a live spectator, pass a synchronous PNG callback as the optional
second argument to `session.act(actions, preview)`. Only request previews
while a viewer is present. The worker samples the existing game surface
at most six times during the step, at least 125 virtual milliseconds apart.
It never waits for the viewer. Preview messages cannot resolve a step,
advance the game or enter the agent observation history. The return value
remains the normal turn observation. Virtual time pauses during agent inference.
