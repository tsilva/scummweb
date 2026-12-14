import assert from "node:assert/strict";
import test from "node:test";
import { findMissing, publicChecks, retryRequest } from "../scripts/site-asset-delivery.mjs";
import { describePublicReleaseFile } from "../scripts/public-release-publication.mjs";

const files = Array.from({ length: 560 }, (_, i) => describePublicReleaseFile("/art/"+i+".png", String(i)));

test("a repeat release checks every R2 key, then samples each public type and always checks critical files", async () => {
  const calls = [];
  const missing = await findMissing(files, async (batch) => {
    assert.ok(batch.length <= 32);
    calls.push(...batch.map((item) => item.key));
    return { checked: batch.length, missing: [] };
  });
  assert.equal(missing.size, 0);
  assert.deepEqual(calls, files.map((item) => item.key));
  const all = [...files, describePublicReleaseFile("/other.json", "[]"), describePublicReleaseFile("/catalog.json", "[]")];
  assert.deepEqual(publicChecks(all, missing, all), [files[0], all[560], all[561]]);
  assert.deepEqual(publicChecks(files, missing, []), files);
});

test("replaced, missing and metadata-changed objects receive fresh public checks", async () => {
  const current = files.slice(0, 40);
  const old = [...current];
  old[5] = describePublicReleaseFile("/art/5.png", "earlier");
  old[6] = { ...old[6], contentType: "image/jpeg" };
  const missing = await findMissing(current, async (batch) => ({
    checked: batch.length, missing: batch.length === 8 ? [1] : [],
  }));
  assert.deepEqual([...missing], [files[33].key]);
  assert.deepEqual(publicChecks(current, missing, old), [files[0], files[5], files[6], files[33]]);
  for (const bad of [{}, { checked: 1, missing: [-1] }, { checked: 1, missing: [1] }, { checked: 1, missing: [0, 0] }]) {
    await assert.rejects(findMissing([files[0]], async () => bad), /Invalid R2/);
  }
});

test("bounded retries recover transport and rate-limit failures without retrying permission or integrity errors", async () => {
  let tries = 0;
  const response = await retryRequest(async () => {
    if (++tries === 1) throw new TypeError("transient connection reset");
    return new Response(null, { status: tries === 2 ? 429 : 200 });
  }, "test", {}, async () => {});
  assert.equal(tries, 3);
  assert.equal(response.status, 200);
  for (const status of [401, 403, 404, 409, 422, 503]) {
    let calls = 0;
    await retryRequest(async () => {
      calls++;
      return new Response(null, { status });
    }, "test", {}, async () => {});
    assert.equal(calls, status === 503 ? 3 : 1);
  }
});
