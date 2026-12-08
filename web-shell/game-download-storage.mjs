export const gameZipCacheName = "scummweb.game-zips.v1";
export const preparedGameCacheName = "scummweb.game-files.v2";
export const recentGameStorageKey = "scummweb.recentGameStorage.v1";
export const maxLocalGames = 3;

export function readRecentGameStorage() {
  try {
    const records = JSON.parse(globalThis.localStorage.getItem(recentGameStorageKey));
    if (Array.isArray(records)) return records.filter(record => typeof record?.key === "string").slice(0, maxLocalGames);
  } catch { /* Recency is optional when browser preferences are unavailable. */ }
  return [];
}

export async function withGameDownloadRecovery(write) {
  try {
    return await write();
  } catch (error) {
    if (error?.name !== "QuotaExceededError") throw error;
    const storage = globalThis.caches;
    if (!storage) throw error;
    // Both caches contain redownloadable files. Cache.keys() lists entries in
    // insertion order. Legacy ZIPs normally predate prepared game files.
    const downloads = await Promise.allSettled([gameZipCacheName, preparedGameCacheName].map(async name => {
      if (!await storage.has(name)) return null;
      const cache = await storage.open(name);
      return { cache, keys: await cache.keys() };
    }));
    const caches = downloads.flatMap(result => result.status === "fulfilled" && result.value ? [result.value] : []);
    const recency = new Map(readRecentGameStorage().map(({ archiveUrl }, index) => [archiveUrl, index]));
    const rank = url => recency.get(url) ?? maxLocalGames;
    const urls = [...new Set(caches.flatMap(({ keys }) => keys.map(({ url }) => url)))].sort((a, b) => rank(b) - rank(a));
    let failure = error;
    for (const url of urls) {
      const removed = await Promise.allSettled(caches.map(({ cache }) => cache.delete(url)));
      if (!removed.some(result => result.status === "fulfilled" && result.value)) continue;
      try {
        return await write();
      } catch (retryError) {
        if (retryError?.name !== "QuotaExceededError") throw retryError;
        failure = retryError;
      }
    }
    throw failure;
  }
}
