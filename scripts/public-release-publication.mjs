import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { immutableCacheControl, publicReleaseAsset } from "../lib/public-release-assets.mjs";
import { nextType } from "../cloudflare/site-asset-publisher.mjs";
import { DEFAULT_GAMES_ORIGIN, DEFAULT_SITE_URL } from "../lib/site-config.mjs";

const types = {
  ".avif": "image/avif", ".css": "text/css", ".gif": "image/gif", ".ico": "image/x-icon",
  ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".js": "text/javascript", ".json": "application/json",
  ".ini": "text/plain", ".mjs": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".txt": "text/plain",
  ".wasm": "application/wasm", ".webmanifest": "application/manifest+json", ".webp": "image/webp",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".zip": "application/zip",
};

export const sha256Of = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function nextAddress(key, sha256, deploymentId) {
  const contentType = nextType(key);
  assert.ok(contentType && /^[a-f0-9]{64}$/.test(sha256), "Invalid Next asset");
  assert.match(deploymentId, /^gha-\d+-\d+$/);
  const query = contentType === "font/woff2" ? "v=" + sha256 : "dpl=" + deploymentId;
  return { key, url: DEFAULT_GAMES_ORIGIN + "/" + key + "?" + query, contentType };
}

export class PublicAssetChallenge extends Error {}

function assertUnchallenged(response, url) {
  if (response.status === 403 && response.headers.get("cf-mitigated") === "challenge") {
    throw new PublicAssetChallenge(`Cloudflare challenged verification for ${url}`);
  }
}

export function describePublicReleaseFile(path, bytes, type) {
  const sha256 = sha256Of(bytes);
  return {
    ...publicReleaseAsset(path, sha256),
    sha256, size: Buffer.byteLength(bytes),
    contentType: type ?? types[extname(path).toLowerCase()] ?? "application/octet-stream",
    cacheControl: immutableCacheControl,
  };
}

export async function writeReleaseObject(directory, file, bytes) {
  const path = join(directory, file.key);
  assert.equal(sha256Of(bytes), file.sha256, `Changed bytes for ${file.key}`);
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, bytes, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    assert.equal(sha256Of(await readFile(path)), file.sha256, `Conflicting bytes for ${file.key}`);
  }
}

export async function verifyPublicReleaseAsset(asset, request = fetch, { range = false } = {}) {
  const { url, sha256, size, contentType } = asset;
  const headers = { Origin: DEFAULT_SITE_URL };
  const response = await request(url, {
    redirect: "error", headers, signal: AbortSignal.timeout(45_000),
  });
  const verifyCors = (reply) => {
    const cors = reply.headers.get("access-control-allow-origin");
    assert.ok(cors === DEFAULT_SITE_URL || cors === "*", `Missing ScummWEB CORS access for ${url}`);
  };
  try {
    assertUnchallenged(response, url);
    assert.equal(response.status, 200, `Expected 200, received ${response.status} for ${url}`);
    verifyCors(response);
    assert.equal(response.headers.get("content-type")?.split(";")[0], contentType.split(";")[0], url);
    const cache = response.headers.get("cache-control")?.toLowerCase().split(",").map((part) => part.trim()) ?? [];
    assert.ok(immutableCacheControl.split(", ").every((directive) => cache.includes(directive)) &&
      cache.filter((directive) => directive.startsWith("max-age=")).length === 1 &&
      !cache.some((directive) => /^(?:private|no-store|no-cache|s-maxage)\b/.test(directive)),
    `Expected one-year immutable caching for ${url}`);
    const hash = createHash("sha256");
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      assert.ok(length <= size, `Oversized response for ${url}`);
      hash.update(chunk);
    }
    assert.equal(length, size, url);
    assert.equal(hash.digest("hex"), sha256, `Incorrect bytes for ${url}`);
  } finally {
    await response.body?.cancel().catch(() => {});
  }
  if (range && size > 1) {
    const reply = await request(url, {
      redirect: "error", headers: { ...headers, Range: "bytes=0-0" }, signal: AbortSignal.timeout(15_000),
    });
    try {
      assertUnchallenged(reply, url);
      verifyCors(reply);
      assert.equal(reply.status, 206, `Expected byte ranges for ${url}`);
      assert.equal(reply.headers.get("content-range"), `bytes 0-0/${size}`, url);
    } finally {
      await reply.body?.cancel().catch(() => {});
    }
  }
}
