# Engine input recording and headless replay

Use this local experiment to check whether a specific edition, runtime and
input sequence produce repeatable observations. It runs the ScummWEB WebAssembly
core and the game's own plugin. ScummBench still owns agent mediation,
evaluation, budgets and publication. Never submit these diagnostic runs as
scores or use this player for agent gameplay.

## Record and replay

Use a current Node.js version with built-in Zlib CRC32, Web Crypto and worker
threads. Prepare the [managed runtime](maintaining-scummweb.md#rebuilding-and-upgrading-scummvm)
with the input patch. For a local rebuild with the checked-in catalog, run
`SCUMMVM_REUSE_CATALOG=1 pnpm run build:scummvm` with the build prerequisites.
No browser automation dependencies are needed.

Place extracted files from locally available editions under
`.local/replay/games/<target>/`. Match the relative filenames, sizes and
CRC32 values in `data/bundled-game-files.json`. For example, put the files for
`sky` directly under `.local/replay/games/sky/`. Use a dedicated directory
containing only the games for this test. Never include a personal save folder.

```sh
npm run dev:replay -- --port auto --games .local/replay/games --out .local/replay/traces
```

Open the printed loopback address. Select a game, wait for the recording
indicator, then use the canvas and choose **Finish recording**. The input
adapter supports pointer motion, mouse buttons, A through Z, arrows, Space,
Enter and Escape. Keep the display scale and window size fixed. Finish in
active gameplay because recording ends on the next completed engine tick.
The page also offers a scripted smoke test with a comma-separated target list.
A script running without an input error can still be in an intro, menu or
idle loop. Check the game state before inferring gameplay coverage.

Stop the server after capture. Keep recordings private. They can contain
keystrokes and mechanical state fingerprints. Replay from the repository root.

```sh
pnpm run replay:headless --games .local/replay/games --jobs 1 .local/replay/traces/*.json
pnpm run replay:headless --games .local/replay/games --jobs 2 --repeat 2 .local/replay/traces/*.json
```

The runner compiles the core once per batch. Each recording gets a new worker,
Wasm instance, seeded configuration and in-memory filesystem. The launcher
uses the bundled checkpoint or boot parameter when available. Start with one
worker and measure memory on representative games before increasing concurrency.
Each CLI input must fit in 64 MiB of JSON. A worker times out after 600 seconds of
wall time. The CLI exits unsuccessfully if any trace fails.

Each JSON line reports a result. `loadMs` includes fixture checks, worker
startup and instantiation. `playMs` measures wall time from the first completed
tick through final hashing. Batch `speed` divides the summed game time of
matching sessions by total wall time including startup and teardown. Compare
like workloads on an otherwise idle machine. Measure end-to-end agent latency
separately.

## How verification works

The event manager observes the mapped queue before updating mouse, button or
modifier state. Empty polls count. Packets preserve the poll ordinal, event
type, key, character, flags, repeat, pointer position, relative motion and
custom action. The trace also records run-length encoded millisecond reads.

The Node worker hashes UTF-8 telemetry incrementally, with one newline between
records and no final newline. Browser diagnostics still use Web Crypto and
version 1 input. New headless captures use version 2 input within the
`headless-v1` schedule. The fixture identity includes the headless codec.
Keep the matching checkout for older recordings.

Each `input.blocks` entry is base64-encoded zlib-compressed JSON containing
`[pollCount, clockRuns, events]`. Poll ordinals are local to the block and
start at one. Clock values are absolute and may repeat at a block boundary.
All blocks except the last contain exactly 16,384 native calls, counting both
polls and clock reads. The worker limits traces to 8,192 blocks and 16 MiB of
encoded block text. Each block expands to at most 2 MiB. Validation checks
packet fields, clock ordering, totals and the final tick counters. Replay
compares the expanded native data as it is produced. An unsupported event
or exceeded bound invalidates the recording.

The ordinary player keeps recording off. An isolated agent launch with a valid
`agentSaveScope` and `recordInput=1` exposes `window.scummwebInputSnapshot()`
for local diagnostics. A raw snapshot lacks the launch and scheduling data
required by the replay runner. Save queries are excluded.

The dedicated recorder includes SDL commands tagged by engine yield, display
geometry, a content identity and per-tick checkpoints. The verifier sends
commands back through SDL and independently records the mapped packets and
clock. It compares all of them and checks tick timing, texture upload and
audio buffer checksums, and a digest over the trajectory including native
telemetry and evaluation events when available. It does not feed expected
telemetry to the game. Missing inputs, unsupported events, changed content,
divergence or a timeout invalidate the comparison.

Virtual time advances at asynchronous yields and during busy waits. A silent
48 kHz mixer still advances speech and music. The browser uses WebGL. The Node
host observes texture uploads and stubs GPU presentation. Upload checksums do
not validate final composited frames, shader output, saves or every byte of
engine memory. A graphics-dependent engine may require a different backend.

The content identity covers the core, glue, replay session, input codec, launch
arguments and mounted file bytes. A match is evidence for one trajectory under
these conditions. It cannot authenticate the agent, its claimed Git commit,
the source of its commands or an untrusted client. Only run trusted local
fixtures. Worker threads provide independent state, not a security sandbox.
