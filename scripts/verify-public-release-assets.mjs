#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describePublicReleaseFile, sha256Of, verifyPublicReleaseAsset, writeReleaseObject } from "./public-release-publication.mjs";
import { immutableCacheControl, publicReleaseAsset } from "../lib/public-release-assets.mjs";
import { imageRedirectHeaders, legacyAssetRoutes, pastCardPath } from "./legacy-asset-routes.mjs";

const catalogMime = "application/json; charset=utf-8";

// Keep the full set of Next aliases for development. In the verified R2
// artifact all three paths terminate at the same content-addressed URL.
export function socialCardRoutes(routes, cards) {
  const targets = new Map();
  for (const { source, url, sha256 } of cards) {
    const path = "/" + source;
    assert.equal(url, publicReleaseAsset(path, sha256).url, "Unexpected social-card URL");
    assert.ok(!targets.has(path), "Duplicate social-card path");
    const old = pastCardPath(path);
    const paths = old ? [path, old] : [path];
    targets.set(path, { url, paths: paths.map(value => value.replaceAll(".", "\\.")) });
  }
  const remaining = routes.filter((route) => {
    const target = targets.get(route.dest?.replace(/\$rscsuff$/, ""));
    if (!target) return true;
    const src = route.src.replaceAll("\\/", "/")
      .replace("(?<rscsuff>\\.rsc|\\.segments/.+\\.segment\\.rsc)?", "")
      .replace("(?<rscsuff>\\.rsc)?", "");
    // Never move a broad or conditional rewrite ahead of normal routing.
    assert.ok(!route.has?.length && !route.missing?.length && /^\^\/[a-z0-9-]+\/(?:social-card\\\.png|opengraph-image)(?:\(\?:\/\)\?)?\$$/.test(src),
      "Unexpected social-card alias: " + src);
    target.paths.push(src.slice(1, -1));
    return false;
  });
  const redirects = Array.from(targets.values(), ({ url, paths }) => ({
    src: "^(?:" + paths.join("|") + ")$",
    status: 307,
    headers: imageRedirectHeaders(url),
  }));
  return [...redirects, ...remaining];
}

export async function externalizeSocialCards(output, files, extraRoutes = []) {
  const configPath = join(output, "config.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const staticDir = join(output, "static");
  const cardsDir = join(staticDir, "social-cards");
  assert.equal(await realpath(cardsDir), resolve(await realpath(staticDir), "social-cards"),
    "Expected a staged social-card directory");
  const cards = files.filter(({ source }) => /^social-cards\/[\w-]+-[a-f0-9]{64}\.jpg$/.test(source));
  assert.ok(cards.length > 0, "Missing published social cards");
  const previous = config.routes.length;
  config.routes = socialCardRoutes(config.routes, cards);
  console.log("Social card redirects:", cards.length, "aliases folded:", previous + cards.length - config.routes.length);
  config.routes.unshift(...extraRoutes);
  for (const { source } of cards) {
    if (config.overrides) delete config.overrides[source];
    await unlink(join(staticDir, source));
  }
  await writeFile(configPath, JSON.stringify(config) + "\n");
  return { files: cards.length, bytes: cards.reduce((sum, { size }) => sum + size, 0) };
}

// The manifest and game progress module have separate compatibility contracts.
export const previewImage = "brand/web-seo/og-image-1200x630.jpg";
export const publicImages = [
  "brand/icon/icon-1024.png",
  "brand/in-app-browser-doorway.webp",
  "brand/logo/logo-1024.png",
  "brand/logo/logo-nav-142.png",
  "brand/web-seo/android-chrome-192.png",
  "brand/web-seo/android-chrome-512.png",
  "brand/web-seo/android-chrome-maskable-512.png",
  "brand/web-seo/apple-touch-icon.png",
  "brand/web-seo/favicon/favicon-16.png",
  "brand/web-seo/favicon/favicon-32.png",
  "brand/web-seo/favicon/favicon-48.png",
  "brand/web-seo/favicon/favicon.ico",
  "brand/web-seo/favicon/favicon.svg",
  previewImage,
  "favicon.ico",
  "favicon.svg",
  "logo-nav.png",
  "logo.svg",
  "scummvm-192.png",
  "scummvm-512.png",
  "scummvm-maskable-512.png"
];

export function publicImageRoute(source, url) {
  const aliases = source === previewImage ? "|/opengraph-image/?" : "";
  return {
    src: "^(?:/" + source.replaceAll(".", "\\.") + aliases + ")$",
    status: 307,
    headers: source === previewImage ? imageRedirectHeaders(url) : { Location: url, "Cache-Control": "no-cache" },
  };
}

export async function externalizeImages(output, directory, files) {
  const configPath = join(output, "config.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const root = await realpath(join(output, "static"));
  const redirects = [];
  let bytes = 0;
  // Validate the entire set before changing the disposable Vercel artifact.
  for (const source of publicImages) {
    const matches = files.filter(file => file.source === source);
    assert.equal(matches.length, 1, "Missing or duplicate image: " + source);
    const file = matches[0];
    const path = join(root, source);
    assert.equal(await realpath(path), path);
    const data = await readFile(path);
    const digest = sha256Of(data);
    const { key, url } = publicReleaseAsset("/" + source, digest);
    assert.ok(file.sha256 === digest && file.sourceSha256 === digest && file.size === data.length &&
      file.url === url && file.key === key, "Mismatched image: " + source);
    assert.equal(sha256Of(await readFile(join(directory, key))), digest, "Changed publication: " + source);
    redirects.push(publicImageRoute(source, url));
    bytes += data.length;
  }
  config.routes.unshift(...redirects);
  for (const source of publicImages) {
    if (config.overrides) delete config.overrides[source];
    await unlink(join(root, source));
  }
  await writeFile(configPath, JSON.stringify(config) + "\n");
  return bytes;
}

async function catalogFiles() {
  const { getCompatibilitySnapshot, getGalleryArtworkSnapshot, getSharedCatalogSnapshot } = await import("../app/shared-catalog-data.js");
  return [getGalleryArtworkSnapshot(), getSharedCatalogSnapshot(), getCompatibilitySnapshot()].map(({ body, ...asset }) => ({
    ...asset, body, size: Buffer.byteLength(body), contentType: catalogMime, cacheControl: immutableCacheControl,
  }));
}

export function verifyNoticeLinks(hashes, objects) {
  const staged = new Map(objects.map(asset => [asset.key, asset]));
  for (const [path, hash] of Object.entries(hashes)) {
    if (!path.startsWith("/launcher/notices/")) continue;
    const { key, url } = publicReleaseAsset(path, hash);
    const file = staged.get(key);
    assert.ok(file?.url === url && file.sha256 === hash && file.contentType === "text/plain" &&
      file.cacheControl === immutableCacheControl, "Missing or changed notice: " + path);
  }
}

async function stageRelease(output, directory) {
  const objects = [];
  const full = process.env.SCUMMWEB_IMMUTABLE_CATALOG === "all";
  let siteFiles;
  if (full) {
    siteFiles = JSON.parse(await readFile(join(directory, "site-files.json"), "utf8"));
    for (const { source, sourceSha256, ...file } of siteFiles) {
      const bytes = await readFile(join(output, "static", source));
      assert.equal(sha256Of(bytes), sourceSha256, `Staged public asset changed during build: ${source}`);
      objects.push(file);
    }
  } else {
    await mkdir(directory);
  }
  for (const { body, ...asset } of await catalogFiles()) {
    await writeReleaseObject(directory, asset, body);
    objects.push(asset);
  }
  if (output) {
    const { externalizeRuntime } = await import("./externalize-runtime.mjs");
    const addRuntimeFile = async (path, body) => {
      const asset = describePublicReleaseFile(path, body);
      await writeReleaseObject(directory, asset, body);
      objects.push(asset);
      return asset.url;
    };
    await externalizeRuntime(output, undefined, full ? addRuntimeFile : undefined);
    if (full) {
      verifyNoticeLinks(JSON.parse(process.env.SCUMMWEB_PUBLIC_FILE_HASHES), objects);
      const imageBytes = await externalizeImages(output, directory, siteFiles);
      console.log("Matched public image bytes removed behind exact redirects:", imageBytes);
      // The pinned shared workflow appends Next files after this base plan.
      const { files, bytes } = await externalizeSocialCards(output, siteFiles, legacyAssetRoutes(siteFiles));
      console.log(`Matched ${files} staged social cards. Removed ${bytes} duplicate bytes behind legacy redirects.`);
    }
  }
  await writeFile(join(directory, "publication.json"), JSON.stringify({ objects }, null, 2) + "\n", { flag: "wx" });
  console.log(`Exported ${objects.length} immutable public objects to ${directory}`);
}

if (import.meta.main) {
  const [command, directory, stagedOutput] = process.argv.slice(2);
  if (process.env.SCUMMWEB_IMMUTABLE_CATALOG === "all" && command === "--stage") {
    process.env.SCUMMWEB_PUBLIC_FILE_HASHES = await readFile(".vercel/public-file-hashes.json", "utf8");
  }
  if (command === "--export" && directory) {
    await stageRelease(undefined, directory);
  } else if (command === "--stage" && directory && stagedOutput) {
    await stageRelease(stagedOutput, directory);
  } else if (command === "--verify-public" && directory) {
    const manifest = await readFile(join(directory, "publication.json"));
    const { objects } = JSON.parse(manifest);
    assert.ok(objects.length >= 2, "Missing public release assets");
    for (let i = 0; i < objects.length; i += 4) {
      await Promise.all(objects.slice(i, i + 4).map((asset) =>
        verifyPublicReleaseAsset(asset, fetch, { range: asset.key.includes("/data/") })));
    }
    console.log(`Verified ${objects.length} objects on the public R2 hostname.`);
    console.log(`SCUMMWEB_PUBLIC_VERIFIED_MANIFEST=${sha256Of(manifest)}`);
  } else {
    throw new Error("Usage: verify-public-release-assets.mjs --export NEW_DIRECTORY | --stage DIRECTORY STAGED_OUTPUT | --verify-public DIRECTORY");
  }
}
