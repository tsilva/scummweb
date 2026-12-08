export const gameZipCacheName = "scummweb.game-zips.v1";
export const preparedGameCacheName = "scummweb.game-files.v2";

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
    const urls = new Set(caches.flatMap(({ keys }) => keys.map(({ url }) => url)));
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
