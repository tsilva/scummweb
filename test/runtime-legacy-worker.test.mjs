import assert from "node:assert/strict";
import test from "node:test";
import { legacyWorker } from "../cloudflare/legacy-assets.mjs";
import { workerEntries } from "../scripts/prepare-legacy-worker.mjs";

test("the Worker serves only verified, exact anonymous asset redirects", async () => {
  const checked = new Set();
  const entries = await workerEntries(file => checked.add(file.url));
  assert.equal(checked.size, 32); // Three icons, one manifest and 28 images.
  assert.equal(entries.length, 31);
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
      "/api/privacy-prompt", "/beneath-a-steel-sky/play", "/launcher/unknown.webp"]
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
    if (file.contentType === "image/webp") throw new Error("Incorrect bytes");
  }), /Incorrect bytes/);
});
