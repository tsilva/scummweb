import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { PublicAssetChallenge, verifyPublicReleaseAsset } from "./public-release-publication.mjs";

// A fixed-size pool avoids waiting for the slowest request in every group.
export async function pool(items, perform, concurrency = 4) {
  const queue = items.entries();
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (const [index, item] of queue) await perform(item, index);
  }));
}

export async function retryRequest(request, url, options, pause = sleep) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await request(url, options);
      if (attempt === 2 || ![408, 429, 500, 502, 503, 504].includes(response.status)) return response;
      await response.body?.cancel();
    } catch (error) {
      if (attempt === 2 || !(error instanceof TypeError) || options.signal?.aborted) throw error;
    }
    await pause(500 * 2 ** attempt + Math.floor(Math.random() * 250));
  }
}

export async function findMissing(objects, check) {
  const batches = [];
  for (let i = 0; i < objects.length; i += 32) batches.push(objects.slice(i, i + 32));
  const missing = new Set();
  await pool(batches, async (batch) => {
    const { checked, missing: indices } = await check(batch.map(({ key, contentType, size, sha256 }) => ({ key, contentType, size, sha256 })));
    assert.ok(checked === batch.length && Array.isArray(indices) && new Set(indices).size === indices.length &&
      indices.every((i) => Number.isInteger(i) && i >= 0 && i < checked), "Invalid R2 verification response");
    for (const index of indices) missing.add(batch[index].key);
  });
  return missing;
}

export async function verifyDelivery(checks, request, exactReceipt) {
  let challenged = 0;
  await pool(checks, async (asset) => {
    try {
      await verifyPublicReleaseAsset(asset, request, { range: asset.key.includes("/data/") });
    } catch (error) {
      if (!(error instanceof PublicAssetChallenge) || !exactReceipt) throw error;
      challenged++;
    }
  });
  return challenged;
}
