import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { useId } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import swc from "next/dist/build/swc/index.js";
import { getHeroImageProps } from "../app/home-shell/hero-images.mjs";
import { getArtworkPlaceholderStyle } from "../app/home-shell/artwork-image-props.mjs";
import * as heroOrder from "../app/home-shell/hero-order.mjs";
import * as heroSaveOrder from "../app/dropbox/hero-save-order.mjs";
import { chooseGameVersion, formatVersionLabel, getVersionMetadata, readChosenVersion, rememberGameVersion } from "../app/game-versions.mjs";
import * as initialActions from "../app/home-shell/initial-actions.mjs";
import * as browserPlayback from "../app/game-player/browser-playback.mjs";
import { getBundledLaunchTags } from "../app/game-player/launch-tags.mjs";
import { buildGameExitHref } from "../app/home-shell/hero-selection.mjs";
import { SAVE_LOADING_STATUS } from "../app/game-loading-status.mjs";

await swc.loadBindings();
let savedIdentity = null;
let blockedTarget = null;
let checkingTarget = null;
let cloudSaveTarget = null;
const saveHooks = { useState: () => [savedIdentity, () => {}], useEffect() {} };
let stateIndex = 0, preferredVersion = null, heroMedia = null, preloadCalls = 0;
let heroImageProps = {};
const imagePreloads = [];
const staticHooks = {
  useState(value) {
    const index = stateIndex++;
    return [[value, heroMedia, preferredVersion][index] ?? value, () => {}];
  },
  useRef: (value) => ({ current: value }), useEffect() {}, useLayoutEffect() {},
};

async function loadComponent(path, imports = {}, hooks = saveHooks, globals = {}, exportName = "default") {
  const url = new URL(path, import.meta.url);
  const nativeRequire = createRequire(url);
  const { code } = await swc.transform(await readFile(url, "utf8"), {
    filename: url.pathname, swcrc: false, configFile: false,
    module: { type: "commonjs" },
    jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
  });
  const compiled = { exports: {} };
  runInNewContext(code, {
    ...globals,
    module: compiled, exports: compiled.exports,
    require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime" || name === "lucide-react") return nativeRequire(name);
      if (name === "./initial-actions.mjs") return imports[name] || initialActions;
      if (name.endsWith("/useLaunchFeedback")) return imports[name] || (() => () => {});
      if (name.endsWith("/use-cloud-save")) return imports[name] || ((game) => game.target === cloudSaveTarget);
      if (name.endsWith("/use-save-launch-block")) return useSaveLaunchBlock;
      if (name.endsWith("/use-featured-save-check")) return (game, enabled) => enabled && game.target === checkingTarget;
      if (name === "./game-loading-status.mjs") return { SAVE_LOADING_STATUS };
      return imports[name] || {};
    },
  });
  return compiled.exports[exportName];
}

const useBrowserSave = (game) => savedIdentity === undefined ? undefined
  : savedIdentity === (game.saveVersionId || game.target) ? 0 : null;
const useSaveLaunchBlock = (game, enabled) => enabled && game.target === blockedTarget;
const LaunchButton = await loadComponent("../app/launch-button.js", {
  "next/navigation": { useRouter: () => ({ push() {} }) },
  "./game-player/immersive-mode.mjs": { beginGameLaunch: () => false },
  "./use-browser-save": useBrowserSave, "./browser-saves.mjs": { cancelBrowserSaveQueries() {} },
});
const SharedHeroScene = await loadComponent("../app/game-player/GameHeroScene.js", {
  "../asset-paths": { getVersionedSiteAssetPath: (path) => path },
  "../game-versions.mjs": { formatVersionLabel, getVersionMetadata },
  "../home-shell/artwork-delivery": { useArtworkDelivery: () => undefined },
  "../home-shell/decorative-image": () => null,
  "../home-shell/hero-images.mjs": { getHeroImageProps: () => heroImageProps },
  "../home-shell/shared": { getHeroImageStyle: () => undefined },
  "./launch-tags.mjs": { getBundledLaunchTags },
});
let storageCheckState = "unsupported";
const storageGateImports = {
  "./browser-playback.mjs": browserPlayback,
  "./browser-save-storage.mjs": {},
};
const storageGateHooks = { useSyncExternalStore: () => storageCheckState };
const SaveStorageNotice = await loadComponent("../app/game-player/GameStorageGate.js",
  storageGateImports, storageGateHooks, {}, "SaveStorageNotice");
const GameStorageGate = await loadComponent("../app/game-player/GameStorageGate.js", storageGateImports, storageGateHooks);
const UnsupportedPlayButton = await loadComponent("../app/game-player/UnsupportedPlayButton.js", {
  "./GameStorageGate": { SaveStorageNotice },
}, { useId });
const HeroStage = await loadComponent("../app/home-shell/hero-stage.js", {
  "../../lib/privacy-consent/controls": { HeroPrivacyControls: () => null },
  "../game-player/GameHeroScene": SharedHeroScene,
  "../game-player/UnsupportedPlayButton": UnsupportedPlayButton,
  "./artwork-delivery": { useArtworkDelivery: () => undefined },
  "react-dom": { preload: (url, options) => imagePreloads.push({ url, ...options }) },
  "../game-versions.mjs": { formatVersionLabel, getVersionMetadata },
  "./initial-actions.mjs": { initialActionsMarkup: "" },
  "../launch-button": LaunchButton,
  "./decorative-image": () => null,
  "./shell-icon": () => null,
  "./game-screenshots": () => null,
  "./hero-images.mjs": { getHeroImageProps: () => heroImageProps },
  "./shared": { getDialogLinkProps: () => ({}) },
}, staticHooks);
const HomeHero = await loadComponent("../app/home-shell/home-hero.js", {
  "./artwork-delivery": { useArtworkDelivery: () => undefined },
  "./game-navigation": { useGameNavigation: () => null },
  "next/navigation": { useRouter: () => ({ push() {} }) },
  "./hero-stage": HeroStage,
  "./hero-order.mjs": heroOrder,
  "../dropbox/hero-save-order.mjs": heroSaveOrder,
  "./hero-images.mjs": { getHeroPreloadImages: () => { preloadCalls += 1; return []; } },
  "../game-versions.mjs": { getGameFamilyKey: (game) => game.target, chooseGameVersion, readChosenVersion, rememberGameVersion },
}, staticHooks);
const game = { target: "sky", displayTitle: "Beneath a Steel Sky", playHref: "/beneath-a-steel-sky/play" };

function slideFor(versions, launchPending = false, options = {}) {
  stateIndex = 0;
  return HomeHero({ featuredGame: game, groups: [{ key: game.target, title: game.displayTitle,
    game, dialogId: "game-test", versions }], launchPending, ...options });
}

const unsupportedActionsStart = '<div class="hero-actions playback-unsupported">';

test("the featured launch waits for a cloud-only save and keeps a local Continue available", () => {
  checkingTarget = "sky";
  cloudSaveTarget = "sky";
  try {
    const waiting = renderToStaticMarkup(LaunchButton({ game, prepareSaves: true }));
    assert.match(waiting, /<button[^>]+disabled=""[^>]+aria-busy="true">Syncing saves…<\/button>/);
    assert.match(waiting, /aria-disabled="true">Start from beginning/);
    assert.doesNotMatch(waiting, /#continue/);
    const anotherGame = { target: "queen", playHref: "/queen/play" };
    assert.match(renderToStaticMarkup(LaunchButton({ game: anotherGame, prepareSaves: true })), /href="\/queen\/play">Play<\/a>/);
    savedIdentity = "sky";
    assert.match(renderToStaticMarkup(LaunchButton({ game, prepareSaves: true })), /#continue">Continue<\/a>/);
    savedIdentity = null;
    checkingTarget = null;
    assert.match(renderToStaticMarkup(LaunchButton({ game, prepareSaves: true })), /#continue">Continue<\/a>/);
  } finally { checkingTarget = null; savedIdentity = null; cloudSaveTarget = null; }
});

test("the first-paint probe enables playback only with the required browser features", () => {
  function playbackState(overrides) {
    let state = "unsupported";
    runInNewContext(browserPlayback.browserPlaybackScript, {
      fetch() {},
      document: {
        createElement: () => ({ getContext: () => ({}) }),
        documentElement: { setAttribute: (name, value) => { if (name === "data-playback") state = value; } },
      },
      ...overrides,
    });
    return state;
  }
  assert.equal(playbackState(), "supported");
  assert.equal(playbackState({ Array: { prototype: {} } }), "unsupported");
  assert.equal(playbackState({ WebAssembly: undefined }), "unsupported");
  assert.equal(playbackState({ BigInt64Array: undefined }), "unsupported");
  assert.equal(playbackState({ WebAssembly: { instantiate() {}, Global: class { value = 0; } } }), "unsupported");
});

test("the unsupported hero offers only disabled Play, a status, browsing, and its license", () => {
  const featuredGame = { ...game, infoHref: "/launcher/notices/sky.txt" };
  const versions = [{ key: "catalog:sky", game }, { key: "catalog:other", game }];
  const html = renderToStaticMarkup(HeroStage({ featuredGame, versions }));
  const actions = html.split(unsupportedActionsStart)[1]?.split("</div>")[0];
  assert.ok(actions);
  const button = actions.match(/<button[^>]*disabled="" aria-describedby="([^"]+)"[^>]*>Play<\/button>/);
  assert.ok(button);
  assert.ok(actions.includes(`<p class="playback-warning" id="${button[1]}" role="status">`));
  assert.match(actions, /Browser not supported\./);
  assert.match(actions, /href="#library">Browse Games<\/a>/);
  assert.match(actions, /href="\/launcher\/notices\/sky.txt">Readme \/ License<\/a>/);
  assert.doesNotMatch(actions, /<select|Update your browser|\/play["?]/i);
});

test("direct play waits for verified write access and offers an actionable storage failure", () => {
  try {
    const render = () => renderToStaticMarkup(GameStorageGate({ children: "Player mounted", returnHref: "/sky" }));
    storageCheckState = "checking";
    assert.match(render(), /Checking save storage/);
    assert.doesNotMatch(render(), /Player mounted/);
    storageCheckState = "blocked";
    assert.match(render(), /Allow site storage or use another browser/);
    assert.match(render(), /Check again/);
    assert.match(render(), /href="\/sky"/);
    storageCheckState = "full";
    assert.match(render(), /Free up space on your device/);
    storageCheckState = "ready";
    assert.equal(render(), "Player mounted");
  } finally { storageCheckState = "unsupported"; }
});

test("game routes render the game's copy and start with rotation paused", () => {
  savedIdentity = null;
  const versions = [{ key: "catalog:sky", game }];
  const slide = slideFor(versions, false, { isHomePage: false, groups: [
    { key: game.target, game, versions },
    { key: "queen", game: { ...game, target: "queen" }, versions },
  ] });
  assert.equal(slide.props.isHomePage, false);
  assert.equal(slide.props.isInitialSlide, true);
  const html = renderToStaticMarkup(slide);
  assert.match(html, /Resume slideshow/);
  assert.match(html, /Beneath a Steel Sky/);
  assert.doesNotMatch(html, /More Info|Back to library|aria-haspopup="dialog"/);
});

test("homepage keeps the selected game's title before hydration and launch", () => {
  const html = renderToStaticMarkup(slideFor([{ key: "catalog:sky", game }], false, { isHomePage: true }));
  assert.match(html, /class="game-hero-title"><span class="hero-title-text">Beneath a Steel Sky<\/span>/);
  assert.doesNotMatch(html, /hero-desktop-copy|hero-mobile-copy/);
});

test("raw play-route metadata preserves the hero's normalized edition and copy", () => {
  const raw = { ...game, path: "sky", year: "1994", platform: "pc",
    title: "Beneath a Steel Sky (v0.0372 CD/DOS)", summary: "Escape Union City." };
  const normalized = { ...raw, ...getVersionMetadata(raw) };
  const coreCopy = (value) => renderToStaticMarkup(SharedHeroScene({ game: value }))
    .match(/<h1[\s\S]*?<\/p>/)[0];
  assert.equal(coreCopy(raw), coreCopy(normalized));
  assert.match(coreCopy(raw), /DOS · CD/);
  assert.doesNotMatch(coreCopy(raw), /title="pc"/);
});

test("slideshow preloads wait until the viewport is known to be desktop", () => {
  const versions = [{ key: "catalog:sky", game }];
  preloadCalls = 0;
  try {
    slideFor(versions);
    heroMedia = { matches: true };
    slideFor(versions);
    assert.equal(preloadCalls, 0);
    heroMedia = { matches: false };
    slideFor(versions);
    assert.equal(preloadCalls, 1);
  } finally {
    heroMedia = null;
  }
});

test("the initial AVIF hero preloads the same responsive source used by the picture", () => {
  heroImageProps = { avifSrcSet: "/hero-640.avif 640w, /hero.avif 1600w", sizes: "100vw" };
  try {
    HeroStage({ featuredGame: game });
    HeroStage({ featuredGame: game, isInitialSlide: false });
    assert.deepEqual(imagePreloads, [{
      url: "/hero-640.avif", as: "image", type: "image/avif", fetchPriority: "high",
      imageSrcSet: heroImageProps.avifSrcSet, imageSizes: heroImageProps.sizes,
    }]);
  } finally {
    heroImageProps = {};
    imagePreloads.length = 0;
  }
});

test("the license row stays present without an active link when an edition has no readme", () => {
  const included = renderToStaticMarkup(HeroStage({ featuredGame: { ...game, infoHref: "/launcher/notices/sky.txt" } }));
  assert.match(included, /<a class="hero-license" href="\/launcher\/notices\/sky.txt">Readme \/ License<\/a>/);
  const imported = renderToStaticMarkup(HeroStage({ featuredGame: game }));
  assert.match(imported, /<a class="hero-license" data-reserved="true" aria-hidden="true">Readme \/ License<\/a>/);
});

test("catalog slideshow offers Continue with the resume URL after a player save", () => {
  preferredVersion = { group: game.target, key: "catalog:sky", versionKeys: JSON.stringify([["catalog:sky", null]]) };
  const slide = slideFor([{ key: "catalog:sky", game }]);
  preferredVersion = null;
  savedIdentity = "sky";
  const html = renderToStaticMarkup(slide);
  assert.match(html, /href="\/beneath-a-steel-sky\/play\?launch_from=hero#continue">Continue<\/a>/);
  assert.match(html, />Start from beginning<\/a>/);
  assert.doesNotMatch(html.split(unsupportedActionsStart)[0], /browse-games-button/);
  savedIdentity = null;
  const fresh = renderToStaticMarkup(slide);
  assert.match(fresh, /href="\/beneath-a-steel-sky\/play\?launch_from=hero">Play<\/a>/);
  assert.doesNotMatch(fresh, /href="[^"?]+\?launch_from=hero#continue"|Start from beginning/);
  assert.match(fresh, /class="secondary-button browse-games-button" href="#library">Browse Games<\/a>/);
});

test("imported slideshow shares save-aware actions and never reuses another version's save", () => {
  const clicks = [];
  const version = { key: "source:zip", source: { id: "zip" }, game: { ...game, saveVersionId: "source:zip" },
    action: { onClick: () => clicks.push("fresh"), onContinue: () => clicks.push("continue") } };
  const slide = slideFor([version]);
  assert.equal(slide.props.sourceVersion, version);
  savedIdentity = version.key;
  assert.match(renderToStaticMarkup(slide), />Continue<\/button>/);
  const view = LaunchButton({ version });
  const [continueAction, restartAction] = view.props.children;
  continueAction.props.onClick();
  restartAction.props.onClick();
  assert.deepEqual(clicks, ["continue", "fresh"]);
  savedIdentity = "source:other";
  const fresh = renderToStaticMarkup(slide);
  assert.match(fresh, />Play<\/button>/);
  assert.doesNotMatch(fresh, />Continue|Start from beginning/);
  assert.match(fresh, /href="#library">Browse Games<\/a>/);
});

test("file reconnection takes precedence over Continue in the slideshow", () => {
  const version = { key: "source:zip", source: { id: "zip" }, game: { ...game, saveVersionId: "source:zip" },
    action: { needsAccess: true, onClick() {}, onContinue() {} } };
  savedIdentity = version.key;
  const html = renderToStaticMarkup(slideFor([version]));
  assert.match(html, />Allow file access<\/button>/);
  assert.match(html, /aria-describedby="hero-file-access-help"/);
  assert.equal((html.match(/id="hero-file-access-help"/g) || []).length, 1);
  assert.match(html, /Allow access in the browser prompt/);
  assert.doesNotMatch(html, />Continue|Start from beginning/);
  assert.match(html, /href="#library">Browse Games<\/a>/);
  version.action.needsAccess = false;
  version.locate = true;
  version.locateLabel = "Locate ZIP";
  assert.match(renderToStaticMarkup(slideFor([version])), />Locate ZIP<\/button>/);
});

test("multiple versions expose an inline chooser and launch the selected catalog edition", () => {
  savedIdentity = "sky";
  preferredVersion = { group: game.target, key: "catalog:sky" };
  const slide = slideFor([{ key: "catalog:sky", game }, { key: "source:zip", game, source: { id: "zip" } }]);
  assert.equal(slide.props.sourceVersion, undefined);
  const html = renderToStaticMarkup(slide);
  assert.match(html, /<select/);
  assert.match(html, /class="hero-edition" title="Included version">Included version/);
  assert.doesNotMatch(html, /class="hero-edition" (?:data-reserved|aria-hidden)/);
  assert.doesNotMatch(html, /class="hero-version-control" data-reserved/);
  assert.match(html, />Continue<\/a>/);
  assert.doesNotMatch(html.split(unsupportedActionsStart)[0], /start-fresh-button|browse-games-button/);
  savedIdentity = null;
  const fresh = renderToStaticMarkup(slide);
  assert.match(fresh, />Play<\/a>/);
  assert.match(fresh, /<select/);
  assert.doesNotMatch(fresh.split(unsupportedActionsStart)[0], /start-fresh-button|browse-games-button/);
  assert.doesNotMatch(html, /aria-haspopup="dialog"/);
  preferredVersion = null;
});

test("one version shows an edition badge with an empty, non-focusable chooser slot", () => {
  const label = "DOS · CD · v0.0372";
  const html = renderToStaticMarkup(slideFor([{ key: "catalog:sky",
    game: { ...game, platform: "DOS", media: "CD", revision: "v0.0372" }, label }]));
  assert.match(html, /<li class="hero-edition" title="DOS · CD">DOS · CD<\/li>/);
  assert.match(html, /<div class="hero-version-control" data-reserved="true" aria-hidden="true"><\/div>/);
  assert.doesNotMatch(html, /<select|hero-version-value/);
});

test("restoring an imported edition keeps the category and revision-free badge stable", () => {
  const included = { key: "catalog:sky", label: "DOS · CD · v0.0372",
    game: { ...game, genre: "Cyberpunk adventure", platform: "DOS", media: "CD", revision: "v0.0372" } };
  const imported = { key: "source:zip", source: { id: "zip" }, status: "available", label: "DOS · CD · v0.0368",
    game: { ...included.game, genre: "Adventure", revision: "v0.0368" }, action: { onClick() {} } };
  const options = { isHomePage: false, groups: [{ key: game.target, game: included.game,
    versions: [included, imported] }] };
  for (const key of [null, imported.key]) {
    preferredVersion = key ? { group: game.target, key,
      versionKeys: JSON.stringify([[included.key, null], [imported.key, imported.status]]) } : null;
    const html = renderToStaticMarkup(slideFor([included], false, key ? options : {
      ...options, groups: [{ ...options.groups[0], versions: [included] }],
    }));
    assert.match(html, /<li>Cyberpunk adventure<\/li>/);
    assert.match(html, /<li class="hero-edition" title="DOS · CD">DOS · CD<\/li>/);
    assert.doesNotMatch(html, /hero-edition[^>]*(?:data-reserved|aria-hidden)/);
    if (key) assert.match(html, /<option value="source:zip" selected="">DOS · CD · v0.0368/);
  }
  preferredVersion = null;
});

test("a chosen imported edition stays mounted while its file check reports a delay", () => {
  const included = { key: "catalog:sky", game };
  const imported = { key: "source:zip", source: { id: "zip" }, game, status: "unchecked", action: { onClick() {} } };
  preferredVersion = { group: game.target, key: imported.key,
    versionIds: JSON.stringify([included.key, imported.key]),
    versionKeys: JSON.stringify([[included.key, null], [imported.key, imported.status]]) };
  try {
    const delayed = { ...imported, status: "delayed" };
    const slide = slideFor([included, delayed], false, { isHomePage: false });
    assert.equal(slide.props.sourceVersion, delayed);
    assert.equal(slide.props.includedEdition, false);
    assert.equal(slide.props.actionsReady, true);
  } finally {
    preferredVersion = null;
  }
});

test("hero stays actionable while unrelated sources and version preferences restore", () => {
  const versions = [{ key: "catalog:sky", game }];
  savedIdentity = "sky";
  preferredVersion = { group: game.target, key: "catalog:sky", versionKeys: JSON.stringify([["catalog:sky", null]]) };
  assert.equal(slideFor(versions, false, { loadingSources: true }).props.actionsReady, true);
  preferredVersion.waitingForPreferredSource = true;
  const waiting = slideFor(versions, false, { loadingSources: true });
  assert.equal(waiting.props.actionsReady, true);
  assert.equal(waiting.props.includedEdition, true);
  assert.match(renderToStaticMarkup(waiting), /href="\/beneath-a-steel-sky\/play\?launch_from=hero&amp;edition=included#continue">Continue<\/a>/);
  assert.match(renderToStaticMarkup(waiting), />Start from beginning<\/a>/);
  savedIdentity = null;
  assert.match(renderToStaticMarkup(waiting), /edition=included">Play<\/a>/);
  assert.match(renderToStaticMarkup(waiting), /href="#library">Browse Games<\/a>/);
  preferredVersion.cachedVersions = [{ key: "source:floppy", label: "DOS · Floppy", status: "checking" }];
  const multiple = renderToStaticMarkup(slideFor(versions, false, { loadingSources: true }));
  assert.match(multiple, /<select[^>]+aria-label="Game version"/);
  assert.match(multiple, /<option value="catalog:sky" selected="">/);
  assert.match(multiple, /<option value="source:floppy" disabled="">DOS · Floppy<\/option>/);
  blockedTarget = "sky";
  assert.match(renderToStaticMarkup(waiting), /aria-busy="true" aria-label="Updating saved games">Updating…<\/button>/);
  assert.doesNotMatch(renderToStaticMarkup(waiting), /edition=included/);
  blockedTarget = null;
  assert.equal(slideFor(versions).props.actionsReady, true);
  preferredVersion = null;
  savedIdentity = "sky";
  assert.match(renderToStaticMarkup(slideFor(versions, true)), />Continue<\/a>/);
  savedIdentity = undefined;
  const checking = renderToStaticMarkup(slideFor(versions));
  assert.match(checking, />Play<\/a>/);
  assert.doesNotMatch(checking, /Syncing saves|launch-button-pending/);
  savedIdentity = "sky";
  const restored = [...versions, { key: "source:other", game, source: { id: "other" }, status: "checking" }];
  const choosing = renderToStaticMarkup(slideFor(restored));
  assert.match(choosing, /<select/);
  assert.match(choosing, />Continue<\/a>/);
});

test("client navigation restores a newly mounted provisional hero before paint", async () => {
  const commits = [], prepared = [];
  const ref = { current: null };
  const Stage = await loadComponent("../app/home-shell/hero-stage.js", {
    "./initial-actions.mjs": { prepareInitialActions: (container) => prepared.push(container) },
    "./artwork-delivery": { useArtworkDelivery: () => undefined },
    "./hero-images.mjs": { getHeroImageProps: () => ({}) },
  }, { useRef: () => ref, useLayoutEffect: (effect) => commits.push(effect) });
  const first = { dataset: { prepared: "true" } };
  Stage({ featuredGame: game, actionsReady: false, initialActions: { group: "sky" } });
  ref.current = first;
  commits.shift()();
  assert.deepEqual(prepared, [], "honor the already prepared first-paint controls");
  const next = { dataset: {} };
  Stage({ featuredGame: { ...game, target: "lure" }, actionsReady: false, initialActions: { group: "lure" } });
  ref.current = next;
  commits.shift()();
  assert.deepEqual(prepared, [next]);
});

test("imports offer Play during save reconciliation and retain access/reconnection actions", () => {
  savedIdentity = undefined;
  const version = { key: "source:zip", game, action: { onClick() {}, onContinue() {} } };
  assert.match(renderToStaticMarkup(LaunchButton({ version })), />Play<\/button>/);
  version.action.needsAccess = true;
  assert.match(renderToStaticMarkup(LaunchButton({ version })), />Allow file access<\/button>/);
  assert.match(renderToStaticMarkup(LaunchButton({ game: { ...game, importRequired: true } })), />Game not included/);
});

test("blocked save storage disables launch until Continue can read the saved game", () => {
  savedIdentity = "sky";
  const catalog = { game };
  const version = { game, action: { onClick() {}, onContinue() {} } };
  blockedTarget = game.target;
  try {
    const included = renderToStaticMarkup(LaunchButton(catalog));
    const imported = renderToStaticMarkup(LaunchButton({ version }));
    for (const html of [included, imported]) {
      assert.match(html, /launch-button-pending[^>]*disabled="" aria-busy="true"[^>]*>Updating…<\/button>/);
      assert.doesNotMatch(html, /href="[^"]*\/play|>Continue</);
    }
    assert.match(included, /start-fresh-button" aria-disabled="true"/);
    assert.match(imported, /start-fresh-button" disabled=""/);
    assert.match(renderToStaticMarkup(LaunchButton({ game: { ...game, target: "queen" } })), />Play<\/a>/);
  } finally {
    blockedTarget = null;
  }
  assert.match(renderToStaticMarkup(LaunchButton(catalog)), /href="[^"]*#continue">Continue<\/a>/);
  assert.match(renderToStaticMarkup(LaunchButton({ version })), />Continue<\/button>/);
});

test("save hook reads cached slots synchronously with a hydration-safe Play fallback", async () => {
  const slots = new Map([["sky", 0], ["version-b", 2]]);
  let subscription, serverSnapshot;
  const hook = await loadComponent("../app/use-browser-save.js", {
    "./asset-paths": { scummvmAssetVersion: "test" },
    "./browser-saves.mjs": {
      getCachedBrowserSave: (identity) => slots.get(identity.saveVersionId || identity.target) ?? null,
      subscribeBrowserSaves: () => { throw new Error("render must not start a native query"); },
    },
  }, {
    useCallback: (fn) => fn,
    useSyncExternalStore: (subscribe, snapshot, server) => {
      subscription = subscribe; serverSnapshot = server; return snapshot();
    },
  });
  assert.equal(hook(game), 0, "slot zero must be available on the first client snapshot");
  assert.equal(serverSnapshot(), null, "server and initial hydration HTML use Play");
  assert.equal(hook({ ...game, saveVersionId: "version-b" }), 2);
  assert.equal(hook({ ...game, saveVersionId: "version-c" }), null);
  assert.equal(hook(game, false), null);
  assert.equal(typeof subscription(() => {}), "function");
});


test("a Dropbox-only catalog save offers Continue without a local slot", async () => {
  const CatalogLaunch = await loadComponent("../app/launch-button.js", {
    "next/navigation": { useRouter: () => ({ push() {} }) },
    "./use-browser-save": () => null,
    "./dropbox/use-cloud-save": () => true,
  });
  const markup = renderToStaticMarkup(CatalogLaunch({ game }));
  assert.match(markup, /href="[^"]+#continue">Continue<\/a>/);
  assert.match(markup, /Start from beginning/);
});

test("catalog launches keep the document and request mobile fullscreen within the gesture", async () => {
  const calls = [];
  let mobile = false;
  const CatalogLaunch = await loadComponent("../app/launch-button.js", {
    "./game-player/useLaunchFeedback": () => () => { calls.push("loading screen"); },
    "./use-browser-save": () => 0,
    "./browser-saves.mjs": { cancelBrowserSaveQueries() { calls.push("cancel saves"); } },
    "next/navigation": { useRouter: () => ({ push(href) { calls.push(href); } }) },
    "./game-player/immersive-mode.mjs": { beginGameLaunch() { if (mobile) calls.push("fullscreen"); return mobile; } },
  });
  const links = CatalogLaunch({ game, entryPoint: "hero" }).props.children;
  for (mobile of [false, true]) {
    for (const link of links.filter(Boolean)) {
      calls.length = 0;
      link.props.onClick({ button: 0, currentTarget: { getAttribute: () => link.props.href },
        preventDefault() { calls.push("prevent navigation"); } });
      assert.deepEqual(calls, ["prevent navigation", "loading screen", "cancel saves",
        ...(mobile ? ["fullscreen"] : []), link.props.href]);
    }
  }
  calls.length = 0;
  links[0].props.onClick({ button: 0, ctrlKey: true });
  assert.deepEqual(calls, []);
});

test("source file-access and locate actions do not request fullscreen", async () => {
  const calls = [];
  const SourceActions = await loadComponent("../app/launch-button.js", {
    "next/navigation": { useRouter: () => ({}) },
    "./use-browser-save": () => null,
    "./browser-saves.mjs": { cancelBrowserSaveQueries() {} },
    "./game-player/immersive-mode.mjs": { beginGameLaunch() { calls.push("fullscreen"); } },
  });
  for (const status of [{}, { locate: true }, { needsAccess: true }]) {
    calls.length = 0;
    const component = SourceActions({ version: { game, locate: status.locate,
      action: { needsAccess: status.needsAccess, onClick() { calls.push("action"); } } } });
    component.props.children[0].props.onClick();
    assert.deepEqual(calls, status.locate || status.needsAccess ? ["action"] : ["fullscreen", "action"]);
  }
});


test("source launch feedback appears before preparation and reports a failed launch", async () => {
  const calls = [];
  const SourceActions = await loadComponent("../app/launch-button.js", {
    "next/navigation": { useRouter: () => ({}) },
    "./use-browser-save": () => null,
    "./browser-saves.mjs": { cancelBrowserSaveQueries() {} },
    "./game-player/useLaunchFeedback": () => (value) => {
      assert.equal(value, game);
      calls.push("loading screen");
      return { onError(message) { calls.push(message); } };
    },
    "./game-player/immersive-mode.mjs": { beginGameLaunch() { calls.push("fullscreen"); } },
  });
  for (const navigated of [true, false]) {
    calls.length = 0;
    const pending = Promise.withResolvers();
    const component = SourceActions({ version: { game, action: { onClick() { calls.push("prepare"); return pending.promise; } } } });
    component.props.children[0].props.onClick();
    assert.deepEqual(calls, ["loading screen", "fullscreen", "prepare"]);
    pending.resolve(navigated);
    await new Promise(setImmediate);
    assert.deepEqual(calls, navigated
      ? ["loading screen", "fullscreen", "prepare"]
      : ["loading screen", "fullscreen", "prepare", "Could not start this game. Select Exit game and try again."]);
  }
  for (const status of [{ locate: true }, { needsAccess: true }]) {
    calls.length = 0;
    const component = SourceActions({ version: { game, locate: status.locate,
      action: { needsAccess: status.needsAccess, onClick() { calls.push("access"); } } } });
    component.props.children[0].props.onClick();
    await new Promise(setImmediate);
    assert.deepEqual(calls, ["access"]);
  }
});

test("launch feedback commits synchronously and portals the existing boot screen outside the hero", async () => {
  let selected = null;
  const active = { current: null };
  const calls = [];
  const body = {};
  function BootOverlay() {}
  function ExitButton() {}
  const Feedback = await loadComponent("../app/game-player/useLaunchFeedback.js", {
    "./GameBootOverlay": BootOverlay,
    "./GameExitButton": ExitButton,
    "../home-shell/hero-selection.mjs": { buildGameExitHref },
    "../game-loading-status.mjs": { GAME_LOADING_STATUS: "Loading game…" },
    "next/navigation": { usePathname: () => "/beneath-a-steel-sky" },
    "react-dom": {
      flushSync(callback) { calls.push("flush start"); callback(); calls.push("flush end"); },
      createPortal(content, target) { assert.equal(target, body); return content; },
    },
  }, {
    createContext: () => "feedback-context",
    useCallback: (fn) => fn,
    useState: () => [selected, (value) => { selected = typeof value === "function" ? value(selected) : value; calls.push("state committed"); }],
    useRef: () => active,
    useEffect() {},
    useLayoutEffect() {},
  }, { document: { body }, AbortController }, "LaunchFeedbackProvider");
  const initial = Feedback({});
  assert.equal(initial.props.children[1], null);
  const launch = initial.props.value(game);
  assert.deepEqual(calls, ["flush start", "state committed", "flush end"]);
  const overlay = Feedback({}).props.children[1];
  assert.equal(overlay.props.className, "game-launch-feedback");
  const [boot, controls] = overlay.props.children;
  assert.equal(boot.type, BootOverlay);
  assert.equal(boot.props.game, game);
  assert.equal(boot.props.showBootOverlay, true);
  assert.equal(boot.props.bootStatusText, "Loading game…");
  launch.onDelay("The game file is taking longer to respond.");
  assert.equal(Feedback({}).props.children[1].props.children[0].props.bootStatusDetail, "The game file is taking longer to respond.");
  launch.onError("Could not open the game file.");
  launch.onError("Generic error");
  launch.onDelay("A delayed result");
  const failed = Feedback({ children: "new hero selection" });
  assert.equal(failed.props.children[0], "new hero selection");
  const failedOverlay = failed.props.children[1].props.children[0];
  assert.equal(failedOverlay.props.hasBootFailed, true);
  assert.equal(failedOverlay.props.bootStatusDetail, "Could not open the game file.");
  assert.equal(failedOverlay.props.bootStatusText, "Loading game…");
  const exit = controls.props.children.props.children;
  assert.equal(exit.type, ExitButton);
  assert.equal(exit.props.href, buildGameExitHref(game));
  exit.props.onClick();
  assert.equal(launch.signal.aborted, true);
  launch.onDelay("An obsolete message");
  launch.onError("An obsolete error");
  assert.equal(Feedback({}).props.children[1], null);
});

test("leaving a preserved hero clears launch feedback before returning to the library", async () => {
  let selected = null, cleanup;
  const active = { current: null };
  let pathname = "/beneath-a-steel-sky";
  const body = {};
  const Feedback = await loadComponent("../app/game-player/useLaunchFeedback.js", {
    "./GameBootOverlay": () => null,
    "./GameExitButton": () => null,
    "../home-shell/hero-selection.mjs": { buildGameExitHref },
    "../game-loading-status.mjs": { GAME_LOADING_STATUS: "Loading game…" },
    "next/navigation": { usePathname: () => pathname },
    "react-dom": {
      flushSync(callback) { callback(); },
      createPortal(content, target) { assert.equal(target, body); return content; },
    },
  }, {
    createContext: () => "feedback-context",
    useCallback: (fn) => fn,
    useState: () => [selected, (value) => { selected = value; }],
    useRef: () => active,
    useEffect() {},
    useLayoutEffect(setup, dependencies) {
      assert.equal(dependencies[0], pathname);
      cleanup = setup();
    },
  }, { document: { body }, AbortController }, "LaunchFeedbackProvider");

  const launch = Feedback({}).props.value(game);
  assert.ok(Feedback({}).props.children[1]);
  // Route departure/hiding runs layout cleanup while React can retain state.
  cleanup();
  assert.equal(launch.signal.aborted, true);
  pathname = "/beneath-a-steel-sky/play";
  assert.equal(Feedback({}).props.children[1], null);
  pathname = "/beneath-a-steel-sky";
  assert.equal(Feedback({}).props.children[1], null);
  // The restored hero can start a fresh launch.
  Feedback({}).props.value(game);
  assert.ok(Feedback({}).props.children[1]);
});

test("the loading screen reuses the hero's responsive artwork and requests synchronous decoding", async () => {
  const hero = "/sky.webp";
  const avif = "/sky.avif";
  const artwork = {
    published: true,
    origin: "https://artwork.example",
    files: {
      [hero]: { key: "artwork/sky.webp", width: 960, height: 540, placeholder: "UklGRi4AAABXRUJQVlA4ICIAAABwAQCdASoIAAwAAsBIJYwCdAFAAAD+7o54JpsgCMM6wAAA" },
      [avif]: { key: "artwork/sky.avif", width: 960 },
    },
    images: { [hero]: { width: 960, height: 540, fallback: hero, webp: [hero], avif: [avif] } },
  };
  const DecorativeImage = await loadComponent("../app/home-shell/decorative-image.js", {
    "./artwork-image-props.mjs": { getArtworkPlaceholderStyle },
  });
  const Scene = await loadComponent("../app/game-player/GameHeroScene.js", {
    "../asset-paths": { getVersionedSiteAssetPath: (path) => path },
    "../game-versions.mjs": { formatVersionLabel, getVersionMetadata },
    "../home-shell/artwork-delivery": { useArtworkDelivery: () => artwork },
    "../home-shell/decorative-image": DecorativeImage,
    "../home-shell/hero-images.mjs": { getHeroImageProps },
    "../home-shell/shared": { getHeroImageStyle: () => undefined },
    "./launch-tags.mjs": { getBundledLaunchTags },
  });
  const GameBootOverlay = await loadComponent("../app/game-player/GameBootOverlay.js", {
    "./GameHeroScene": Scene,
    "../game-loading-status.mjs": { GAME_LOADING_STATUS: "Loading game…" },
    "../home-shell/artwork-delivery": { useArtworkDelivery: () => artwork },
    "../home-shell/decorative-image": DecorativeImage,
    "../home-shell/hero-images.mjs": { getHeroImageProps },
    "../home-shell/shared": { getHeroImageStyle: () => undefined },
    "./launch-tags.mjs": { getBundledLaunchTags },
  });
  const html = renderToStaticMarkup(GameBootOverlay({ game: { ...game, heroImage: hero }, showBootOverlay: true,
    bootStatusDetail: "The game file is taking longer to respond." }));
  assert.doesNotMatch(html, /game-hero-brand/);
  assert.match(html, /<source type="image\/avif" srcSet="https:\/\/artwork.example\/artwork\/sky.avif 960w"/);
  assert.match(html, /<img[^>]*decoding="sync"[^>]*srcSet="https:\/\/artwork.example\/artwork\/sky.webp 960w"/);
  assert.match(html, /<img[^>]*style="[^"]*--artwork-placeholder:url\(&quot;data:image\/svg\+xml,/);
  assert.match(html, /data-launch-status="true">Loading game…<\/p><p class="game-hero-status-detail">The game file is taking longer to respond\.<\/p>/);
  const failed = renderToStaticMarkup(GameBootOverlay({ game, showBootOverlay: true, hasBootFailed: true,
    bootStatusDetail: "Could not open the game file." }));
  assert.match(failed, /data-launch-overlay-state="error"/);
  assert.match(failed, /role="alert"[^>]*>/);
  assert.match(failed, /data-launch-status="true">Loading game…<\/p><p class="game-hero-status-detail">Could not open the game file\.<\/p>/);
  assert.doesNotMatch(failed, /game-hero-progress|Launch failed/);
});

test("loading uses the identical game exit control and hides the remaining toolbar", async () => {
  const ExitButton = await loadComponent("../app/game-player/GameExitButton.js");
  const Controls = await loadComponent("../app/game-player/GamePlayerControls.js", {
    "./GameExitButton": ExitButton,
  }, {
    useRef: (value) => ({ current: value }),
    useState: () => [true, () => {}],
    useEffect() {},
  });
  const props = { compatibilityWarnings: ["Test warning"], frameRef: { current: null },
    showExitControl: true, showFullscreenControl: true, showGameMenuButton: true };
  const loading = renderToStaticMarkup(Controls({ ...props, isLaunching: true }));
  const ready = renderToStaticMarkup(Controls({ ...props, isLaunching: false }));
  const exit = (html) => html.match(/<button aria-label="Exit game"[\s\S]*?<\/button>/)?.[0];
  assert.ok(exit(loading));
  assert.equal(exit(loading), exit(ready));
  assert.doesNotMatch(loading, /aria-label="(?:Compatibility warning|Enter fullscreen|Open game menu)"/);
  assert.match(ready, /aria-label="Open game menu"/);
});
