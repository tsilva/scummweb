#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { DEFAULT_SITE_URL } from "../lib/site-config.mjs";
import { describePublicReleaseFile, sha256Of, writeReleaseObject } from "./public-release-publication.mjs";

const rootFiles = [
  "favicon.ico", "favicon.svg", "logo-nav.png", "logo.svg",
  "scummvm-192.png", "scummvm-512.png", "scummvm-maskable-512.png",
];
const staticTypes = /\.(?:png|webp|avif|gif|jpg|jpeg|svg|ico)$/i;

export async function* walkPublicFiles(directory, relative) {
  for (const entry of (await readdir(join(directory, relative), { withFileTypes: true }))
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    const name = posix.join(relative, entry.name);
    if (entry.isDirectory()) yield* walkPublicFiles(directory, name);
    else if (entry.isFile()) yield name;
  }
}

export async function preparePublicSiteAssets(directory, output, socialCards) {
  const hashes = {};
  const urls = {};
  const files = [];
  async function add(name, transform, contentType) {
    const path = `/${name}`;
    const input = await readFile(join(directory, name));
    const bytes = transform ? transform(input) : input;
    const file = describePublicReleaseFile(path, bytes, contentType);
    await writeReleaseObject(output, file, bytes);
    hashes[path] = file.sha256;
    urls[path] = file.url;
    files.push({ ...file, source: name, sourceSha256: sha256Of(input) });
  }

  for (const name of rootFiles) await add(name);
  await add("game-progress/v1.mjs");
  // The runtime publisher already includes these bytes. Make the same
  // content addresses available when Next renders links before staging.
  for await (const name of walkPublicFiles(directory, "launcher/notices")) {
    if (/^launcher\/notices\/[\w-]+\.txt$/.test(name)) {
      hashes["/" + name] = sha256Of(await readFile(join(directory, name)));
    }
  }
  for await (const name of walkPublicFiles(directory, "brand")) {
    if (staticTypes.test(name)) await add(name);
  }
  for (const name of [...new Set(Object.values(socialCards.cards).map(({ file }) => file))].sort()) {
    assert.match(name, /^[\w-]+\.jpg$/);
    await add(`social-cards/${name}`);
  }
  await add("manifest.json", (bytes) => {
    const manifest = JSON.parse(bytes);
    const start = new URL(manifest.start_url, DEFAULT_SITE_URL);
    assert.equal(start.origin, DEFAULT_SITE_URL);
    return JSON.stringify({
      ...manifest,
      id: new URL(manifest.id || start.pathname + start.search, start).href,
      scope: new URL(manifest.scope || "/", start).href,
      start_url: start.href,
      icons: manifest.icons.map((icon) => {
        const path = new URL(icon.src, DEFAULT_SITE_URL).pathname;
        assert.ok(Object.hasOwn(urls, path), `Missing immutable manifest icon: ${path}`);
        return { ...icon, src: urls[path] };
      }),
    });
  }, "application/manifest+json");
  return { hashes, files };
}

if (import.meta.main) {
  const [output, hashesPath] = process.argv.slice(2);
  assert.ok(output && hashesPath, "Usage: prepare-public-site-assets.mjs NEW_OUTPUT HASHES_PATH");
  await mkdir(output);
  const socialCards = JSON.parse(await readFile("data/social-cards.json", "utf8"));
  const { hashes, files } = await preparePublicSiteAssets("public", output, socialCards);
  await mkdir(dirname(hashesPath), { recursive: true });
  await writeFile(hashesPath, JSON.stringify(hashes) + "\n");
  await writeFile(join(output, "site-files.json"), JSON.stringify(files) + "\n", { flag: "wx" });
}
