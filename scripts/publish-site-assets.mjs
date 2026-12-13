#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { immutableCacheControl, publicReleaseAsset } from "../lib/public-release-assets.mjs";
import { PublicAssetChallenge, sha256Of, verifyPublicReleaseAsset } from "./public-release-publication.mjs";

const publisher = "https://scummweb-site-asset-publisher.eng-tiago-silva.workers.dev";
const tokenAudience = publisher;

async function getIdentity(request = fetch, env = process.env) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  assert.ok(url.protocol === "https:" && url.hostname.endsWith(".actions.githubusercontent.com") &&
    !url.username && !url.password && !url.port, "Unexpected GitHub OIDC endpoint");
  url.searchParams.set("audience", tokenAudience);
  const response = await request(url, {
    headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
    redirect: "error", signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200, "GitHub refused the site-assets OIDC identity");
  const { value } = await response.json();
  assert.match(value, /^[\w-]+\.[\w-]+\.[\w-]+$/);
  return value;
}

export async function publishSiteAssets(directory, request = fetch, identity = getIdentity,
  verifiedManifest = process.env.SCUMMWEB_PUBLIC_VERIFIED_MANIFEST) {
  const manifest = await readFile(join(directory, "publication.json"));
  const manifestSha256 = sha256Of(manifest);
  const { objects } = JSON.parse(manifest);
  assert.ok(Array.isArray(objects) && objects.length >= 2 && objects.length <= 1024, "Invalid release asset count");
  const seen = new Set();
  for (const asset of objects) {
    const tail = asset.key?.match(/^site-assets\/[a-f0-9]{64}(\/.+)$/)?.[1];
    assert.ok(tail, "Asset outside the site-assets namespace");
    const address = publicReleaseAsset(tail, asset.sha256);
    assert.equal(asset.key, address.key);
    assert.equal(asset.url, address.url);
    assert.ok(!seen.has(asset.key) && Number.isSafeInteger(asset.size) &&
      asset.size >= 0 && asset.size <= 16 * 1024 * 1024, "Invalid size or duplicate release asset");
    assert.equal(asset.cacheControl, immutableCacheControl);
    seen.add(asset.key);
  }
  // Validate the full plan before making the first conditional write.
  for (let i = 0; i < objects.length; i += 4) {
    await Promise.all(objects.slice(i, i + 4).map(async (asset) => {
      const body = await readFile(join(directory, asset.key));
      assert.equal(body.byteLength, asset.size, asset.key);
      assert.equal(sha256Of(body), asset.sha256, asset.key);
    }));
  }
  let token;
  for (let i = 0; i < objects.length; i += 4) {
    if (i % 64 === 0) token = await identity(request);
    await Promise.all(objects.slice(i, i + 4).map(async (asset) => {
      const body = await readFile(join(directory, asset.key));
      assert.equal(sha256Of(body), asset.sha256, asset.key);
      const response = await request(`${publisher}/${asset.key}`, {
        method: "PUT", body, redirect: "error",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": asset.contentType },
        signal: AbortSignal.timeout(60_000),
      });
      assert.ok([201, 204].includes(response.status), `Publisher returned ${response.status} for ${asset.key}`);
    }));
  }
  console.log(`Published and checked R2 metadata for ${objects.length} assets in manifest ${manifestSha256}.`);
  let challenged = 0;
  for (let i = 0; i < objects.length; i += 4) {
    await Promise.all(objects.slice(i, i + 4).map(async (asset) => {
      try {
        await verifyPublicReleaseAsset(asset, request, { range: asset.key.includes("/data/") });
      } catch (error) {
        if (!(error instanceof PublicAssetChallenge) || verifiedManifest !== manifestSha256) throw error;
        challenged += 1;
      }
    }));
  }
  if (challenged) console.log(`Used the matching public verification receipt for ${challenged} challenged checks.`);
  console.log(`Public verification passed for all ${objects.length} assets.`);
}

if (import.meta.main) {
  const [directory] = process.argv.slice(2);
  assert.ok(directory, "Usage: publish-site-assets.mjs RELEASE_ASSET_DIRECTORY");
  try {
    await publishSiteAssets(directory);
  } catch (error) {
    console.error(`ScummWEB asset publication stopped: ${error.message}`);
    process.exitCode = 1;
  }
}
