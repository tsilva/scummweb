import assert from "node:assert/strict";
import test from "node:test";
import { cacheGameZip, cachePreparedGame, clearCachedGameDownloads, readCachedGameData, trimCachedGameDownloads } from "../app/game-zip-cache.mjs";
import { installGameZipCache } from "./helpers/game-zip-cache.mjs";
import { bucketZipUrl, catalogZipUrl } from "../app/game-bucket-sources.mjs";
import { recentGameStorageKey } from "../app/recent-game-storage.mjs";

test("the Queen download revision cannot reuse the original cached package", async (t) => {
  installGameZipCache(t);
  const origin = "https://scummvm-games.tsilva.eu";
  const original = bucketZipUrl(origin, "queen");
  const revised = catalogZipUrl(origin, "queen");
  assert.equal(original, `${origin}/queen.zip`);
  assert.notEqual(revised, original);
  await cachePreparedGame(original, new Blob(["old ZIP"]),
    [{ path: "queen.1", data: Uint8Array.of(1) }], [["queen.1", 1, 1]]);
  assert.ok(await readCachedGameData(original));
  assert.equal(await readCachedGameData(revised), null);
});

test("a repeat launch can reuse verified bytes while their cache write is still pending", { timeout: 1000 }, async (t) => {
  const { cache, entries } = installGameZipCache(t);
  const gate = Promise.withResolvers();
  const put = cache.put.bind(cache);
  t.mock.method(cache, "put", async (...args) => { await gate.promise; return put(...args); });
  const url = "https://example.test/game.zip";
  const files = [{ path: "game.dat", data: Uint8Array.of(1, 2, 3) }];
  const metadata = [["game.dat", 3, 123]];
  const done = cachePreparedGame(url, new Blob(["verified ZIP"]), files, metadata);
  structuredClone(files, { transfer: files.map(({ data }) => data.buffer) });
  const ready = await readCachedGameData(url, { waitForWrite: false });
  assert.deepEqual([...new Uint8Array(await ready.archive.arrayBuffer())], [1, 2, 3]);
  assert.deepEqual(ready.manifest.entries, metadata);
  assert.equal(entries.size, 0, "no disk commit was needed for the repeat launch");
  gate.resolve();
  assert.equal(await done, true);
  const persisted = await readCachedGameData(url);
  assert.deepEqual([...new Uint8Array(await persisted.archive.arrayBuffer())], [1, 2, 3]);
  assert.deepEqual(persisted.manifest, ready.manifest);
});

test("clearing downloads drains a pending write and only removes the two download caches", async (t) => {
  const { cache } = installGameZipCache(t);
  const other = await caches.open("other-site-data");
  await other.put("https://example.test/other", new Response("Keep"));
  const legacy = "https://example.test/legacy.zip";
  assert.equal(await cacheGameZip(legacy, new Blob(["legacy ZIP"])), true);

  const gate = Promise.withResolvers();
  const put = cache.put.bind(cache);
  t.mock.method(cache, "put", async (...args) => { await gate.promise; return put(...args); });
  const prepared = "https://example.test/prepared.zip";
  const write = cachePreparedGame(prepared, new Blob(["verified ZIP"]),
    [{ path: "game.dat", data: Uint8Array.of(1) }], [["game.dat", 1, 0]]);
  const clear = clearCachedGameDownloads();
  gate.resolve();
  assert.equal(await write, true);
  assert.equal(await clear, true);
  assert.equal(await readCachedGameData(prepared), null);
  assert.equal(await readCachedGameData(legacy), null);
  assert.equal(await (await other.match("https://example.test/other")).text(), "Keep");
  assert.equal(await clearCachedGameDownloads(), false);
  assert.equal(await cacheGameZip(legacy, new Blob(["fetched again"])), true);
});

test("the download window follows successful plays rather than download order", async t => {
  const { legacyEntries } = installGameZipCache(t);
  const urls = ["a", "b", "c", "d"].map(game => `https://example.test/${game}.zip`);
  const [a, b, c, d] = urls;
  let latest = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => key === recentGameStorageKey ? JSON.stringify(latest.map(archiveUrl => ({ key: archiveUrl, archiveUrl }))) : null,
  } });
  t.after(() => previous ? Object.defineProperty(globalThis, "localStorage", previous) : delete globalThis.localStorage);

  for (const url of [a, b, c]) await cacheGameZip(url, new Blob(["ZIP"]));
  latest = [b, a, c];
  await cacheGameZip(d, new Blob(["ZIP"]));
  assert.deepEqual([...legacyEntries.keys()], urls, "a pending launch preserves the previously played games");
  latest = [d, b, a];
  await trimCachedGameDownloads();
  assert.deepEqual([...legacyEntries.keys()], [a, b, d]);
});
