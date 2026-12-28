import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { keysFromManifest } from "./plan-runtime-cleanup.mjs";

const historical = new URL("../data/runtime-publications/", import.meta.url);
const origin = "https://games.scummweb.tsilva.eu";

// New receipts are immutable R2 objects. Only an explicit 404 can start publication.
// Historical deployments predate the publisher and keep their original Git receipts.
export async function publicationByDigest(digest, { request = fetch, allowMissing = false } = {}) {
  assert.match(digest, /^[a-f0-9]{64}$/);
  let publication;
  try {
    publication = JSON.parse(await readFile(new URL(digest + ".json", historical), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const url = origin + "/runtime/manifests/" + digest + ".json";
    // Keep an initial miss out of the canonical receipt's cache entry.
    const response = await request(allowMissing ? url + "?lookup=1" : url,
      { redirect: "error", signal: AbortSignal.timeout(30000) });
    if (allowMissing && response.status === 404) return null;
    assert.equal(response.status, 200, "Missing runtime publication or CDN error: " + response.status);
    assert.equal(response.headers.get("content-type")?.split(";")[0], "application/json");
    publication = await response.json();
  }
  keysFromManifest(publication, digest);
  return publication;
}
