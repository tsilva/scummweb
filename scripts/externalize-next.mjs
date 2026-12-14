import assert from "node:assert/strict";
import { readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nextType } from "../cloudflare/site-asset-publisher.mjs";
import { immutableCacheControl } from "../lib/public-release-assets.mjs";
import { nextAddress, sha256Of, writeReleaseObject } from "./public-release-publication.mjs";

const prefix = "site-assets/next/_next/static/";

// Run after the encrypted source-map handoff. Keep the framework's own
// chunk names and deployment query for the runtime and dynamic imports.
export async function externalizeNext(output, directory) {
  const configPath = join(output, "config.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const root = await realpath(join(output, "static"));
  const base = join(root, "_next/static");
  assert.equal(await realpath(base), base);
  const names = [];
  for (const dir of await readdir(base, { withFileTypes: true })) {
    // Vercel rewrites missing static requests to this generated 404 body.
    if (dir.name === "not-found.txt" && dir.isFile()) continue;
    assert.ok(dir.isDirectory(), "Unexpected Next asset directory entry: " + dir.name);
    for (const entry of await readdir(join(base, dir.name), { withFileTypes: true })) {
      const name = dir.name + "/" + entry.name;
      assert.ok(entry.isFile() && nextType(prefix + name), "Unexpected Next asset: " + name);
      names.push(name);
    }
  }
  const files = new Map();
  // Fonts first. The same bytes must keep the same browser URL across builds.
  for (const name of names.sort()) {
    if (!name.endsWith(".woff2")) continue;
    await stage(name, await readFile(join(base, name)));
  }
  async function stage(name, bytes) {
    const sha256 = sha256Of(bytes);
    const asset = {
      ...nextAddress(prefix + name, sha256, config.deploymentId),
      sha256, size: bytes.length, cacheControl: immutableCacheControl,
    };
    await writeReleaseObject(directory, asset, bytes);
    files.set(name, asset);
  }
  const fonts = new Set(files.keys());
  for (const name of names) {
    if (files.has(name)) continue;
    let bytes = await readFile(join(base, name));
    if (name.endsWith(".css")) {
      bytes = Buffer.from(bytes.toString().replace(/url\(([^)]*\.woff2[^)]*)\)/g, (_, url) => {
        const [font, query] = url.split("?");
        const target = font.slice(3);
        assert.ok(font.startsWith("../media/") && files.has(target) &&
          query === "dpl=" + config.deploymentId, "Unexpected font reference: " + url);
        fonts.delete(target);
        return "url(" + font + "?v=" + files.get(target).sha256 + ")";
      }));
    }
    await stage(name, bytes);
  }
  assert.equal(fonts.size, 0, "Unreferenced fonts");
  // The static page packager records every HTML route as a Vercel override.
  // Validate all of them against this build before removing local chunk copies.
  const urls = new Set(Array.from(files.values(), (asset) => asset.url));
  const pages = Object.entries(config.overrides ?? {})
    .filter(([name, entry]) => name === "scummweb-index.html" ||
      (name.endsWith(".html") && entry.path === name.slice(0, -5)))
    .map(([name]) => name);
  assert.ok(pages.includes("scummweb-index.html") && pages.includes("compatibility.html"),
    "Missing public HTML for Next asset verification");
  for (const name of pages) {
    assert.ok(!name.includes("..") && !name.startsWith("/"), "Invalid static page name");
    const html = await readFile(join(root, name), "utf8");
    assert.equal(html.match(/<html\b[^>]*\bdata-dpl-id="([^"]+)"/)?.[1], config.deploymentId,
      "Wrong deployment in " + name);
    const types = new Set();
    for (const [, url, type] of html.matchAll(/(?:href|src)="([^"]*\/_next\/static\/[^"]+?\.(js|css)(?:[?#][^"]*)?)"/g)) {
      assert.ok(urls.has(url), "Unpublished Next dependency in " + name + ": " + url);
      types.add(type);
    }
    assert.equal(types.size, 2, "Expected R2 scripts and stylesheets in " + name);
  }
  console.log("Verified Next assets for", pages.length, "static documents in", config.deploymentId);
  for (const name of names) {
    if (config.overrides) delete config.overrides["_next/static/" + name];
    await unlink(join(base, name));
  }
  await writeFile(configPath, JSON.stringify(config) + "\n");
  return [...files.values()];
}
