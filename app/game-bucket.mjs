import { ArchiveError, maxArchiveSize, maxExpandedSize, openPreparedGameArchive, readGameArchiveBytes, readLocalGameArchive } from "./local-game-archive.mjs";
import { cachePreparedGame, deleteCachedGameZip, readCachedGameData } from "./game-zip-cache.mjs";
import { DEFAULT_GAMES_ORIGIN, LEGACY_GAMES_ORIGIN } from "../lib/site-config.mjs";

import { gameZipFetchUrl, normalizeGameZipUrl } from "./game-bucket-sources.mjs";

export * from "./game-bucket-sources.mjs";

export async function readRemoteGameArchive(url, options) {
  return downloadGameArchive(normalizeGameZipUrl(url), options);
}

export function catalogGameCacheUrl(url) {
  const { hostname } = window.location;
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") {
    return `/games-proxy/${new URL(url).pathname.split("/").at(-1)}`;
  }
  const fetchUrl = normalizeGameZipUrl(url);
  // Both official hosts serve the same objects. Keep the original catalog cache
  // key so installed archives and old tabs can share a single entry per revision.
  return fetchUrl.startsWith(`${DEFAULT_GAMES_ORIGIN}/`)
    ? LEGACY_GAMES_ORIGIN + fetchUrl.slice(DEFAULT_GAMES_ORIGIN.length)
    : fetchUrl;
}

export function readCatalogGameArchive(url, options) {
  const cacheUrl = catalogGameCacheUrl(url);
  const fetchUrl = cacheUrl.startsWith("/") ? cacheUrl : normalizeGameZipUrl(url);
  return downloadGameArchive(fetchUrl, options, cacheUrl);
}

export async function validateGameArchiveResponse(response, archiveLimit = maxArchiveSize) {
  let message;
  if (!response?.ok) {
    message = response
      ? `This ZIP link returned HTTP ${response.status}. Check the link and try again.`
      : "Couldn't download the game. Try again in a moment.";
  } else if (/^(?:text\/html|application\/(?:xhtml\+xml|json|problem\+json)|text\/json)(?:;|$)/i.test(
    (response.headers.get("content-type") || "").trim()
  )) {
    message = "This link returned a web page or JSON instead of a game ZIP. Use a direct ZIP link.";
  } else if (Number(response.headers.get("content-length")) > archiveLimit) {
    message = `This ZIP exceeds the ${archiveLimit / (1024 * 1024)} MiB download limit.`;
  } else if (!response.body) {
    message = "This ZIP link returned an empty response.";
  }
  if (message) {
    await response?.body?.cancel();
    throw new ArchiveError(message);
  }
}

async function unpackAndCacheZip(zipUrl, archive, { onEntries, ...options }) {
  let entries;
  const inspectOptions = { ...options, onEntries(value) { entries = value; onEntries?.(value); } };
  const files = archive instanceof Blob
    ? await readLocalGameArchive(new File([archive], "game.zip"), inspectOptions)
    : await readGameArchiveBytes(archive, inspectOptions);
  options.signal?.throwIfAborted();
  cachePreparedGame(zipUrl, archive, files, entries);
  return files;
}

export async function readCachedGameArchive(zipUrl, { signal, onEntries, onProgress, archiveLimit = maxArchiveSize, expandedLimit } = {}) {
  signal?.throwIfAborted();
  const cached = await readCachedGameData(zipUrl, { waitForWrite: false });
  signal?.throwIfAborted();
  if (!cached) return null;
  const { archive, manifest } = cached;
  // Apply the current caller's limits even when no network request is needed.
  if ((manifest?.archiveSize ?? archive.size) > archiveLimit) {
    throw new ArchiveError(`This ZIP exceeds the ${archiveLimit / (1024 * 1024)} MiB download limit.`);
  }
  onProgress?.(null, { cached: true });
  try {
    const options = { archiveLimit, expandedLimit, signal, onEntries };
    const files = manifest
      ? openPreparedGameArchive(archive, manifest, options)
      : await unpackAndCacheZip(zipUrl, archive, options);
    signal?.throwIfAborted();
    onProgress?.(100, { cached: true });
    return files;
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.name === "AbortError") throw error;
    await deleteCachedGameZip(zipUrl);
    throw error;
  }
}

async function downloadGameArchive(zipUrl, { signal, onEntries, onProgress, archiveLimit = maxArchiveSize, expandedLimit, timeoutMs = 120_000 } = {}, cacheUrl = zipUrl) {
  const cachedFiles = await readCachedGameArchive(cacheUrl, { signal, onEntries, onProgress, archiveLimit, expandedLimit });
  if (cachedFiles) return cachedFiles;
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(gameZipFetchUrl(zipUrl), {
    mode: "cors",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(() => null);
  await validateGameArchiveResponse(response, archiveLimit);

  const tooLarge = `This ZIP exceeds the ${archiveLimit / (1024 * 1024)} MiB download limit.`;
  const total = Number(response.headers.get("content-length"));
  const hasTotal = Number.isFinite(total) && total > 0;
  onProgress?.(hasTotal ? 0 : null, { downloading: true, loaded: 0, total: hasTotal ? total : null });
  let size = 0;
  const limitedBody = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > archiveLimit) {
        controller.error(new Error(tooLarge));
        return;
      }
      onProgress?.(hasTotal ? Math.min(99, Math.floor(size / total * 100)) : null,
        { downloading: true, loaded: size, total: hasTotal ? total : null });
      controller.enqueue(chunk);
    },
  }));
  const download = new Response(limitedBody);
  // Blob backing can fail when the browser cannot reserve temporary disk
  // space. Keep moderate ZIPs in memory; large catalog titles retain Blob backing.
  const useBlob = (hasTotal ? total : archiveLimit) > maxExpandedSize;
  const archive = useBlob ? await download.blob() : new Uint8Array(await download.arrayBuffer());
  onProgress?.(100, { loaded: size, total: size });
  return unpackAndCacheZip(cacheUrl, archive, { archiveLimit, expandedLimit, signal, onEntries });
}
