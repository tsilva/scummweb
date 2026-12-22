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
pnpm --filter scummweb-agent-backbone exec playwright-core install chromium
```

The backbone is a separate pnpm workspace package. It uses the shared
lockfile to pin its own `playwright-core` and `zod` dependencies.
It retains the existing managed browser runtime and native macOS spectator.
It bundles no game data. macOS spectators require Xcode Command Line Tools.

ScummBench resolves a sibling ScummWEB checkout by default. Other layouts select
the absolute checkout with `SCUMMWEB_DIR` or:

```sh
scummbench mcp --scummweb /absolute/path/to/scummweb -- --no-viewer
```

AgentSCUMM's `src/index.js` invokes `scummbench mcp` and forwards only backbone
arguments after the separator. Configure `SCUMMWEB_DIR` on that launch environment
when the checkouts are not siblings. Direct launches of
`agent-backbone/src/server.js` are refused unless managed by ScummBench.
The managed flag is a process contract, not a security sandbox.

`status.sourceRevision` identifies the ScummWEB checkout captured at server
initialization; `mcp_version` identifies the backbone package protocol version.
`status.scummbench` supplies mediation provenance and the backbone checkout path.
These are separate from the agent checkout and the deployed ScummVM runtime.
Source pins alone do not verify deployed runtime or game-asset bytes.

## Native save acknowledgements

The browser shell dispatches a save slot once. After the engine confirms the
save, the command stays busy until browser storage commits. A paused game
stays at the same tick during that wait. If the command times out, a late
storage response cannot acknowledge a subsequent command. Check the original
request receipt before deciding how to recover from uncertain delivery.

## Profiles and migration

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

The mechanical implementation and native spectator were migrated from
AgentSCUMM's driver. Its legacy modules remain available to in-flight sessions;
new changes belong here. No model calls, game assets or personal run data belong
in the component's test fixtures.

## Headless development sessions

ScummBench's `headless` command uses `agent-backbone/src/headless.js` with
the [input-enabled runtime and extracted game directories](engine-replay.md).
There is no standalone agent launcher here. The regular MCP server, profiles,
screenshots, native evaluator and scored task path are unchanged.

Each worker instantiates its own Wasm memory, filesystem, plugin, input queue
and fixed-rate mixer. Game files are checked against the selected edition.
A worker sleeps inside a completed boundary until ScummBench sends more input.
During stretches without native ticks, the first timer yield after 250 virtual
milliseconds supplies a checkpoint for the interactive trace format
`headless-v1`. Replaying it uses the same rule. Browser recordings retain their
original clock and boundary behavior.

The worker reconstructs indexed game surfaces from full-width dirty strips and
their own palettes. It encodes the native resolution PNG on a turn boundary.
Cursor sprites, GUI overlays, scaling effects and true-color surfaces are
outside this diagnostic. Inspect frames for menus, black screens or stale
content before treating a game as playable. A matching replay alone cannot
establish useful gameplay. ScummBench compares the recorded native trace and
every captured PNG in a fresh worker. The standalone replay CLI checks the
engine trace only.
