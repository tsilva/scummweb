import assert from "node:assert/strict";
import test from "node:test";
import { findMissing, retryRequest } from "../scripts/site-asset-delivery.mjs";
import { describePublicReleaseFile } from "../scripts/public-release-publication.mjs";

const files = Array.from({ length: 560 }, (_, i) => describePublicReleaseFile("/art/"+i+".png", String(i)));

test("each release checks the digest and metadata of every R2 key in bounded batches", async () => {
  const calls = [];
  const missing = await findMissing(files, async (batch) => {
    assert.ok(batch.length <= 32);
    calls.push(...batch);
    return { checked: batch.length, missing: [] };
  });
  assert.equal(missing.size, 0);
  assert.deepEqual(calls, files.map(({ key, contentType, size, sha256 }) => ({ key, contentType, size, sha256 })));
});

test("only missing keys are selected for upload and malformed batch responses fail", async () => {
  const current = files.slice(0, 40);
  const missing = await findMissing(current, async (batch) => ({
    checked: batch.length, missing: batch.length === 8 ? [1] : [],
  }));
  assert.deepEqual([...missing], [files[33].key]);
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
