import assert from "node:assert/strict";
import test from "node:test";
import { installPlayerControls } from "../web-shell/player-controls.mjs";
import { installRotatingAutosaves } from "../web-shell/rotating-autosaves.mjs";

function createPlayer() {
  const storage = new Map();
  const timers = new Map();
  let nextTimer = 0;
  const scope = {
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    setTimeout(callback) {
      const id = ++nextTimer;
      timers.set(id, callback);
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
  };
  installPlayerControls(scope);
  return { scope, storage, timers, controls: scope.scummwebPlayerControls };
}

test("CRT scanlines follow the canvas across menu opens and unrelated settings changes", () => {
  const { scope, controls } = createPlayer();
  const classes = new Set(["scummweb-scanlines", "scummweb-fit-height"]);
  scope.Module = { canvas: { classList: {
    contains: (name) => classes.has(name),
    toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
  } } };
  assert.equal(controls.read().scanlines, true);
  controls.setMenuOpen(true);
  controls.setSettings({ scanlines: false });
  controls.setMenuOpen(false);
  controls.setMenuOpen(true);
  controls.setSettings({ speed: 1.5, scanlines: "true" });
  assert.equal(controls.read().scanlines, false);
  assert.deepEqual([...classes], ["scummweb-fit-height"]);
  controls.setSettings({ scanlines: true });
  assert.equal(controls.read().scanlines, true);
  assert.equal(controls.read().speed, 1.5);
});

test("subtitle controls read and change the live engine setting without changing other settings", () => {
  const { scope, controls } = createPlayer();
  assert.equal(controls.read().canToggleSubtitles, false, "older or uninitialized runtimes hide the toggle");
  let nativeSubtitles = 1;
  const requests = [];
  scope.Module = { _scummweb_player_subtitles(value) {
    requests.push(value);
    if (value >= 0) nativeSubtitles = value;
    return nativeSubtitles;
  } };
  assert.equal(controls.read().subtitles, true);
  assert.equal(controls.read().canToggleSubtitles, true);
  controls.setMenuOpen(true);
  controls.setSettings({ subtitles: false });
  assert.equal(controls.read().subtitles, false);
  controls.setMenuOpen(false);
  controls.setMenuOpen(true);
  assert.equal(controls.read().subtitles, false, "reopening the menu retains the selection");
  controls.setSettings({ subtitles: true });
  assert.equal(controls.read().subtitles, true);
  assert.equal(controls.read().volume, 100);
  assert.equal(controls.read().speed, 1);
  const writes = () => requests.filter((value) => value >= 0);
  assert.deepEqual(writes(), [0, 1]);
  controls.setSettings({ subtitles: "false", volume: 40 });
  assert.deepEqual(writes(), [0, 1], "invalid settings and volume changes do not write the subtitle setting");
  nativeSubtitles = -1;
  assert.equal(controls.read().canToggleSubtitles, false, "native games without optional subtitles hide the toggle");
});

test("dialogue choices are inactive until the native handler reports them and reset for every launch", () => {
  const { scope, controls } = createPlayer();
  assert.equal(controls.read().dialogueActive, false);
  scope.__scummwebSetDialogueActive(true);
  assert.equal(controls.read().dialogueActive, true);
  scope.__scummwebSetDialogueActive(false);
  assert.equal(controls.read().dialogueActive, false);
  scope.__scummwebSetDialogueActive(true);
  assert.equal(createPlayer().controls.read().dialogueActive, false);
});

test("hosted save operations honor occupied slots, autosaves, and native confirmation", async () => {
  const { scope, controls } = createPlayer();
  const boundary = () => scope.__scummwebAgentFrameBoundary(true, 8, 2, true, true);
  const saves = [
    { slot: 0, name: "game.000", writable: false, description: "Autosave", modifiedAt: 11 },
    { slot: 4, name: "game.004", writable: true, description: "Factory", modifiedAt: 22 },
  ];
  scope.__scummwebPublishPlayerSaves(saves, [0, 1, 4]);
  assert.equal(boundary(), 0);
  controls.setMenuOpen(true);
  assert.equal(boundary(), -1);
  assert.equal(controls.read().nextSlot, 3);
  assert.deepEqual(controls.read().saves.map(({ slot }) => slot), [4, 0]);
  assert.ok(controls.run("save", 0).error);

  const unconfirmed = controls.run("save", null);
  assert.equal(boundary(), 3);
  assert.equal(scope.__scummwebPlayerSaveCaption(3), "Save 3");
  assert.equal(scope.__scummwebPlayerIsNewSave(), true);
  scope.__scummwebAgentSaveResult(null);
  assert.ok((await unconfirmed).error);

  const failedOverwrite = controls.run("save", 4);
  assert.equal(boundary(), 4);
  scope.__scummwebAgentSaveResult(null);
  assert.ok((await failedOverwrite).error);

  const overwrite = controls.run("save", 4);
  assert.equal(boundary(), 4);
  assert.equal(scope.__scummwebPlayerSaveCaption(4), "Factory");
  scope.__scummwebPlayerSaveWritten("game.004");
  scope.__scummwebAgentSaveResult(null);
  assert.deepEqual(await overwrite, { slot: 4 });

  const load = controls.run("load", 0);
  assert.equal(boundary(), 17);
  assert.equal(boundary(), -1);
  scope.__scummwebAgentSaveResult(null);
  assert.deepEqual(await load, { slot: 0 });
  controls.setMenuOpen(false);
  assert.equal(boundary(), 0);
});

test("deferred Continue restores once and keeps autosave files isolated until the native acknowledgment", () => {
  const { scope, controls } = createPlayer();
  const files = [{ name: "demo.001", contents: "Kg==" }];
  const events = [];
  scope.__scummwebDiagnosticSaves = { beginRestore: (received) => (events.push(received), true),
    finishRestore: () => events.push("restore finished") };
  scope.__scummwebAutosaves = { due: () => true, afterLoad: () => events.push("resumed") };
  assert.equal(scope.__scummwebQueueStartupLoad(1, files), true);
  assert.equal(scope.__scummwebPlayerAutosaveDue(), false);
  assert.equal(scope.__scummwebIsStartupLoad(), true);
  assert.equal(scope.__scummwebAgentFrameBoundary(true, 8, 0, true, true), 0);
  controls.setMenuOpen(true);
  assert.equal(scope.__scummwebPeekStartupLoad(), -1);
  assert.equal(scope.__scummwebTakeStartupLoad(), false);
  controls.setMenuOpen(false);
  assert.equal(scope.__scummwebPeekStartupLoad(), 1);
  assert.equal(scope.__scummwebTakeStartupLoad(), true);
  assert.equal(scope.__scummwebPlayerAutosaveDue(), false);
  assert.equal(scope.__scummwebIsStartupLoad(), true);
  assert.equal(scope.__scummwebTakeStartupLoad(), false);
  assert.deepEqual(events, [files]);
  scope.__scummwebAgentSaveResult(null);
  assert.deepEqual(events, [files, "restore finished", "resumed"]);
  assert.equal(scope.__scummwebIsStartupLoad(), false);
  assert.equal(scope.__scummwebPlayerAutosaveDue(), true);
});

test("the paused engine reports scene save availability before a manual request", async () => {
  const { scope, controls, timers } = createPlayer();
  const boundary = () => scope.__scummwebAgentFrameBoundary(true, 8, 0, true, true);
  const updates = [];
  const openMenu = () => controls.setMenuOpen(true, () => updates.push(controls.read().canSaveHere));

  boundary();
  openMenu();
  assert.equal(controls.read().canSaveHere, undefined);
  assert.equal(boundary(), -1);
  scope.__scummwebPublishSaveAvailability(false);
  scope.__scummwebPublishSaveAvailability(false);
  assert.equal(controls.read().canSave, true);
  assert.equal(controls.read().canLoad, true);
  assert.deepEqual(updates, [false]);
  assert.equal(controls.run("save", null).error, "You can’t save right now.");
  assert.equal(timers.size, 0);

  controls.setMenuOpen(false);
  scope.__scummwebPublishSaveAvailability(false);
  assert.equal(controls.read().canSaveHere, undefined);
  assert.equal(boundary(), 0);

  openMenu();
  assert.equal(boundary(), -1);
  scope.__scummwebPublishSaveAvailability(true);
  assert.deepEqual(updates, [false, true]);
  const save = controls.run("save", null);
  assert.equal(boundary(), 1);
  scope.__scummwebPublishPlayerSaves([{ slot: 1, name: "game.001" }], [1]);
  scope.__scummwebPlayerSaveWritten("game.001");
  scope.__scummwebAgentSaveResult(null);
  assert.deepEqual(await save, { slot: 1 });
});

test("a due autosave waits for the native save boundary and schedules from successful capture", (t) => {
  const { scope, controls } = createPlayer();
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  scope.__scummwebReadyState = { state: "ready" };
  scope.__scummwebSaveStatus = { supported: true, engineId: "sky", gameId: "sky", target: "sky", extra: "" };
  const files = new Map();
  const fs = { readFile: name => files.get(name), writeFile: (name, contents) => files.set(name, contents) };
  const autosaves = installRotatingAutosaves(scope, fs, "/saves", new URLSearchParams("hostPlayer=1&dropbox=true"));
  scope.__scummwebAutosaves = autosaves;
  let captures = 0;
  scope.__scummwebDiagnosticSaves = {
    begin() { captures++; return true; },
    finish: error => error ? { status: "failed" } : {
      status: "captured", files: [{ name: "SKY-VM.001", data: Uint8Array.of(1) }],
    },
  };
  const boundary = canSaveHere => scope.__scummwebAgentFrameBoundary(true, 8, 0, true, true, false,
    scope.__scummwebPlayerAutosaveDue() && canSaveHere);

  assert.equal(boundary(true), 0);
  now += 120_000;
  assert.equal(boundary(false), 0);
  now += 5 * 120_000;
  assert.equal(boundary(false), 0);
  assert.equal(captures, 0);
  scope.__scummwebSaveWriteInProgress = () => true;
  assert.equal(boundary(true), 0);
  delete scope.__scummwebSaveWriteInProgress;
  controls.setMenuOpen(true);
  assert.equal(boundary(true), -1);
  controls.setMenuOpen(false);
  assert.equal(boundary(true), 1);
  assert.equal(boundary(true), 0, "another boundary cannot dispatch while the save is in flight");
  scope.__scummwebAgentSaveResult("temporary failure");
  assert.equal(autosaves.list().length, 0);
  assert.equal(boundary(true), 0);
  now += 5_000;
  assert.equal(boundary(false), 0);
  assert.equal(boundary(true), 1, "the same due autosave retries when saving becomes possible");
  now += 10_000;
  scope.__scummwebAgentSaveResult(null);
  assert.equal(autosaves.list().length, 1);
  assert.equal(captures, 2);
  now += 119_999;
  assert.equal(boundary(true), 0);
  now++;
  assert.equal(boundary(true), 1);
});

test("exit captures an autosave in native slot 1 before the periodic save is due", async () => {
  const { scope, controls, timers } = createPlayer();
  const boundary = () => scope.__scummwebAgentBoundary(true, 99, 0, scope.__scummwebPlayerAutosaveDue());
  const capture = { status: "captured", files: [{ name: "SKY-VM.001" }] };
  const saved = [];
  scope.__scummwebAutosaves = {
    canCapture: () => true, due: () => false, retry() {},
    save(result, slot) { saved.push({ result, slot }); return true; },
  };
  scope.__scummwebDiagnosticSaves = {
    supported: () => true, backupSupported: () => false, begin: () => true, finish: () => capture,
  };
  scope.__scummwebPublishPlayerSaves([{ slot: 1, name: "SKY-VM.001", writable: true }], [1]);

  assert.equal(boundary(), 0);
  const exit = controls.saveOnExit();
  assert.equal(boundary(), 1);
  scope.__scummwebAgentSaveResult(null);
  await exit;
  assert.deepEqual(saved, [{ result: capture, slot: 1 }]);
  assert.equal(controls.read().saves[0].writable, true);
  assert.equal(timers.size, 0);
});

test("exit releases the menu hold and waits across frames where saving is temporarily unavailable", async () => {
  const { scope, controls, timers } = createPlayer();
  scope.__scummwebAutosaves = { canCapture: () => true, due: () => false, save: () => true };
  scope.__scummwebDiagnosticSaves = {
    supported: () => true, begin: () => true, finish: () => ({ status: "captured" }),
  };
  const boundary = (saveable) => scope.__scummwebAgentFrameBoundary(
    true, 99, 0, true, true, false, saveable && scope.__scummwebPlayerAutosaveDue(),
  );

  controls.setMenuOpen(true);
  scope.__scummwebPublishSaveAvailability(false);
  assert.equal(boundary(false), -1);
  const exit = controls.saveOnExit();
  assert.equal(boundary(false), 0);
  assert.equal(boundary(false), 0);
  assert.equal(timers.size, 1);
  assert.equal(boundary(true), 1);
  scope.__scummwebAgentSaveResult(null);
  await exit;
  assert.equal(timers.size, 0);
});

test("exit skips unsupported engines and times out if no boundary allows saving", async () => {
  const { scope, controls, timers } = createPlayer();
  scope.__scummwebAutosaves = { canCapture: () => true, due: () => false };
  scope.__scummwebDiagnosticSaves = { supported: () => true, begin: () => assert.fail("unexpected capture") };

  const unsupported = controls.saveOnExit();
  assert.equal(scope.__scummwebAgentFrameBoundary(true, 99, 0, false, true, false, false), 0);
  await unsupported;
  assert.equal(timers.size, 0);

  const stalled = controls.saveOnExit();
  assert.equal(scope.__scummwebAgentFrameBoundary(true, 99, 0, true, true, false, false), 0);
  const [timer] = timers.values();
  timer();
  await stalled;
  assert.equal(timers.size, 0);
  assert.equal(scope.__scummwebAgentBoundary(true, 99), 0);
});

test("a failed periodic autosave does not consume a pending exit request", async () => {
  const { scope, controls, timers } = createPlayer();
  const boundary = () => scope.__scummwebAgentBoundary(true, 99, 0, scope.__scummwebPlayerAutosaveDue());
  scope.__scummwebAutosaves = {
    canCapture: () => true, due: () => true, retry() {}, save: (result) => !result.error,
  };
  scope.__scummwebDiagnosticSaves = {
    supported: () => true, begin: () => true, finish: (error) => ({ error }),
  };

  assert.equal(boundary(), 1);
  const exit = controls.saveOnExit();
  scope.__scummwebAgentSaveResult("save unavailable");
  assert.equal(timers.size, 1);
  assert.equal(boundary(), 1);
  scope.__scummwebAgentSaveResult(null);
  await exit;
  assert.equal(timers.size, 0);
});

test("a timed-out dispatched load cannot complete a newer request", async () => {
  const { scope, controls, timers } = createPlayer();
  scope.__scummwebPublishPlayerSaves([{ slot: 4 }], [4]);
  controls.setMenuOpen(true);
  scope.__scummwebAgentBoundary(true, 8);
  const first = controls.run("load", 4);
  assert.equal(scope.__scummwebAgentBoundary(true, 8), 12);
  for (const timeout of timers.values()) timeout();
  assert.match((await first).error, /did not respond/);
  assert.ok(controls.run("load", 4).error);
  scope.__scummwebAgentSaveResult(null);
  const second = controls.run("load", 4);
  scope.__scummwebAgentBoundary(true, 8);
  scope.__scummwebAgentSaveResult(null);
  assert.deepEqual(await second, { slot: 4 });
});

test("speed changes preserve a continuous clock and volume resumes at the selected gain", () => {
  const { scope, controls } = createPlayer();
  assert.equal(scope.__scummwebPlayerMillis(100), 100);
  controls.setSettings({ speed: 1.5, volume: 30 });
  assert.equal(scope.__scummwebPlayerMillis(200), 250);
  assert.equal(scope.__scummwebPlayerDelay(120), 80);
  assert.equal(scope.__scummwebPlayerVolume, 0.3);
  controls.setSettings({ speed: 2 });
  assert.equal(controls.read().speed, 2);
  assert.equal(scope.__scummwebPlayerMillis(300), 450);
  assert.equal(scope.__scummwebPlayerDelay(120), 60);
  controls.setSettings({ speed: 3 });
  assert.equal(controls.read().speed, 2, "speeds above the supported maximum are clamped");
  controls.setMenuOpen(true);
  assert.equal(scope.__scummwebPlayerVolume, 0);
  controls.setSettings({ speed: 0.5, volume: 45 });
  assert.equal(scope.__scummwebPlayerMillis(400), 500);
  assert.equal(scope.__scummwebPlayerDelay(120), 240);
  controls.setMenuOpen(false);
  assert.equal(scope.__scummwebPlayerVolume, 0.45);
  assert.equal(controls.read().volume, 45);
  assert.equal(controls.read().speed, 0.5);
});

test("each launch starts at full volume and normal speed despite older browser settings", () => {
  const { scope, storage, controls } = createPlayer();
  const legacySettings = JSON.stringify({ volume: 25, speed: 0.5 });
  const key = "scummweb.player-controls.v1";
  storage.set(key, legacySettings);
  controls.setSettings({ volume: 45, speed: 1.5 });

  const nextLaunch = { localStorage: scope.localStorage };
  installPlayerControls(nextLaunch);
  assert.equal(nextLaunch.scummwebPlayerControls.read().volume, 100);
  assert.equal(nextLaunch.scummwebPlayerControls.read().speed, 1);
  assert.equal(nextLaunch.__scummwebPlayerVolume, 1);
  assert.equal(nextLaunch.__scummwebPlayerDelay(120), 120);
  assert.equal(storage.get(key), legacySettings);
});

test("Escape opens the shared drawer and is consumed before it reaches SDL", () => {
  const { scope } = createPlayer();
  const listeners = new Map();
  scope.addEventListener = (type, callback, capture) => {
    assert.equal(capture, true);
    listeners.set(type, callback);
  };
  let requests = 0;
  installPlayerControls(scope, () => requests++);

  function press(type, overrides = {}) {
    let intercepted = 0;
    listeners.get(type)({
      type, key: "Escape", isTrusted: true,
      preventDefault: () => intercepted++,
      stopImmediatePropagation: () => intercepted++,
      ...overrides,
    });
    return intercepted;
  }

  assert.equal(press("keydown"), 0);
  scope.__scummwebReadyState = { state: "ready" };
  assert.equal(press("keydown", { isTrusted: false }), 0);
  assert.equal(press("keydown", { shiftKey: true }), 0);
  assert.equal(press("keydown"), 2);
  assert.equal(press("keydown", { repeat: true }), 2);
  assert.equal(press("keyup"), 2);
  assert.equal(requests, 1);
});

test("native load-menu requests hold the engine before opening the requested drawer page", () => {
  const { scope, controls } = createPlayer();
  assert.equal(scope.__scummwebRequestPlayerMenu, undefined, "standalone controls keep the native dialog");
  scope.addEventListener = () => {};
  const pages = [];
  installPlayerControls(scope, (page) => {
    assert.equal(scope.__scummwebAgentFrameBoundary(true, 99, 0, true, true), -1);
    assert.equal(scope.__scummwebPlayerVolume, 0);
    pages.push(page);
  });
  assert.equal(scope.__scummwebRequestPlayerMenu("load"), true);
  assert.equal(scope.__scummwebPlayerMenuOpen(), true);
  scope.scummwebPlayerControls.setMenuOpen(false);
  assert.equal(scope.__scummwebPlayerMenuOpen(), false);
  assert.equal(scope.__scummwebAgentFrameBoundary(true, 99, 0, true, true), 0);
  scope.__scummwebRequestPlayerMenu("untrusted-page");
  assert.deepEqual(pages, ["load", "menu"]);
});

test("a dispatched timeout releases the operation only after a fresh native boundary", async () => {
  const { scope, timers, controls } = createPlayer();
  const boundary = (frame) => scope.__scummwebAgentFrameBoundary(frame, 9, 0, true, true);
  scope.__scummwebPublishPlayerSaves([{ slot: 1, name: "game.001", writable: true }], [1]);
  boundary(true);
  controls.setMenuOpen(true);
  const old = controls.run("load", 1);
  assert.equal(boundary(false), 10);
  timers.values().next().value();
  assert.match((await old).error, /did not respond/);
  assert.match(controls.run("load", 1).error, /Another save or load/);
  assert.equal(boundary(false), -1);

  controls.setMenuOpen(false);
  assert.equal(boundary(true), 0);
  controls.setMenuOpen(true);
  const retry = controls.run("load", 1);
  scope.__scummwebAgentSaveResult("stale result before retry dispatch");
  assert.equal(boundary(false), 10);
  scope.__scummwebAgentSaveResult(null);
  assert.deepEqual(await retry, { slot: 1 });
});
