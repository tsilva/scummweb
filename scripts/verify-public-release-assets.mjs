#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describePublicReleaseFile, sha256Of, verifyPublicReleaseAsset, writeReleaseObject } from "./public-release-publication.mjs";
import { immutableCacheControl } from "../lib/public-release-assets.mjs";

const catalogMime = "application/json; charset=utf-8";

export async function externalizeSocialCards(output, files) {
  const configPath = join(output, "config.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const staticDir = join(output, "static");
  const cardsDir = join(staticDir, "social-cards");
  assert.equal(await realpath(cardsDir), resolve(await realpath(staticDir), "social-cards"),
    "Expected a staged social-card directory");
  const cards = files.filter(({ source }) => /^social-cards\/[\w-]+-[a-f0-9]{64}\.jpg$/.test(source));
  assert.ok(cards.length > 0, "Missing published social cards");
  const byPath = new Map(cards.map((card) => [`/${card.source}`, card]));
  const redirect = (url) => ({ status: 307, headers: { Location: url, "Cache-Control": "no-cache" } });
  config.routes = config.routes.map((route) => {
    const card = byPath.get(route.dest?.replace(/\$rscsuff$/, ""));
    if (!card) return route;
    const src = route.src.replace("(?<rscsuff>\\.rsc|\\.segments/.+\\.segment\\.rsc)?", "");
    return { src, ...redirect(card.url) };
  });
  config.routes.unshift(...cards.map(({ source, url }) => ({
    src: `^/${source.replaceAll(".", "\\.")}$`, ...redirect(url),
  })));
  for (const { source } of cards) {
    if (config.overrides) delete config.overrides[source];
    await unlink(join(staticDir, source));
  }
  await writeFile(configPath, JSON.stringify(config) + "\n");
  return { files: cards.length, bytes: cards.reduce((sum, { size }) => sum + size, 0) };
}

async function catalogFiles() {
  const { getCompatibilitySnapshot, getGalleryArtworkSnapshot, getSharedCatalogSnapshot } = await import("../app/shared-catalog-data.js");
  return [getGalleryArtworkSnapshot(), getSharedCatalogSnapshot(), getCompatibilitySnapshot()].map(({ body, ...asset }) => ({
    ...asset, body, size: Buffer.byteLength(body), contentType: catalogMime, cacheControl: immutableCacheControl,
  }));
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
      if (process.env.SCUMMWEB_R2_NEXT === "1") {
        const { externalizeNext } = await import("./externalize-next.mjs");
        const next = await externalizeNext(output, directory);
        objects.push(...next);
        console.log("Published Next asset plan", next.length, "files", next.reduce((n, file) => n + file.size, 0), "bytes");
      }
      const { files, bytes } = await externalizeSocialCards(output, siteFiles);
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
