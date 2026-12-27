import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import swc from "next/dist/build/swc/index.js";
import * as heroOrder from "../app/home-shell/hero-order.mjs";
import * as heroSaveOrder from "../app/dropbox/hero-save-order.mjs";
import * as selection from "../app/home-shell/hero-selection.mjs";
import * as versions from "../app/game-versions.mjs";
import * as playSources from "../app/game-play-source.mjs";
import { libraryItems } from "../app/home-shell/library-items.mjs";
import * as seo from "../lib/seo.mjs";
import * as initialActions from "../app/home-shell/initial-actions.mjs";
import * as libraryRemoval from "../app/home-shell/library-removal.mjs";
import * as telemetry from "../app/game-player/telemetry.mjs";
import { checkGameSource } from "../app/game-sources.mjs";
import { createSourceCheckQueue } from "../app/home-shell/source-check-queue.mjs";

await swc.loadBindings();
async function component(file, imports, globals = {}) {
  const url = new URL(`../app/home-shell/${file}.js`, import.meta.url);
  const { code } = await swc.transform(await readFile(url, "utf8"), {
    filename: url.pathname, swcrc: false, configFile: false, module: { type: "commonjs" },
    jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
  });
  const module = { exports: {} };
  runInNewContext(code, {
    ...globals, module, exports: module.exports, URL,
    require(name) {
      if (name === "react/jsx-runtime") return createRequire(url)(name);
      if (name === "react-dom") return imports[name] ?? { flushSync: (fn) => fn() };
      if (name === "./hero-order.mjs") return heroOrder;
      if (name === "../dropbox/hero-save-order.mjs") return heroSaveOrder;
      if (name === "./initial-actions.mjs") return initialActions;
      if (name === "./library-removal.mjs") return imports[name] ?? libraryRemoval;
      if (name === "../game-player/telemetry.mjs") return telemetry;
      if (name === "./artwork-delivery") return imports[name] ?? { useArtworkDelivery: () => undefined };
      return imports[name] ?? {};
    },
  });
  return module.exports.default;
}

const sky = { target: "sky", gameId: "sky", engineId: "sky", href: "/beneath-a-steel-sky", displayTitle: "Beneath a Steel Sky" };
const queen = { target: "queen", gameId: "queen", engineId: "queen", href: "/flight-of-the-amazon-queen", displayTitle: "Flight of the Amazon Queen" };

async function library({ hidden, storageBlocked = false, mixed = false, handle, onPlayArchive } = {}) {
  const catalog = [sky, queen];
  const imported = { source: { id: "custom", name: "My game.zip", kind: "zip" }, status: "available", game: { displayTitle: "My game" } };
  if (mixed) {
    imported.source.target = sky.target;
    imported.source.archiveFiles = [["distinct-edition.dat", 123, 456]];
  }
  if (handle) imported.source.handle = handle;
  const hooks = [], effects = [], listeners = new Map(), history = [];
  const values = new Map([["save-file", "original save bytes"]]);
  if (hidden !== undefined) values.set("scummweb.hidden-catalog-versions.v1", hidden);
  const storage = { removeItem(key) {
    if (storageBlocked) throw new Error("Storage blocked");
    values.delete(key);
  } };
  const persistentSources = new Map([[imported.source.id, imported.source]]);
  const failures = {};
  let heldPathname;
  const window = {
    location: new URL("https://example.test/"),
    history: { pushState(data, title, href) { history.push(href); window.location = new URL(href, window.location); } },
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: (name) => listeners.delete(name),
  };
  let cursor = 0;
  function state(initial) {
    const index = cursor++;
    if (!(index in hooks)) hooks[index] = typeof initial === "function" ? initial() : initial;
    return [hooks[index], (next) => { hooks[index] = typeof next === "function" ? next(hooks[index]) : next; }];
  }
  function Hero() {}
  function View() {}
  const SourceLibrary = await component("source-library", {
    react: { useState: state, useRef: (current) => state({ current })[0], useMemo: (fn) => fn(), useEffect: (fn) => effects.push(fn) },
    "next/navigation": { usePathname: () => heldPathname ?? window.location.pathname, useRouter: () => ({ push() { assert.fail("selection must not fetch a Next.js route"); } }) },
    "../game-player/activity.mjs": { sourceActivityVersion: () => "fixture" },
    "../game-player/immersive-mode.mjs": { exitImmersiveMode() {} },
    "../game-player/useLaunchFeedback": { LaunchFeedbackProvider: "launch-feedback" },
    "../game-presentation": { getImportedGamePresentation: () => imported.game, getGamePresentation: (game) => game },
    "../game-sources.mjs": {
      isLocalArchiveSource: () => true,
      checkGameSource,
      // This harness starts with the saved library already in the component.
      readGameSources: () => new Promise(() => {}),
      removeGameSources: async (ids) => {
        if (failures.remove) throw new Error("Removal failed");
        for (const id of ids) persistentSources.delete(id);
      },
      saveGameSources: async (sources) => {
        if (failures.save) throw new Error("Restore failed");
        for (const source of sources) persistentSources.set(source.id, source);
      },
    },
    "../local-game-selection.mjs": { selectGameArchive() {} },
    "./source-check-queue.mjs": { createSourceCheckQueue },
    "./library-removal.mjs": {
      ...libraryRemoval,
      restoreIncludedCatalog: () => libraryRemoval.restoreIncludedCatalog(storage),
    },
    "../game-versions.mjs": versions,
    "./hero-selection.mjs": selection,
    "./home-hero": Hero,
    "./library-view": View,
    "./game-navigation": { GameNavigationContext: "provider" },
    "./artwork-delivery": { ArtworkDelivery: "artwork-provider" },
  }, { window, document: { addEventListener() {}, removeEventListener() {} } });
  // Preserve an already-restored imported source in the mounted library.
  hooks[1] = [imported];
  hooks[2] = { ...playSources, getRecognizedGames: () => catalog, libraryItems };
  hooks[3] = false;
  function render() {
    cursor = 0;
    const tree = SourceLibrary({ catalog, featuredGame: sky, isHomePage: true, onPlayArchive }).props.children;
    const children = tree.props.children.props.children.filter(Boolean);
    return {
      select: tree.props.value,
      hero: children.find((child) => child.type === Hero),
      view: children.at(-1).props.children.find((child) => child.type === View),
    };
  }
  render();
  const cleanup = effects[0]();
  effects[2](); // Clear the retired bundled-game hiding preference on mount.
  const stopChecks = handle ? effects[3]() : undefined;
  return { render, history, cleanup, listeners, persistentSources, values, failures,
    stopChecks,
    holdPathname(pathname) { heldPathname = pathname; },
    restore(href) { window.location = new URL(href, window.location); listeners.get("popstate")(); return render(); },
  };
}

test("a delayed imported launch keeps waiting for the same read until it responds or the user exits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const exit of [false, true]) {
    const read = Promise.withResolvers();
    const delayed = Promise.withResolvers();
    const signal = new AbortController();
    const launches = [];
    let reads = 0;
    const app = await library({ mixed: true,
      onPlayArchive(game, resume) { launches.push({ id: game.saveVersionId, resume }); return true; },
      handle: {
        queryPermission: async () => "granted",
        getFile: () => { reads++; return read.promise; },
      },
    });
    t.after(app.stopChecks);
    const importedVersion = () => app.render().view.props.items
      .find(({ game }) => game.target === sky.target).versions.find(({ source }) => source);
    const launch = importedVersion().action.onContinue({ signal: signal.signal, onDelay: delayed.resolve });
    await Promise.resolve();
    t.mock.timers.tick(12_000);
    assert.match(await delayed.promise, /taking longer to respond/);
    assert.equal(importedVersion().action.disabled, true);
    assert.equal(app.render().hero.props.notice, null);
    assert.deepEqual(launches, []);
    if (exit) {
      signal.abort();
      assert.equal(await launch, false);
    }
    read.resolve(new File(["fixture"], "My game.zip"));
    assert.equal(await launch, !exit);
    await new Promise(setImmediate);
    assert.equal(reads, 1);
    assert.equal(importedVersion().action.disabled, false);
    assert.deepEqual(launches, exit ? [] : [{ id: "custom", resume: true }]);
  }
});

test("a delayed Continue that loses its archive reports an error to the loading screen", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const read = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const errors = [];
  const app = await library({ mixed: true,
    onPlayArchive() { assert.fail("A missing file cannot open the player"); },
    handle: {
      queryPermission: async () => "granted",
      getFile: () => read.promise,
    },
  });
  t.after(app.stopChecks);
  const importedVersion = () => app.render().view.props.items
    .find(({ game }) => game.target === sky.target).versions.find(({ source }) => source);
  const launch = importedVersion().action.onContinue({
    onDelay: delayed.resolve,
    onError: (message) => errors.push(message),
  });
  await Promise.resolve();
  t.mock.timers.tick(12_000);
  await delayed.promise;
  read.reject(new DOMException("The file was removed", "NotFoundError"));
  assert.equal(await launch, false);
  assert.deepEqual(errors, ["Could not open the game file. Locate the file to reconnect it."]);
  assert.equal(importedVersion().locate, true);
  assert.equal(app.render().hero.props.notice, null);
  assert.deepEqual(app.history, []);
});

test("Continue reports both file checks timing out on the loading screen", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const delayed = Promise.withResolvers();
  const errors = [];
  let reads = 0;
  const app = await library({ mixed: true,
    onPlayArchive() { assert.fail("A pending file cannot open the player"); },
    handle: {
      queryPermission: async () => "granted",
      getFile: () => { reads++; return new Promise(() => {}); },
    },
  });
  t.after(app.stopChecks);
  const importedVersion = app.render().view.props.items
    .find(({ game }) => game.target === sky.target).versions.find(({ source }) => source);
  const launch = importedVersion.action.onContinue({
    onDelay: delayed.resolve,
    onError: (message) => errors.push(message),
  });
  await Promise.resolve();
  t.mock.timers.tick(12_000);
  await delayed.promise;
  t.mock.timers.tick(3000);
  await new Promise(setImmediate);
  t.mock.timers.tick(12_000);
  assert.equal(await launch, false);
  assert.equal(reads, 2);
  assert.deepEqual(errors, ["The game file did not respond. Exit and try again, or locate the file to reconnect it."]);
  assert.equal(app.render().hero.props.notice, null);
  assert.deepEqual(app.history, []);
});

test("library removal and Undo preserve the original imported reference and saved data", async () => {
  const app = await library();
  const view = app.render().view.props;
  const imported = view.items.find((item) => item.versions.some(({ source }) => source));
  const original = app.persistentSources.get("custom");
  assert.equal(await view.onRemove(imported, imported.versions), true);
  let next = app.render().view.props;
  assert.equal(app.persistentSources.has("custom"), false);
  assert.equal(next.items.some((item) => item.key === imported.key), false);
  assert.equal(next.removal.title, "My game");
  assert.equal(await next.onUndo(), true);
  next = app.render().view.props;
  assert.equal(app.persistentSources.get("custom"), original);
  assert.equal(next.items.find((item) => item.key === imported.key).versions[0].source.id, "custom");
  assert.equal(next.removal, undefined);
  assert.equal(app.values.get("save-file"), "original save bytes");
});

test("bundled removal is rejected without hiding games or creating Undo records", async () => {
  const app = await library();
  for (const target of ["sky", "queen"]) {
    const view = app.render().view.props;
    const item = view.items.find(({ game }) => game.target === target);
    assert.equal(await view.onRemove(item, item.versions), false);
  }
  const view = app.render().view.props;
  assert.equal(view.items.length, 3);
  assert.equal(view.removal, undefined);
  assert.equal(app.values.get("save-file"), "original save bytes");
});

test("previously hidden bundled games return automatically, even with malformed or blocked storage", async () => {
  for (const hidden of ['["catalog:sky", "catalog:queen"]', '{broken']) {
    for (const storageBlocked of [false, true]) {
      const app = await library({ hidden, storageBlocked });
      const view = app.render().view.props;
      assert.equal(view.items.length, 3);
      assert.equal(view.notice, null);
      assert.equal(view.removal, undefined);
      if (!storageBlocked) assert.equal(app.values.has("scummweb.hidden-catalog-versions.v1"), false);
      assert.equal(app.persistentSources.has("custom"), true);
      assert.equal(app.values.get("save-file"), "original save bytes");
    }
  }
});

test("failed removal keeps the card; failed Undo retains its recovery record", async () => {
  const app = await library();
  let view = app.render().view.props;
  const item = view.items.find((item) => item.versions.some(({ source }) => source));
  app.failures.remove = true;
  assert.equal(await view.onRemove(item, item.versions), undefined);
  view = app.render().view.props;
  assert.equal(view.items.some(({ key }) => key === item.key), true);
  assert.equal(view.removal, undefined);
  assert.match(view.notice.message, /Removal failed/);
  app.failures.remove = false;
  await view.onRemove(item, item.versions);
  app.failures.save = true;
  await app.render().view.props.onUndo();
  view = app.render().view.props;
  assert.equal(view.removal.title, "My game");
  assert.match(view.notice.message, /Restore failed/);
  app.failures.save = false;
  assert.equal(await view.onUndo(), true);
});

test("removing every removable game preserves the bundled library and hero", async () => {
  const app = await library();
  for (const item of app.render().view.props.items) {
    await app.render().view.props.onRemove(item, item.versions);
  }
  const next = app.render();
  assert.equal(next.view.props.items.length, 2);
  assert.ok(next.hero);
  assert.equal(await next.view.props.onUndo(), true);
  assert.equal(app.render().view.props.items.length, 3);
});

test("bulk removal from a mixed card retains the bundled version and Undo restores the import", async () => {
  const app = await library({ mixed: true, storageBlocked: true });
  let view = app.render().view.props;
  const item = view.items.find(({ game }) => game.target === "sky");
  assert.equal(item.versions.length, 2);
  assert.equal(await view.onRemove(item, item.versions), true);
  view = app.render().view.props;
  assert.equal(app.persistentSources.has("custom"), false);
  assert.equal(view.items.find(({ game }) => game.target === "sky").versions.length, 1);
  assert.equal(await view.onUndo(), true);
  view = app.render().view.props;
  assert.equal(app.persistentSources.has("custom"), true);
  assert.equal(view.items.find(({ game }) => game.target === "sky").versions.length, 2);
  assert.equal(app.values.get("save-file"), "original save bytes");
});

function elements(tree) {
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...[tree.props?.children].flat(Infinity).flatMap(elements)];
}

test("Manage library exposes removal only on cards with imports", async () => {
  const Card = await component("library-edit-card", {
    react: { useRef: (current) => ({ current }), useEffect() {} },
  });
  const bundled = { key: "catalog:sky" };
  const imported = { key: "source:custom", source: { id: "custom" } };
  for (const variants of [[bundled], [imported], [bundled, imported]]) {
    for (const editing of [false, true]) {
      const tree = Card({ item: { title: "Sky", versions: variants }, editing });
      assert.equal(elements(tree).filter(({ type }) => type === "button").length,
        editing && variants.includes(imported) ? 1 : 0);
    }
  }
});

test("mixed version chooser protects included entries and closes after the last import is removed", async () => {
  const Chooser = await component("library-version-removal", {
    react: { useRef: (current) => ({ current }), useState: (initial) => [initial, () => {}], useEffect() {} },
    "lucide-react": { Trash2: "trash-icon", X: "close-icon" },
  });
  const bundled = { key: "catalog:sky", label: "Bundled CD" };
  const imported = { key: "source:custom", label: "Imported floppy", source: { id: "custom", name: "sky.zip" } };
  let removed;
  let closed = false;
  const item = { title: "Sky", versions: [bundled, imported] };
  const tree = Chooser({
    item,
    onRemove: async (_, versions) => { removed = versions; return true; },
    onClose: () => { closed = true; },
  });
  const buttons = elements(tree).filter(({ type }) => type === "button");
  assert.equal(buttons.length, 2, "only Close and the imported version's trash button are offered");
  assert.equal(buttons.some(({ props }) => props["aria-label"] === "Remove Bundled CD"), false);
  const remove = buttons.find(({ props }) => props["aria-label"] === "Remove Imported floppy");
  assert.equal(remove.props.title, "Remove Imported floppy");
  assert.equal(remove.props.children.type, "trash-icon");
  await remove.props.onClick({ currentTarget: {} });
  assert.deepEqual(Array.from(removed), [imported]);
  assert.equal(closed, true);
});

test("version chooser stays open after a failed removal or while another import remains", async () => {
  const stateChanges = [];
  const Chooser = await component("library-version-removal", {
    react: {
      useRef: (current) => ({ current }),
      useState: (initial) => [initial, (value) => stateChanges.push(value)],
      useEffect() {},
    },
    "lucide-react": { Trash2: "trash-icon", X: "close-icon" },
  }, { requestAnimationFrame: (callback) => callback() });
  const first = { key: "source:cd", label: "CD", source: { name: "cd.zip" } };
  const second = { key: "source:dvd", label: "DVD", source: { name: "dvd.zip" } };
  for (const success of [true, false]) {
    stateChanges.length = 0;
    let focused = false;
    const tree = Chooser({
      item: { title: "Myst", versions: success ? [first, second] : [first] },
      onRemove: async () => success,
      onClose: () => assert.fail("the chooser should stay open"),
    });
    const remove = elements(tree).find(({ props }) => props["aria-label"] === "Remove CD");
    await remove.props.onClick({ currentTarget: { focus: () => { focused = true; } } });
    assert.equal(stateChanges.includes(first.key), success, "animate a successfully removed row");
    assert.equal(focused, !success, "restore focus so the failed removal can be retried");
  }
});

test("game navigation updates the mounted library and restores Back/Forward selections", async () => {
  const app = await library();
  assert.equal(app.render().select(queen), true);
  let view = app.render();
  assert.equal(view.hero.props.featuredGame, queen);
  assert.equal(view.hero.props.isHomePage, false);
  assert.equal(view.view.props.selectedKey, versions.getGameFamilyKey(queen));
  assert.ok(view.view.props.items.some(({ key }) => key === "source:custom"), "imports survive selection");
  assert.equal(view.select(queen), true);
  assert.deepEqual(app.history, [queen.href], "reselecting does not add duplicate history entries");
  view = app.restore("/");
  assert.equal(view.hero.props.isHomePage, true);
  assert.equal(view.view.props.selectedKey, null);
  view = app.restore(queen.href);
  assert.equal(view.hero.props.featuredGame, queen);
  assert.equal(view.select({ href: "/compatibility" }), false, "unrelated routes use normal navigation");
  app.cleanup();
  assert.equal(app.listeners.size, 0);
});

test("same-page imported selections update immediately and clear when history returns home", async () => {
  const app = await library();
  const imported = app.render().view.props.items.find(({ key }) => key === "source:custom");
  assert.equal(app.render().select(imported.game), true);
  assert.equal(app.render().view.props.selectedKey, "source:custom");
  assert.deepEqual(app.history, ["/#slide=source%3Acustom"]);
  assert.equal(app.restore("/").view.props.selectedKey, null);
  assert.equal(app.restore("/#slide=source%3Acustom").view.props.selectedKey, "source:custom");
  app.cleanup();
});

test("canonical card selections update the hero while Next pathname is still pending", async () => {
  const app = await library();
  app.holdPathname("/");
  app.render().select(queen);
  const view = app.render();
  assert.equal(view.hero.props.featuredGame, queen, "the library uses the destination before Next commits the transition");
  assert.equal(view.hero.props.isHomePage, false);
  assert.equal(view.hero.props.selection, versions.getGameFamilyKey(queen));
  assert.equal(view.view.props.selectedKey, versions.getGameFamilyKey(queen));
  app.cleanup();
});

test("selection links cancel route fetching only when the current library handles the game", async () => {
  let select = () => true, prevented = false;
  const warmed = [];
  const Link = await component("game-selection-link", {
    react: { useRef: (current) => ({ current }), useEffect() {} },
    "next/link": "a",
    "./hero-selection.mjs": selection,
    "./game-navigation": { useGameNavigation: () => select },
    "./hero-preload.mjs": { preloadSelectedHero: (game) => warmed.push(game) },
  }, { window: { scrollTo() {} } });
  const event = { preventDefault() { prevented = true; } };
  let link = Link({ game: queen, children: "Queen" });
  assert.equal(link.props.href, queen.href, "native and new-tab links retain the canonical route");
  assert.equal(link.props.prefetch, false);
  assert.equal(warmed.length, 0, "rendering the library does not preload every hero");
  for (const handler of ["onPointerEnter", "onFocus", "onPointerDown"]) {
    link.props[handler]({});
    assert.equal(warmed.at(-1), queen, `${handler} warms the matching hero before navigation`);
  }
  link.props.onNavigate(event);
  assert.equal(warmed.length, 4, "navigation warms the hero even without a preceding pointer or focus event");
  assert.equal(prevented, true);
  select = null;
  prevented = false;
  link = Link({ game: queen });
  assert.equal(link.props.prefetch, false, "off-library cards wait for deliberate navigation");
  link.props.onNavigate(event);
  assert.equal(prevented, false, "links outside a library retain Next.js navigation");
});

test("card exit, cancelled touch, blur and unmount release speculative hero work", async () => {
  const cleanups = [], warmed = [], released = [], forwarded = [];
  const Link = await component("game-selection-link", {
    react: { useRef: (current) => ({ current }), useEffect: (effect) => cleanups.push(effect()) },
    "next/link": "a",
    "./hero-selection.mjs": selection,
    "./game-navigation": { useGameNavigation: () => () => true },
    "./hero-preload.mjs": { preloadSelectedHero(game, artwork, committed) {
      const claim = { game, committed };
      warmed.push(claim);
      return () => released.push(claim);
    } },
  }, { window: { scrollTo() {} } });
  const link = Link({ game: queen,
    onPointerLeave: () => forwarded.push("leave"), onBlur: () => forwarded.push("blur"),
    onPointerCancel: () => forwarded.push("cancel"),
  });
  link.props.onPointerEnter({});
  link.props.onPointerLeave({});
  link.props.onFocus({});
  link.props.onBlur({});
  link.props.onPointerDown({});
  link.props.onPointerCancel({});
  assert.deepEqual(released, warmed);
  assert.deepEqual(forwarded, ["leave", "blur", "cancel"]);
  assert.ok(warmed.every(({ committed }) => !committed));
  link.props.onNavigate({ preventDefault() {} });
  assert.equal(warmed.at(-1).committed, true, "navigation protects the image through scroll/blur");
  cleanups[0]();
  assert.equal(released.at(-1), warmed.at(-1), "unmount releases the link's current claim");
});

test("card navigation commits the selected hero before scrolling it into view", async () => {
  let pending, rendered;
  const events = [];
  const Link = await component("game-selection-link", {
    react: { useRef: (current) => ({ current }), useEffect() {} },
    "react-dom": { flushSync(fn) { fn(); rendered = pending; events.push("commit"); } },
    "next/link": "a",
    "./hero-selection.mjs": selection,
    "./game-navigation": { useGameNavigation: () => (game) => { pending = game; return true; } },
    "./hero-preload.mjs": { preloadSelectedHero() { events.push("preload"); } },
  }, { window: { scrollTo() { assert.equal(rendered, queen); events.push("scroll"); } } });
  Link({ game: queen }).props.onNavigate({ preventDefault() {} });
  assert.deepEqual(events, ["preload", "commit", "scroll"]);
});

test("a mounted hero resets to the requested game after automatic rotation or reselecting its route", async () => {
  const hooks = [], selections = [];
  let cursor = 0;
  const Hero = await component("home-hero", {
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in hooks)) hooks[index] = initial;
        return [hooks[index], (value) => { hooks[index] = value; }];
      },
      useEffect() {}, useLayoutEffect() {}, useRef: (current) => ({ current }),
    },
    "next/navigation": { useRouter: () => ({ push() { assert.fail("arrow must use local selection"); } }) },
    "lucide-react": { ChevronLeft: "left", ChevronRight: "right", Play: "play", Pause: "pause" },
    "../game-versions.mjs": versions,
    "./hero-selection.mjs": selection,
    "./hero-images.mjs": { getHeroPreloadImages: () => [] },
    "./game-navigation": { useGameNavigation: () => (game) => { selections.push(game); return true; } },
  }, { window: { scrollTo() {} } });
  const groups = libraryItems([queen, sky], []);
  function render(featuredGame, navigationId) {
    cursor = 0;
    return Hero({ groups, featuredGame, navigationId, isHomePage: false });
  }
  let hero = render(sky, 0);
  assert.equal(hero.props.controls.props.children[1].props.children[0].props.children.join(""), "1/2");
  hero.props.controls.props.children[2].props.onClick();
  assert.equal(selections[0].target, queen.target);
  hero = render(queen, 1);
  assert.equal(hero.props.featuredGame.target, queen.target);
  const rotation = hero.props.controls.props.children[3];
  assert.equal(rotation.props["aria-label"], "Resume slideshow");
  rotation.props.children[0].props.children[1].props.onAnimationEnd();
  assert.equal(render(queen, 1).props.featuredGame.target, sky.target, "automatic rotation remains local");
  assert.equal(render(queen, 2).props.featuredGame.target, queen.target, "reselecting restores the route's game without remounting");
});

test("mobile hero keeps its initial game through hydration and honors explicit selections", async () => {
  const groups = libraryItems([sky, queen], []);
  async function mount({ isHomePage = true, featuredGame = sky, selected = null } = {}) {
    const hooks = [], refs = [], effects = [];
    let cursor = 0, refCursor = 0;
    const Hero = await component("home-hero", {
      react: {
        useState(initial) {
          const index = cursor++;
          if (!(index in hooks)) hooks[index] = initial;
          return [hooks[index], (value) => { hooks[index] = value; }];
        },
        useEffect: (effect) => effects.push(effect),
        useLayoutEffect() {},
        useRef(current) { return refs[refCursor++] ??= { current }; },
      },
      "next/navigation": { useRouter: () => ({ push() { assert.fail("initial selection must not navigate"); } }) },
      "lucide-react": { ChevronLeft: "left", ChevronRight: "right", Play: "play", Pause: "pause" },
      "../game-versions.mjs": versions,
      "./hero-selection.mjs": selection,
      "./hero-images.mjs": { getHeroPreloadImages: () => [] },
      "./game-navigation": { useGameNavigation: () => null },
    }, {
      window: { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) },
    });
    function render() {
      cursor = 0; refCursor = 0;
      return Hero({ groups, featuredGame, isHomePage, selection: selected });
    }
    const initial = render();
    const cleanup = effects[0]();
    // Strict Mode replay must not change the initial selection either.
    cleanup(); effects[0]();
    return { initial, render, get result() { return render(); } };
  }
  const first = await mount();
  const firstId = first.result.props.featuredGame.target;
  assert.equal(first.initial.props.featuredGame.target, firstId, "hydration keeps the server-rendered game");
  assert.equal(first.result.props.controls, null);
  assert.equal(first.result.props.carouselProps, undefined);
  assert.equal(first.result.props.featuredGame.target, firstId, "restoring sources does not change the pick");
  const reloaded = await mount();
  assert.equal(reloaded.result.props.featuredGame.target, firstId);
  assert.equal((await mount({ isHomePage: false, featuredGame: queen })).result.props.featuredGame.target, queen.target);
  const queenId = groups.find(({ game }) => game.target === queen.target).key;
  assert.equal((await mount({ selected: queenId })).result.props.featuredGame.target, queen.target);
});

test("included launch controls stay available while the remembered copy and its save identity settle", async () => {
  const hooks = [], effects = [], remembered = new Map([[versions.getGameFamilyKey(sky), "source:floppy"]]);
  let cursor = 0;
  const Hero = await component("home-hero", {
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in hooks)) hooks[index] = initial;
        return [hooks[index], value => { hooks[index] = value; }];
      },
      useLayoutEffect: fn => effects.push(fn), useEffect: fn => effects.push(fn),
      useRef: current => ({ current }),
    },
    "next/navigation": { useRouter: () => ({}) },
    "lucide-react": { Play: "play", Pause: "pause" },
    "./hero-images.mjs": { getHeroPreloadImages: () => [] },
    "../game-versions.mjs": { ...versions,
      readChosenVersion: (group) => remembered.get(group),
      readPreferredGameVersion: (copies, group) => versions.chooseGameVersion(copies, remembered.get(group), "English"),
      rememberGameVersion: (group, key) => remembered.set(group, key),
    },
    "./game-navigation": { useGameNavigation: () => null },
  }, { navigator: { language: "en" } });
  const groupKey = versions.getGameFamilyKey(sky);
  const catalog = { key: "catalog:sky", game: { ...sky, playHref: "/beneath-a-steel-sky/play" } };
  const imported = { key: "source:floppy", source: { id: "floppy" },
    game: { ...sky, saveVersionId: "floppy" }, status: "available" };
  function render({ copies = [catalog], loadingSources = false, pendingSourceGroups = [] } = {}) {
    cursor = 0; effects.length = 0;
    const props = { groups: [{ key: groupKey, game: sky, versions: copies }], featuredGame: sky,
      loadingSources, pendingSourceGroups, isHomePage: false };
    const beforeLayout = Hero(props);
    effects[0]();
    cursor = 0;
    return { beforeLayout, settled: Hero(props) };
  }
  let view = render({ loadingSources: true });
  assert.equal(view.beforeLayout.props.includedEdition, true);
  assert.equal(view.settled.props.actionsReady, true);
  assert.equal(view.settled.props.includedEdition, true);
  assert.equal(remembered.get(groupKey), imported.key);
  view = render({ copies: [catalog, { ...imported, status: "checking" }], pendingSourceGroups: [groupKey] });
  assert.equal(view.settled.props.actionsReady, true);
  assert.equal(view.settled.props.includedEdition, true);
  assert.equal(view.settled.props.featuredGame.saveVersionId, undefined);
  view = render({ copies: [catalog, imported] });
  assert.equal(view.beforeLayout.props.actionsReady, false, "a changed copy list cannot expose the previous selection");
  assert.equal(view.settled.props.actionsReady, true);
  assert.equal(view.settled.props.includedEdition, false);
  assert.equal(view.settled.props.featuredGame.saveVersionId, "floppy");
  view = render({ copies: [catalog, imported], pendingSourceGroups: [versions.getGameFamilyKey(queen)] });
  assert.equal(view.settled.props.actionsReady, true, "unrelated source checks must not delay play");
  view.settled.props.onVersionChange(catalog.key);
  cursor = 0;
  const chosen = Hero({ groups: [{ key: groupKey, game: sky, versions: [catalog, imported] }], featuredGame: sky });
  assert.equal(chosen.props.actionsReady, true, "manual selection stays immediately usable");
  assert.equal(chosen.props.featuredGame.saveVersionId, undefined);
});

test("local game changes and history restoration keep metadata and structured data aligned", async () => {
  const values = new Map();
  const names = ["description", "og:title", "og:description", "og:url", "og:image", "og:image:alt", "twitter:title", "twitter:description", "twitter:image", "twitter:image:alt"];
  const document = {
    title: "",
    querySelector: () => ({ setAttribute: (_name, value) => values.set("canonical", value) }),
    head: { querySelectorAll: () => names.map((name) => ({
      getAttribute: () => name,
      setAttribute: (_attribute, value) => values.set(name, value),
    })) },
  };
  const Metadata = await component("browse-metadata", {
    react: { useEffect: (run) => run() }, "../../lib/seo.mjs": seo, "../seo-json-ld": "script",
  }, { document });
  const game = { ...sky, summary: "Explore a dystopian future.", year: "1994", genre: "Adventure" };
  const catalog = [game];
  for (const isHomePage of [true, false, true]) {
    const rendered = Metadata({ game, catalog, isHomePage });
    const expected = isHomePage ? seo.buildHomeMetadata() : seo.buildGameMetadata(game);
    assert.equal(document.title, expected.title);
    assert.equal(values.get("canonical"), expected.alternates.canonical);
    assert.equal(values.get("description"), expected.description);
    assert.equal(values.get("og:url"), expected.openGraph.url);
    assert.equal(values.get("twitter:image"), expected.twitter.images[0].url);
    assert.deepEqual(rendered.props.data, isHomePage ? seo.buildHomeStructuredData(catalog) : seo.buildGameStructuredData(game));
  }
});

test("ScummBench links are opt-in, update outside edit mode and disconnect independently", async () => {
  const values = new Map(), hooks = [], effects = [];
  const file = { name: "scummweb-library.json", requestPermission: async () => "granted" };
  let handle, projection, written, cursor, player, offline, retry;
  const sent = [];
  const Sync = await component("scummbench-sync", {
    react: {
      useState(value) {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = value;
        return [hooks[i], next => { hooks[i] = next; }];
      },
      useEffect(callback, deps) {
        const i = cursor++;
        if (!hooks[i] || deps.some((d, j) => d !== hooks[i][j])) effects.push(callback);
        hooks[i] = deps;
      },
    },
    "../scummbench-library.mjs": {
      catalogKey: "shared", selectionFile: file.name,
      newPlayerLink: () => ({ link: { port: 47833, token: "private" }, code: "once" }),
      playerLink: async value => value === undefined ? player : (player = value),
      sendSelection: async (link, selection, code) => {
        if (offline) throw Error("offline");
        sent.push([link.disconnect ? "disconnect" : selection.fingerprints.join(","), code]);
        return true;
      },
      scummbenchSelection: () => ({ fingerprints: [] }),
      savedLibrary: async () => projection,
      selectionHandle: async value => value === undefined ? handle : (handle = value),
      writeSelection: async (target, selection) => {
        assert.equal(target, file);
        written = [...selection.fingerprints];
      },
    },
  }, {
    document: { hidden: false },
    window: { addEventListener() {}, showSaveFilePicker: async () => file, setInterval(fn) { retry = fn; } },
    navigator: { locks: { request: async (_, action) => action() } },
    localStorage: {
      getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
  });
  const catalog = [];
  async function render(added, editing = true) {
    projection = { ids: added ? ["demo", "full"] : ["demo"], selection: { fingerprints: added ? ["hash"] : [] } };
    const items = added ? [{ versions: [{ source: { id: "private", fingerprint: "hash" } }] }] : [];
    cursor = 0;
    const tree = Sync({ catalog, items, editing });
    for (const effect of effects.splice(0)) effect();
    await new Promise(resolve => setImmediate(resolve));
    function find(node, label) {
      if (node?.type === "input" && node.props["aria-label"] === label) return node;
      if (node?.type === "button" && node.props.children === label) return node;
      for (const child of [].concat(node?.props?.children ?? [])) {
        const found = find(child, label);
        if (found) return found;
      }
    }
    return (label, text) => {
      const props = find(tree, label).props;
      assert.ok(!props.disabled);
      return text ? props.onChange({ target: { value: text } }) : props.onClick();
    };
  }
  await render(true);
  const click = await render(true);
  assert.equal(values.size, 0);
  assert.equal(written, undefined);
  await click("Connect ScummBench");
  assert.equal(values.get("shared"), '["demo","full"]');
  await click("Connect local player");
  assert.deepEqual(written, ["hash"]);
  await render(false, false);
  assert.deepEqual(written, []);
  assert.equal(values.get("shared"), '["demo"]');
  await render(true, false);
  assert.deepEqual(written, ["hash"]);
  await (await render(true))("Disconnect ScummBench");
  assert.equal(values.has("shared"), false);
  assert.deepEqual(written, ["hash"]);
  await (await render(true))("Disconnect local player");
  assert.deepEqual(written, []);
  assert.equal(handle, null);
  assert.equal(values.size, 0);
  assert.deepEqual(sent, []);

  (await render(true))("Local pairing code", "47833-" + "a".repeat(24));
  await (await render(true))("Pair local player");
  assert.deepEqual(sent, [["hash", "once"]]);
  assert.ok(![...values.values()].includes("private"));
  offline = true;
  await render(false, false);
  await render(false, false);
  assert.equal(sent.length, 1);
  retry();
  await render(false, false);
  offline = false;
  retry();
  await render(false, false);
  assert.deepEqual(sent.at(-1), ["", undefined]);
  await render(true, false);
  assert.deepEqual(sent.at(-1), ["hash", undefined]);
  offline = true;
  await (await render(true))("Disconnect paired player");
  assert.equal(player.disconnect, true);
  offline = false;
  await render(false, false);
  assert.deepEqual(sent.at(-1), ["disconnect", undefined]);
  assert.equal(player, null);
  assert.equal(values.size, 0);
  await render(true, false);
  assert.equal(sent.length, 4);

  (await render(true))("Local pairing code", "47833-" + "a".repeat(24));
  await (await render(true))("Pair local player");
  offline = true;
  await render(false, false);
  await (await render(false))("Forget offline link");
  assert.equal(player, null);
  assert.equal(values.size, 0);
  assert.equal(sent.length, 5);
});
