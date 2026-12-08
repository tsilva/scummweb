import { maxLocalGames, readRecentGameStorage, recentGameStorageKey } from "../web-shell/game-download-storage.mjs";

export { maxLocalGames, readRecentGameStorage, recentGameStorageKey };

export async function recordRecentGameStorage(destination, archiveUrl) {
  if (!destination && !archiveUrl) return;
  const url = archiveUrl && new URL(archiveUrl, window.location.href).href;
  const key = destination || url;
  const save = () => {
    const records = readRecentGameStorage().filter(record => record.key !== key);
    globalThis.localStorage.setItem(recentGameStorageKey, JSON.stringify([
      { key, destination, archiveUrl: url }, ...records,
    ].slice(0, maxLocalGames)));
  };
  if (navigator.locks?.request) await navigator.locks.request(recentGameStorageKey, save);
  else save();
}
