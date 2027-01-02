import assert from "node:assert/strict";
import test from "node:test";
import { legacyWorker } from "../cloudflare/legacy-assets.mjs";
import { retiredArtwork } from "../scripts/legacy-asset-routes.mjs";
import { verifyLegacyAsset, workerEntries } from "../scripts/prepare-legacy-worker.mjs";

test("the legacy build identifies the delivery client and rejects CDN challenges", async () => {
  const asset = { url: "https://games.scummweb.tsilva.eu/manifest.json" };
  await assert.rejects(verifyLegacyAsset(asset, async (url, options) => {
    assert.equal(url, asset.url);
    assert.equal(options.headers["User-Agent"], "ScummWEB-Release-Verification/1.0 (+https://github.com/tsilva/scummweb)");
    assert.equal(options.headers.Origin, "https://scummweb.tsilva.eu");
    assert.equal(options.redirect, "error");
    return new Response(null, { status: 403, headers: { "cf-mitigated": "challenge" } });
  }), /Cloudflare challenged verification/);
});

test("the legacy asset check rejects an unknown origin and unexpected response", async () => {
  const asset = { url: "https://games.scummweb.tsilva.eu/manifest.json" };
  assert.throws(() => verifyLegacyAsset({ url: "https://example.org/manifest.json" }), /Unregistered/);
  await assert.rejects(verifyLegacyAsset(asset, async () =>
    new Response(null, { status: 302, headers: { location: asset.url } })), /Expected 200/);
});

test("the Worker serves only verified, exact anonymous asset redirects", async () => {
  const checked = new Set();
  const entries = await workerEntries(file => checked.add(file.url));
  assert.equal(checked.size, retiredArtwork.length + 5); // Three icons, one manifest and one preview.
  assert.equal(entries.length, retiredArtwork.length + 4); // Three manifest routes and one preview.
  assert.match(new Map(entries).get("https://scummweb.tsilva.eu/opengraph-image"),
    /^https:\/\/games\.scummweb\.tsilva\.eu\/site-assets\/([0-9a-f]{64})\/brand\/web-seo\/og-image-1200x630\.jpg\?v=\1$/);
  const worker = legacyWorker(entries, request => request);
  for (const [url, target] of entries) {
    assert.ok(checked.has(target));
    for (const method of ["GET", "HEAD"]) {
      const result = await worker.fetch(new Request(url, { method }));
      assert.equal(result.status, 307);
      assert.equal(result.headers.get("location"), target);
      assert.equal(result.headers.get("cache-control"), "no-cache");
      assert.equal(result.headers.get("x-scummweb-legacy"), "edge");
      assert.equal(result.body, null);
    }
  }
  const [[url]] = entries;
  for (const other of [url + "?v=test", url + "/", url.replace("https:", "http:"),
    url.replace("scummweb.", "other."), ...["/manifest.json", "/unknown/manifest.json",
      "/api/privacy-prompt", "/beneath-a-steel-sky/play", "/launcher/unknown.webp",
      "/opengraph-image/", "/opengraph-image?v=1", "/beneath-a-steel-sky/opengraph-image"]
      .map(path => new URL(path, url))]) {
    const request = new Request(other);
    assert.equal(await worker.fetch(request), request);
  }
  for (const options of [{ method: "POST" }, { method: "OPTIONS" },
    ...["cookie", "authorization", "range", "upgrade", "rsc", "next-router-prefetch",
      "next-router-state-tree", "x-prerender-revalidate", "x-vercel-protection-bypass",
      "cf-access-jwt-assertion"].map(name => ({ headers: { [name]: "1" } }))]) {
    const request = new Request(url, options);
    assert.equal(await worker.fetch(request), request);
  }
});

test("a failed CDN check prevents generating a Worker", async () => {
  await assert.rejects(workerEntries(file => {
    if (file.contentType === "image/jpeg") throw new Error("Unverified preview");
  }), /Unverified preview/);
  await assert.rejects(workerEntries(file => {
    if (file.contentType === "image/webp") throw new Error("Incorrect bytes");
  }), /Incorrect bytes/);
});
