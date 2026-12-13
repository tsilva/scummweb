import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { getPresentedCatalog } from "../app/game-page-data.js";
import { getGameLibrary } from "../app/game-library.js";
import { loadSharedCatalog } from "../app/home-shell/shared-catalog.mjs";
import { getGalleryArtworkSnapshot, getSharedCatalogData, getSharedCatalogSnapshot, getSharedCatalogUrl } from "../app/shared-catalog-data.js";
import { immutableCacheControl, publicReleaseAsset } from "../lib/public-release-assets.mjs";
import { verifyPublicReleaseAsset } from "../scripts/public-release-publication.mjs";

test("the shared catalog's filename identifies its exact public payload", () => {
  const { body, filename } = getSharedCatalogData();
  assert.equal(filename, createHash("sha256").update(body).digest("hex") + ".json");
  assert.equal(getSharedCatalogUrl(), ["1", "all"].includes(process.env.SCUMMWEB_IMMUTABLE_CATALOG)
    ? getSharedCatalogSnapshot().url : `/catalog/${filename}`);
  const { catalog, artwork, playerCatalog } = JSON.parse(body);
  assert.deepEqual(catalog, JSON.parse(JSON.stringify(getPresentedCatalog())));
  assert.deepEqual(playerCatalog, JSON.parse(JSON.stringify(getGameLibrary().games)));
  assert.ok(catalog.some(({ target }) => target === "queen"));
  assert.ok(Object.keys(artwork.files).length > 0);
});

test("the public catalog points to the exact immutable gallery bytes", () => {
  const catalog = getSharedCatalogSnapshot();
  const gallery = getGalleryArtworkSnapshot();
  assert.equal(JSON.parse(catalog.body).artwork.galleryUrl, gallery.url);
  for (const [asset, name] of [[catalog, "catalog.json"], [gallery, "gallery-artwork.json"]]) {
    const hash = createHash("sha256").update(asset.body).digest("hex");
    const url = new URL(asset.url);
    assert.equal(url.pathname, `/site-assets/${hash}/${name}`);
    assert.equal(url.search, `?v=${hash}`);
  }
});

test("publication verification fails for changed bytes or a short edge TTL", async () => {
  const body = "first version";
  const sha256 = createHash("sha256").update(body).digest("hex");
  const path = "/data/example.json";
  const asset = {
    ...publicReleaseAsset(path, sha256),
    sha256, size: Buffer.byteLength(body), contentType: "application/json",
  };
  const nextSha = createHash("sha256").update("next version!").digest("hex");
  assert.notEqual(publicReleaseAsset(path, nextSha).url, asset.url);
  assert.throws(() => publicReleaseAsset("/../config.json", sha256), /Invalid public release asset/);
  const request = (content, policy = immutableCacheControl) => () => new Response(content, {
    headers: {
      "Access-Control-Allow-Origin": "https://scummweb.tsilva.eu",
      "Content-Type": "application/json",
      "Cache-Control": policy,
    },
  });
  await verifyPublicReleaseAsset(asset, request(body));
  await assert.rejects(verifyPublicReleaseAsset(asset, request("next version!")), /Incorrect bytes/);
  await assert.rejects(verifyPublicReleaseAsset(asset, request(body, "public, max-age=600")), /one-year immutable caching/);
});

test("library and settings share the same request and can retry a failed load", async (t) => {
  const url = "/catalog/fixture.json";
  const payload = { catalog: [], artwork: { files: {}, images: {} } };
  const fetch = t.mock.method(globalThis, "fetch", () => Promise.resolve(new Response(null, { status: 503 })));
  const first = loadSharedCatalog(url);
  assert.equal(loadSharedCatalog(url), first);
  await assert.rejects(first, /Could not load the game catalog/);

  fetch.mock.mockImplementation(() => Promise.resolve(Response.json(payload)));
  const retry = loadSharedCatalog(url);
  assert.equal(loadSharedCatalog(url), retry);
  assert.deepEqual(await retry, payload);
  assert.equal(loadSharedCatalog(url), retry);
  assert.equal(fetch.mock.callCount(), 2);
});
