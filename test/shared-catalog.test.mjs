import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { getPresentedCatalog } from "../app/game-page-data.js";
import { getGameLibrary } from "../app/game-library.js";
import { loadSharedCatalog } from "../app/home-shell/shared-catalog.mjs";
import { getSharedCatalogData, getSharedCatalogUrl } from "../app/shared-catalog-data.js";

test("the shared catalog's filename identifies its exact public payload", () => {
  const { body, filename } = getSharedCatalogData();
  assert.equal(filename, createHash("sha256").update(body).digest("hex") + ".json");
  assert.equal(getSharedCatalogUrl(), `/catalog/${filename}`);
  const { catalog, artwork, playerCatalog } = JSON.parse(body);
  assert.deepEqual(catalog, JSON.parse(JSON.stringify(getPresentedCatalog())));
  assert.deepEqual(playerCatalog, JSON.parse(JSON.stringify(getGameLibrary().games)));
  assert.ok(catalog.some(({ target }) => target === "queen"));
  assert.ok(Object.keys(artwork.files).length > 0);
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
