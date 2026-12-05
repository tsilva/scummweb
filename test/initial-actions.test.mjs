import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { initialActionState, initialActionsScript, prepareInitialActions } from "../app/home-shell/initial-actions.mjs";
import { captureFilesystem, restoreSaveGroups } from "../app/save-backups/filesystem.mjs";
import { encodeAutosave } from "../web-shell/rotating-autosaves.mjs";
import { connectionKey } from "../app/dropbox/client.mjs";
import { cloudSavePrefix } from "../app/dropbox/local-cache.mjs";

const game = { target: "sky", engineId: "sky", gameId: "sky", playHref: "/beneath-a-steel-sky/play",
  infoHref: "/launcher/notices/sky.txt" };
const catalog = { key: "catalog:sky", game };
const descriptor = () => initialActionState("sky:sky:full", catalog, [catalog], "runtime-test");

function fixture(t, state = descriptor()) {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  function node() {
    return { textContent: "", hidden: false, attributes: {}, classList: { add() {}, toggle() {} },
      remove() { this.removed = true; },
      getAttribute(key) { return this.attributes[key] ?? this[key] ?? null; },
      setAttribute(key, value) { this.attributes[key] = value; },
      removeAttribute(key) { delete this.attributes[key]; if (key === "href") delete this.href; } };
  }
  const primary = node(), restart = node(), browse = node(), license = node(), options = [];
  const importHelp = state.unavailable ? node() : undefined;
  const chooser = { ...node(), querySelector: () => ({ append: option => options.push(option) }) };
  const container = { dataset: { initialActions: JSON.stringify(state), entryPoint: "game_detail" },
    parentElement: { querySelector: () => ({ innerHTML: "server controls", nextElementSibling: {} }) },
    querySelector: selector => ({ ".launch-button": primary, ".start-fresh-button": restart,
      ".browse-games-button": browse, ".hero-import-help": importHelp,
      ".hero-license": license, ".hero-version-control": chooser })[selector] };
  const priorWindow = globalThis.window, priorDocument = globalThis.document;
  t.after(() => {
    if (priorWindow === undefined) delete globalThis.window; else globalThis.window = priorWindow;
    if (priorDocument === undefined) delete globalThis.document; else globalThis.document = priorDocument;
  });
  globalThis.window = { localStorage: storage, location: { origin: "https://example.test" } };
  globalThis.document = { createElement: node };
  return { values, storage, container, primary, restart, browse, license, chooser, options, importHelp };
}

test("first-paint catalog actions use the validated browser index, including slot zero", t => {
  const f = fixture(t);
  prepareInitialActions(f.container, (identity, storage, namespace) => {
    assert.equal(identity.target, "sky"); assert.equal(storage, f.storage); assert.equal(namespace, "");
    return { slot: 0 };
  });
  assert.equal(f.container.dataset.prepared, "true");
  assert.equal(f.primary.textContent, "Continue");
  assert.equal(f.primary.href, "/beneath-a-steel-sky/play?launch_from=game_detail#continue");
  assert.equal(f.restart.hidden, false);
  assert.equal(f.browse.hidden, true);
  assert.equal(f.license.href, "https://example.test/launcher/notices/sky.txt");
});

test("no indexed save shows Play immediately with no restart link", t => {
  const f = fixture(t);
  prepareInitialActions(f.container, () => null);
  assert.equal(f.container.dataset.prepared, "true");
  assert.equal(f.primary.textContent, "Play");
  assert.equal(f.restart.hidden, true);
  assert.equal(f.browse.hidden, false);
  assert.equal(f.browse.href, "#library");
  assert.equal(f.chooser.attributes["data-reserved"], "true");
  assert.equal(f.chooser.attributes["aria-hidden"], "true");
  assert.equal(f.chooser.innerHTML, "");
});

test("first-paint Continue stays available online with an intact local save", t => {
  const f = fixture(t);
  f.values.set(cloudSavePrefix + "catalog:sky", JSON.stringify({ hash: "cloud", needsRestore: true }));
  f.values.set(connectionKey, JSON.stringify({ enabled: true, accountId: "test-account" }));
  window.navigator = { onLine: true };
  prepareInitialActions(f.container, () => ({ slot: 1 }));
  assert.equal(f.primary.textContent, "Continue");
  assert.match(f.primary.href, /#continue$/);
  assert.equal(f.primary.attributes["aria-busy"], undefined);
});

test("first-paint launch controls wait only for a known cloud-only save of the selected edition", t => {
  const f = fixture(t);
  f.values.set(connectionKey, JSON.stringify({ enabled: true, accountId: "test-account" }));
  f.values.set(cloudSavePrefix + "catalog:queen", JSON.stringify({ hash: "unrelated", needsRestore: true }));
  window.navigator = { onLine: true };
  prepareInitialActions(f.container, () => null);
  assert.equal(f.primary.textContent, "Play");
  f.values.set(cloudSavePrefix + "catalog:sky", JSON.stringify({ hash: "cloud", needsRestore: true }));
  prepareInitialActions(f.container, () => null);
  assert.equal(f.primary.textContent, "Syncing saves…");
  assert.equal(f.primary.attributes["aria-busy"], "true");
  assert.equal(f.primary.href, undefined);
  assert.equal(f.restart.href, undefined);
});

test("first-paint launch controls allow the local save when Dropbox is offline", t => {
  const offline = fixture(t);
  offline.values.set(connectionKey, JSON.stringify({ enabled: true, accountId: "test-account" }));
  window.navigator = { onLine: false };
  prepareInitialActions(offline.container, () => ({ slot: 1 }));
  assert.equal(offline.primary.textContent, "Continue");
  assert.match(offline.primary.href, /#continue$/);
});

test("blocked browser storage still shows the included game's Play action", t => {
  const f = fixture(t);
  Object.defineProperty(window, "localStorage", {
    get() { throw new DOMException("Storage access denied", "SecurityError"); },
  });
  prepareInitialActions(f.container, () => assert.fail("cannot read saves without storage"));
  assert.equal(f.container.dataset.prepared, "true");
  assert.equal(f.primary.href, "/beneath-a-steel-sky/play?launch_from=game_detail");
  assert.equal(f.primary.textContent, "Play");
});

test("first-paint actions reserve the license row for editions without a safe readme link", t => {
  const f = fixture(t);
  for (const infoHref of [undefined, "javascript:alert(1)"]) {
    f.container.dataset.initialActions = JSON.stringify({ ...descriptor(), infoHref });
    f.license.href = "/launcher/notices/sky.txt";
    prepareInitialActions(f.container, () => null);
    assert.equal(f.container.dataset.prepared, "true");
    assert.equal(f.license.hidden, false);
    assert.equal(f.license.href, undefined);
    assert.equal(f.license.attributes["data-reserved"], "true");
    assert.equal(f.license.attributes["aria-hidden"], "true");
  }
  f.container.dataset.initialActions = JSON.stringify(descriptor());
  prepareInitialActions(f.container, () => null);
  assert.equal(f.license.attributes["data-reserved"], undefined);
  assert.equal(f.license.attributes["aria-hidden"], undefined);
  assert.equal(f.license.href, "https://example.test/launcher/notices/sky.txt");
});

test("remembered imports use their own cached identity and wait for access validation before clicks", t => {
  const f = fixture(t);
  const imported = { key: "source:floppy", source: { id: "floppy" }, label: "DOS · Floppy",
    game: { ...game, saveVersionId: "floppy" } };
  const cached = initialActionState("sky:sky:full", imported, [catalog, imported], "runtime-test");
  f.values.set("scummweb.version:sky:sky:full", imported.key);
  f.values.set("scummweb.hero-actions.v1:sky:sky:full", JSON.stringify(cached));
  const namespace = "version-" + "a".repeat(64);
  f.values.set("scummweb.save-namespace.v1:floppy", namespace);
  f.primary.href = game.playHref;
  prepareInitialActions(f.container, (identity, storage, selectedNamespace) => {
    assert.equal(identity.saveVersionId, "floppy"); assert.equal(selectedNamespace, namespace);
    return { slot: 2 };
  });
  assert.equal(f.primary.textContent, "Continue");
  assert.equal(f.primary.href, undefined, "the provisional import cannot launch the catalog fallback");
  assert.equal(f.primary.attributes["aria-disabled"], "true");
  assert.equal(f.restart.removed, true);
  assert.equal(f.browse.removed, true);
  assert.equal(f.options.length, 2);
  assert.equal(f.options[1].selected, true);
  assert.equal(f.chooser.attributes["data-reserved"], undefined);
  assert.equal(f.chooser.attributes["aria-hidden"], undefined);
});

test("first paint keeps the chooser when the catalog copy stays selected", t => {
  const f = fixture(t);
  const imported = { key: "source:floppy", label: "DOS · Floppy" };
  const cached = { ...descriptor(), versions: [{ key: catalog.key, label: "DOS · CD" }, imported] };
  f.values.set("scummweb.hero-actions.v1:sky:sky:full", JSON.stringify(cached));
  prepareInitialActions(f.container, () => ({ slot: 0 }));
  assert.equal(f.primary.textContent, "Continue");
  assert.equal(f.restart.removed, true);
  assert.equal(f.browse.removed, true);
  assert.equal(f.options.length, 2);
  assert.equal(f.options[0].selected, true);
  assert.equal(f.license.href, "https://example.test/launcher/notices/sky.txt");
});

test("first paint uses included controls and keeps cached editions while an import is checked", t => {
  const f = fixture(t);
  const imported = { key: "source:floppy", label: "DOS · Floppy" };
  f.container.dataset.included = "true";
  f.values.set("scummweb.version:sky:sky:full", imported.key);
  prepareInitialActions(f.container, () => null);
  assert.equal(f.primary.textContent, "Play");
  assert.equal(f.primary.href, "/beneath-a-steel-sky/play?launch_from=game_detail&edition=included");
  assert.equal(f.browse.hidden, false);

  const cached = { ...descriptor(), version: imported.key, source: true,
    game: { ...game, saveVersionId: "floppy" }, versions: [{ key: catalog.key, label: "DOS · CD" }, imported] };
  f.values.set("scummweb.hero-actions.v1:sky:sky:full", JSON.stringify(cached));
  prepareInitialActions(f.container, (identity, storage, namespace) => {
    assert.equal(identity.saveVersionId, undefined);
    assert.equal(namespace, "");
    return { slot: 1 };
  });
  assert.equal(f.primary.textContent, "Continue");
  assert.equal(f.primary.href, "/beneath-a-steel-sky/play?launch_from=game_detail&edition=included#continue");
  assert.equal(f.options.length, 2);
  assert.equal(f.options[0].selected, true);
  assert.equal(f.values.get("scummweb.version:sky:sky:full"), imported.key);
});

test("first-paint import instructions follow the selected copy's availability", t => {
  const f = fixture(t, { ...descriptor(), unavailable: true });
  prepareInitialActions(f.container, () => null);
  assert.equal(f.primary.textContent, "Game not included");
  assert.equal(f.importHelp.hidden, false);

  const imported = { ...descriptor(), version: "source:floppy", source: true, access: true };
  f.values.set("scummweb.version:sky:sky:full", imported.version);
  f.values.set("scummweb.hero-actions.v1:sky:sky:full", JSON.stringify(imported));
  prepareInitialActions(f.container, () => null);
  assert.equal(f.primary.textContent, "Allow file access");
  assert.equal(f.importHelp.hidden, true);
});

test("unknown or stale remembered editions never expose the catalog's Continue state", t => {
  const f = fixture(t);
  const version = "source:floppy";
  f.values.set("scummweb.version:sky:sky:full", version);
  for (const cache of [null, { ...descriptor(), version, runtimeVersion: "old-runtime" },
    { ...descriptor(), version, schema: 1 }]) {
    f.values.set("scummweb.hero-actions.v1:sky:sky:full", JSON.stringify(cache));
    prepareInitialActions(f.container, () => assert.fail("must not inspect the wrong copy's saves"));
    assert.equal(f.container.dataset.prepared, undefined);
  }
});

test("a removed preference can immediately use its last verified catalog fallback", t => {
  const f = fixture(t);
  const remembered = "source:removed";
  f.values.set("scummweb.version:sky:sky:full", remembered);
  f.values.set("scummweb.hero-actions.v1:sky:sky:full", JSON.stringify({ ...descriptor(), preference: remembered }));
  prepareInitialActions(f.container, () => ({ slot: 1 }));
  assert.equal(f.primary.textContent, "Continue");
  assert.equal(f.container.dataset.prepared, "true");
});

test("legacy links to another game never show the featured game's cached action", t => {
  const f = fixture(t);
  window.location.hash = "#slide=source%3Acustom";
  prepareInitialActions(f.container, () => assert.fail("must restore the selected game first"));
  assert.equal(f.container.dataset.prepared, undefined);
});

test("changed native identity in an unrecognized import requires reconciliation", t => {
  const f = fixture(t);
  const cached = { ...descriptor(), version: "source:unknown", source: true,
    game: { target: "unknown", saveVersionId: "unknown" }, nativeIdentity: ["lure", "lure", ""] };
  f.values.set("scummweb.version:sky:sky:full", cached.version);
  f.values.set("scummweb.hero-actions.v1:sky:sky:full", JSON.stringify(cached));
  prepareInitialActions(f.container, () => ({ slot: 1, engineId: "agi", gameId: "mickey" }));
  assert.equal(f.container.dataset.prepared, undefined);
});

test("the standalone head script recognizes autosaves and respects a pending save lock", async t => {
  const f = fixture(t);
  const checkpoint = encodeAutosave({
    target: "sky", engineId: "sky", gameId: "sky", extra: "", slot: 1, savedAt: 25,
    files: [{ name: "SKY-VM.001", data: Uint8Array.of(1, 2, 3) }],
  });
  restoreSaveGroups(f.storage, [{
    edition: "catalog-sky", matches: () => false,
    files: [{ path: ".scummweb-autosave.1", data: new TextEncoder().encode(checkpoint), modifiedAt: 25 }],
  }], captureFilesystem(f.storage).revision, "[scummvm]\n");
  f.storage.setItem("scummweb.continue.v1:catalog:sky",
    JSON.stringify({ schemaVersion: 1, target: "sky", engineId: "sky", gameId: "sky", supported: true, saves: [] }));
  f.container.isConnected = true;
  let pending = [{ name: "scummweb-saves:edition:catalog-sky", mode: "exclusive" }];
  window.navigator = { locks: { query: async () => ({ pending }) } };
  let checkAgain;
  let onMutation, disconnected = false;
  runInNewContext(initialActionsScript, {
    window, URL, URLSearchParams, atob, DataView, Uint8Array, TextDecoder,
    setTimeout(callback) { checkAgain = callback; },
    document: { querySelector: () => f.container, documentElement: { getAttribute: () => "supported" }, addEventListener() {} },
    MutationObserver: class {
      constructor(callback) { onMutation = callback; }
      observe() {} disconnect() { disconnected = true; }
    },
  });
  onMutation();
  assert.equal(f.primary.textContent, "Continue");
  assert.match(f.primary.href, /#continue$/);
  assert.equal(f.container.dataset.prepared, "true");
  assert.equal(disconnected, true);
  await new Promise(setImmediate);
  assert.equal(f.primary.textContent, "Updating…");
  assert.equal(f.primary.href, undefined);
  pending = [];
  await checkAgain();
  assert.equal(f.primary.textContent, "Continue");
  assert.match(f.primary.attributes.href, /#continue$/);
});

test("first-paint launch and restart no longer carry the retired URL flag", t => {
  const f = fixture(t);
  window.location = new URL("https://example.test/beneath-a-steel-sky?dropbox=true");
  prepareInitialActions(f.container, () => ({ slot: 1 }));
  assert.equal(f.primary.href, "/beneath-a-steel-sky/play?launch_from=game_detail#continue");
  assert.equal(f.restart.href, "/beneath-a-steel-sky/play?launch_from=game_detail");
});
