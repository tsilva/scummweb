import { connectionKey } from "./client.mjs";
import { readStoredBrowserSave } from "../browser-saves.mjs";
import { cloudSaveStatus, reserveSaveAccess } from "./local-cache.mjs";

function connection() {
  try { return JSON.parse(window.localStorage.getItem(connectionKey)); } catch { return null; }
}

export function dropboxEnabled() {
  return connection()?.enabled === true;
}
export function hasDropboxLaunchState(destination) {
  return Boolean(connection()?.accountId || cloudSaveStatus(destination));
}
export async function prepareDropboxLaunch(launchDestinationKey = null, resumeGame = null, game = resumeGame, signal) {
  const auth = connection();
  if (!auth?.accountId && !cloudSaveStatus(launchDestinationKey)) return;
  const sync = await import("./runtime.mjs");
  signal?.throwIfAborted();
  const { slot, needsRestore, local } = await reserveSaveAccess(launchDestinationKey, signal, async () => {
    const [slot, needsRestore] = await Promise.all([
      game ? readStoredBrowserSave(game).catch(() => null) : null, sync.requiresDropboxRestore(launchDestinationKey),
    ]);
    const local = slot != null || (needsRestore || resumeGame) && await sync.hasLocalDropboxFiles(launchDestinationKey).catch(() => false);
    return { slot, needsRestore, local };
  });
  const unavailable = "Connect to Dropbox to restore this game’s saves.";
  const localNotice = "Using saves on this device. Dropbox progress could not be checked.";
  if (!auth?.enabled || navigator.onLine === false) {
    if (!await sync.restorePendingForLaunch(launchDestinationKey, { signal }) && !local && needsRestore) {
      throw new Error(auth?.enabled ? "Go online to load this save from Dropbox." : unavailable);
    }
    return auth?.enabled && local ? localNotice : undefined;
  }
  if (resumeGame && await sync.waitForDownloadedSave(launchDestinationKey)) return;
  if (!needsRestore && (slot != null || !resumeGame)) {
    if (resumeGame) {
      await sync.restorePendingForLaunch(launchDestinationKey, { signal }).catch(() => false);
      signal?.throwIfAborted();
    }
    // The background coordinator can check Dropbox after the player opens.
    return;
  }
  let deadline, notice;
  try {
    const checking = sync.syncDropbox({ beforeLaunch: true, launchDestinationKey, signal });
    if (local && resumeGame) {
      const timeout = new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error(localNotice)), 5000); });
      notice = await Promise.race([checking, timeout]);
    } else notice = await checking;
    signal?.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    if (await sync.restorePendingForLaunch(launchDestinationKey, { signal }) || local) return localNotice;
    throw error;
  } finally { clearTimeout(deadline); }
  if (!local && await sync.requiresDropboxRestore(launchDestinationKey)) {
    if (!await sync.hasLocalDropboxFiles(launchDestinationKey).catch(() => false)) throw new Error(unavailable);
  }
  return notice;
}

export function prioritizeDropboxGameplay(destination) {
  if (!destination || !dropboxEnabled()) return () => {};
  let ended = false, cleanup;
  void import("./runtime.mjs").then(runtime => {
    if (!ended) cleanup = runtime.prioritizeDropboxGameplay(destination);
  }).catch(() => {});
  return () => { ended = true; cleanup?.(); };
}

export function reportDropboxSave(player, game, change) {
  if (!dropboxEnabled()) return;
  // Copy in this task, before any async hashing/import/network work.
  try {
    const set = capturePlayerSaveSet(player, game, change);
    if (set) {
      const { changed, ...snapshot } = set;
      return import("./runtime.mjs").then(sync => sync.queuePlayerSave(snapshot, { passive: !changed })).catch(() => {});
    }
  } catch { void import("./runtime.mjs").then((sync) => sync.markWaiting()); }
}
import { capturePlayerSaveSet } from "./player-snapshot.mjs";
