import { readCachedSave } from "../browser-save-cache.mjs";
import { connectionKey } from "../dropbox/client.mjs";
import { cloudSavePrefix } from "../dropbox/local-cache.mjs";
import { SAVE_LOADING_STATUS } from "../game-loading-status.mjs";
import { parseAutosave } from "../../web-shell/rotating-autosaves.mjs";
import { supportsContinue } from "../../web-shell/continue-saves.mjs";
import { editionDirectory, editionKey, editionLockName, readSaveTree, saveDirectory, saveLaunchBlocked, saveLockName } from "../../web-shell/save-editions.mjs";
import runtime from "../../scummvm-shell/runtime-version.json" with { type: "json" };

export function initialActionState(group, version, versions, runtimeVersion = runtime.version) {
  const { game } = version;
  const identity = Object.fromEntries(["target", "engineId", "gameId", "extra", "saveVersionId", "saveNamespace", "nativeTarget"]
    .filter(key => game[key] !== undefined).map(key => [key, game[key]]));
  let canContinue = !game.engineId || supportsContinue(game.engineId, game.gameId || game.target, game.extra);
  let nativeIdentity;
  let preference;
  try { preference = window.localStorage.getItem(`scummweb.version:${group}`); } catch {}
  if (version.source) {
    try {
      const namespace = game.saveNamespace || window.localStorage.getItem(`scummweb.save-namespace.v1:${game.saveVersionId}`);
      const save = readCachedSave(game, window.localStorage, namespace);
      if (save) {
        nativeIdentity = [save.engineId, save.gameId, save.extra || ""];
        canContinue = canContinue && supportsContinue(...nativeIdentity);
      }
    } catch {}
  }
  return { schema: 2, group, version: version.key, preference, runtimeVersion, game: identity,
    playHref: game.playHref, infoHref: game.infoHref,
    source: Boolean(version.source), unavailable: !version.source && Boolean(game.importRequired),
    canContinue, nativeIdentity,
    access: Boolean(version.action?.needsAccess), locate: Boolean(version.locate),
    versions: versions.map(({ key, label }) => ({ key, label })) };
}

export function rememberInitialActions(state) {
  try { window.localStorage.setItem(`scummweb.hero-actions.v1:${state.group}`, JSON.stringify(state)); } catch {}
}

export function readRememberedLaunchVersions(group) {
  try {
    const cached = JSON.parse(window.localStorage.getItem(`scummweb.hero-actions.v1:${group}`));
    if (cached?.schema === 2 && cached.group === group && cached.runtimeVersion === runtime.version && Array.isArray(cached.versions)) {
      return cached.versions.filter(version => typeof version?.key === "string" && version.key.startsWith("source:"))
        .map(({ key, label }) => ({ key, label: typeof label === "string" ? label : undefined, status: "checking" }));
    }
  } catch { /* Current versions remain usable without the cache. */ }
  return [];
}

// This subtree is opaque to React: the head script can fill it before paint,
// then React removes it when the real, fully restored controls take over.
export const initialActionsMarkup = "";

export function prepareInitialActions(container, readSave, getEdition = editionKey, isLaunchBlocked = saveLaunchBlocked) {
  try {
    let storage;
    try { storage = window.localStorage; } catch {}
    function stored(key) {
      try { return storage?.getItem(key) ?? null; } catch { return null; }
    }
    let state = JSON.parse(container.dataset.initialActions);
    const included = container.dataset.included === "true" && !state.source && !state.unavailable;
    const hash = window.location.hash || "";
    if (hash.startsWith("#slide=") && decodeURIComponent(hash.slice(7)) !== state.group) return;
    const remembered = stored(`scummweb.version:${state.group}`);
    let cached;
    try { cached = JSON.parse(stored(`scummweb.hero-actions.v1:${state.group}`)); } catch {}
    const cacheMatches = cached?.schema === state.schema && cached.group === state.group
      && cached.runtimeVersion === state.runtimeVersion;
    if (!included && remembered && remembered !== state.version) {
      if (!cacheMatches || (cached.version !== remembered && cached.preference !== remembered)) return;
      state = cached;
    } else if (cacheMatches && (included || cached.version === state.version) && Array.isArray(cached.versions)
      && cached.versions.length > state.versions.length
      && state.versions.every(({ key }) => cached.versions.some((version) => version?.key === key))) {
      // The catalog copy can stay selected while imported versions restore.
      state.versions = cached.versions;
    }
    if (typeof state.playHref !== "string" || !state.playHref.startsWith("/")
      || new URL(state.playHref, window.location.origin).origin !== window.location.origin) return;
    const namespace = state.game.saveVersionId
      ? state.game.saveNamespace || stored(`scummweb.save-namespace.v1:${state.game.saveVersionId}`) : "";
    if (namespace && !/^version-[a-f0-9]{64}$/.test(namespace)) return;
    const save = storage && state.canContinue && !state.unavailable && !state.access && !state.locate
      ? readSave(state.game, storage, namespace) : null;
    if (save && state.source && (!state.game.engineId || state.nativeIdentity)
      && JSON.stringify(state.nativeIdentity) !== JSON.stringify([save.engineId, save.gameId, save.extra || ""])) return;
    const destination = state.game.saveVersionId ? namespace : `catalog:${state.game.target}`;
    let cloudSave;
    try { if (destination) cloudSave = JSON.parse(stored(cloudSavePrefix + destination)); } catch {}
    const canContinue = Boolean(save || state.canContinue && cloudSave?.hash);
    const href = state.playHref + (state.playHref.includes("?") ? "&" : "?") + "launch_from=" + container.dataset.entryPoint +
      (included ? "&edition=included" : "");
    // Copy the server's actual controls so layout changes have one source of
    // truth. Only this opaque subtree changes before React takes over.
    container.innerHTML = container.parentElement.querySelector('.hero-actions[data-ready="false"]').innerHTML;
    const primary = container.querySelector(".launch-button");
    primary.classList.toggle("game-unavailable", state.unavailable);
    primary.textContent = state.unavailable ? "Game not included" : state.locate ? "Locate ZIP or ISO"
      : state.access ? "Allow file access" : canContinue ? "Continue" : "Play";
    if (!state.unavailable && !state.source) primary.href = href + (canContinue ? "#continue" : "");
    else if (state.source) {
      primary.removeAttribute("href");
      primary.setAttribute("role", "button");
      primary.setAttribute("aria-disabled", "true");
    }
    else { primary.setAttribute("aria-disabled", "true"); primary.classList.add("game-unavailable"); }
    const hasMultipleVersions = Array.isArray(state.versions) && state.versions.length > 1;
    let restart = container.querySelector(".start-fresh-button");
    let browse = container.querySelector(".browse-games-button");
    if (hasMultipleVersions) {
      restart?.remove();
      browse?.remove();
      restart = null;
    } else {
      if (!restart) {
        restart = document.createElement("a");
        restart.className = "secondary-button start-fresh-button";
        restart.textContent = "Start from beginning";
        primary.after(restart);
      }
      restart.href = href;
      restart.hidden = !canContinue;
      if (state.source) { restart.removeAttribute("href"); restart.setAttribute("aria-disabled", "true"); }
      if (!browse) {
        browse = document.createElement("a");
        browse.className = "secondary-button browse-games-button";
        browse.textContent = "Browse Games";
        primary.after(browse);
      }
      browse.href = "#library";
      browse.hidden = canContinue;
    }
    const importHelp = container.querySelector(".hero-import-help");
    if (importHelp) importHelp.hidden = !state.unavailable;
    const license = container.querySelector(".hero-license");
    const licenseUrl = state.infoHref && new URL(state.infoHref, window.location.origin);
    if (license) {
      license.hidden = false;
      if (licenseUrl && ["http:", "https:"].includes(licenseUrl.protocol)) {
        license.removeAttribute("data-reserved"); license.removeAttribute("aria-hidden");
        license.href = licenseUrl.href; license.target = "_blank"; license.rel = "noreferrer";
      } else {
        license.removeAttribute("href");
        license.setAttribute("data-reserved", "true"); license.setAttribute("aria-hidden", "true");
      }
    }
    const chooser = container.querySelector(".hero-version-control");
    if (hasMultipleVersions) {
      chooser.removeAttribute("data-reserved");
      chooser.removeAttribute("aria-hidden");
      chooser.innerHTML = '<label class="library-select"><span class="hero-version-value" aria-hidden="true"></span><select aria-label="Game version" disabled></select><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2"/></svg></label>';
      chooser.querySelector(".hero-version-value").textContent = state.versions.find(({ key }) => key === state.version)?.label || "Included version";
      for (const version of state.versions) {
        const option = document.createElement("option");
        option.value = version.key; option.textContent = version.label || "Included version";
        option.selected = version.key === state.version;
        chooser.querySelector("select").append(option);
      }
    } else {
      chooser.setAttribute("data-reserved", "true");
      chooser.setAttribute("aria-hidden", "true");
      chooser.innerHTML = "";
    }
    container.dataset.prepared = "true";
    let dropbox;
    try { dropbox = JSON.parse(stored(connectionKey)); } catch {}
    if (!state.unavailable && !state.source && !save && cloudSave?.needsRestore
      && dropbox?.enabled && dropbox.accountId && window.navigator?.onLine !== false) {
      primary.classList.add("launch-button-pending");
      primary.textContent = SAVE_LOADING_STATUS;
      primary.setAttribute("aria-busy", "true");
      for (const link of [primary, restart]) {
        if (!link) continue;
        link.removeAttribute("href");
        link.setAttribute("aria-disabled", "true");
      }
      return;
    }
    if (!state.unavailable && !state.source && window.navigator?.locks?.query) {
      const edition = getEdition(namespace, state.game.target);
      const label = primary.textContent;
      const primaryHref = primary.getAttribute("href");
      const checkLocks = async () => {
        const snapshot = await window.navigator.locks.query().catch(() => null);
        if (!container.isConnected) return;
        const updating = isLaunchBlocked(snapshot, edition);
        primary.classList.toggle("launch-button-pending", updating);
        primary.textContent = updating ? "Updating…" : label;
        for (const [link, availableHref] of [[primary, primaryHref], [restart, href]]) {
          if (!link) continue;
          if (updating) {
            link.removeAttribute("href");
            link.setAttribute("aria-disabled", "true");
          } else {
            link.setAttribute("href", availableHref);
            link.removeAttribute("aria-disabled");
          }
        }
        if (updating) {
          primary.setAttribute("aria-busy", "true");
          setTimeout(checkLocks, 250);
        } else primary.removeAttribute("aria-busy");
      };
      void checkLocks();
    }
  } catch { /* Unknown or inaccessible browser data retains the safe fallback. */ }
}

export const initialActionsScript = `(() => {
  if (document.documentElement.getAttribute("data-playback") !== "supported") return;
  const connectionKey = ${JSON.stringify(connectionKey)};
  const cloudSavePrefix = ${JSON.stringify(cloudSavePrefix)};
  const SAVE_LOADING_STATUS = ${JSON.stringify(SAVE_LOADING_STATUS)};
  const layout = ${JSON.stringify({ editionDirectory, saveDirectory })};
  const editionKey = ${editionKey.toString()};
  const saveLaunchBlocked = ${saveLaunchBlocked.toString()};
  const readSaveTree = ${readSaveTree.toString()};
  const parseAutosave = ${parseAutosave.toString()};
  const readCachedSave = ${readCachedSave.toString()};
  const readGameTree = (game, storage, namespace) => readSaveTree(storage, editionKey(namespace, game.target), namespace, layout);
  const readSave = (game, storage, namespace) => readCachedSave(game, storage, namespace, {
    readTree: readGameTree, parseCheckpoint: parseAutosave
  });
  const isLaunchBlocked = (snapshot, edition) => saveLaunchBlocked(snapshot, edition,
    ${JSON.stringify(saveLockName)}, ${JSON.stringify(editionLockName(""))});
  const prepare = ${prepareInitialActions.toString()};
  const observer = new MutationObserver(() => {
    const container = document.querySelector('[data-initial-actions]');
    if (!container?.parentElement.querySelector('.hero-actions[data-ready="false"]')?.nextElementSibling) return;
    prepare(container, readSave, editionKey, isLaunchBlocked);
    observer.disconnect();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', () => observer.disconnect(), { once: true });
})();`;
