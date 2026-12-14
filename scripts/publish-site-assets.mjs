#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { immutableCacheControl, publicReleaseAsset } from "../lib/public-release-assets.mjs";
import { describePublicReleaseFile, sha256Of } from "./public-release-publication.mjs";
import { findMissing, pool, publicChecks, retryRequest, verifyDelivery } from "./site-asset-delivery.mjs";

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
  verifiedManifest = process.env.SCUMMWEB_PUBLIC_VERIFIED_MANIFEST, previous = []) {
  const started = Date.now();
  const manifest = await readFile(join(directory, "publication.json"));
  const manifestSha256 = sha256Of(manifest);
  const { objects } = JSON.parse(manifest);
  assert.ok(Array.isArray(objects) && objects.length >= 2 && objects.length <= 1024, "Invalid release asset count");
  const seen = new Set();
  for (const asset of objects) {
    const tail = asset.key?.match(/^site-assets\/[a-f0-9]{64}(\/.+)$/)?.[1];
    assert.ok(tail, "Asset outside the site-assets namespace");
    assert.deepEqual(Object.keys(asset).sort(), ["cacheControl", "contentType", "key", "sha256", "size", "url"]);
    assert.match(asset.contentType, /^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/i);
    const address = publicReleaseAsset(tail, asset.sha256);
    assert.equal(asset.key, address.key);
    assert.equal(asset.url, address.url);
    assert.ok(!seen.has(asset.key) && Number.isSafeInteger(asset.size) &&
      asset.size >= 0 && asset.size <= 16 * 1024 * 1024, "Invalid size or duplicate release asset");
    assert.equal(asset.cacheControl, immutableCacheControl);
    seen.add(asset.key);
  }
  // Validate the full plan before making the first conditional write.
  await pool(objects, async (asset) => {
    const body = await readFile(join(directory, asset.key));
    assert.equal(body.byteLength, asset.size, asset.key);
    assert.equal(sha256Of(body), asset.sha256, asset.key);
  });
  assert.deepEqual(Object.keys(JSON.parse(manifest)), ["objects"]);
  const record = describePublicReleaseFile("/publication.json", manifest);
  assert.ok(!seen.has(record.key));
  let token, expires = 0;
  const fetchWithRetry = (url, options) => retryRequest(request, url, options);
  async function send(path, method, contentType, body) {
    if (Date.now() >= expires) {
      expires = Date.now() + 120_000;
      token = identity(fetchWithRetry);
    }
    const response = await fetchWithRetry(publisher + "/" + path, {
      method, body, redirect: "error", signal: AbortSignal.timeout(60_000),
      headers: { Authorization: "Bearer " + await token, "Content-Type": contentType },
    });
    assert.ok(method === "POST" ? response.status === 200 : [201, 204].includes(response.status),
      `Publisher returned ${response.status} for ${path}`);
    return response;
  }
  const missing = await findMissing([...objects, record], async (batch) =>
    (await send("verify", "POST", "application/json", JSON.stringify(batch))).json());
  // Store the exact public dependency list independently of expiring CI artifacts.
  if (missing.delete(record.key)) await send(record.key, "PUT", record.contentType, manifest);
  const uploads = objects.filter((asset) => missing.has(asset.key));
  await pool(uploads, async (asset) => {
    const body = await readFile(join(directory, asset.key));
    assert.equal(sha256Of(body), asset.sha256, asset.key);
    await send(asset.key, "PUT", asset.contentType, body);
  });
  const exact = verifiedManifest === manifestSha256;
  const checks = publicChecks(objects, missing, exact ? objects : previous);
  const challenged = await verifyDelivery(checks, fetchWithRetry, exact);
  return {
    manifestSha256, assets: objects.length, reused: objects.length - uploads.length,
    uploaded: uploads.length, uploadedBytes: uploads.reduce((n, file) => n + file.size, 0),
    publicChecks: checks.length, challenged, elapsedMs: Date.now() - started,
  };
}

if (import.meta.main) {
  const [directory, previousFile] = process.argv.slice(2);
  assert.ok(directory, "Usage: publish-site-assets.mjs RELEASE_ASSET_DIRECTORY [VERIFIED_MANIFEST]");
  try {
    let previous = [];
    if (previousFile) {
      const prior = JSON.parse(await readFile(previousFile, "utf8"));
      assert.ok(Array.isArray(prior.objects), "Invalid prior publication receipt");
      previous = prior.objects;
    }
    const receipt = await publishSiteAssets(directory, fetch, getIdentity, undefined, previous);
    console.log(JSON.stringify(receipt));
    if (process.env.GITHUB_OUTPUT) {
      await appendFile(process.env.GITHUB_OUTPUT, `receipt=${JSON.stringify(receipt)}\n`);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `### R2 delivery\n\n    ${JSON.stringify(receipt)}\n`);
    }
  } catch (error) {
    console.error(`ScummWEB asset publication stopped: ${error.message}`);
    process.exitCode = 1;
  }
}
