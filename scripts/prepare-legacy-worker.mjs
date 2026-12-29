import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artworkObjectUrl, artworkStorage } from "../lib/artwork-storage.mjs";
import { retiredManifests } from "../lib/retired-manifests.mjs";
import { DEFAULT_GAMES_ORIGIN, DEFAULT_SITE_URL } from "../lib/site-config.mjs";
import { legacyAssetRoutes, retiredArtwork } from "./legacy-asset-routes.mjs";
import { preparePublicSiteAssets } from "./prepare-public-site-assets.mjs";
import { verifyPublicReleaseAsset } from "./public-release-publication.mjs";

// Changing the manifest or its icons requires a coordinated Worker rollout.
const manifestHash = "0537bd62b1fb76f0365cb697b2455f45c0bd296c2ffd146248d4629775f76596";

export async function workerEntries(verify = verifyPublicReleaseAsset) {
  const temp = await mkdtemp(join(tmpdir(), "scummweb-legacy-"));
  try {
    const { files } = await preparePublicSiteAssets("public", temp, { cards: {} });
    const manifest = files.find(file => file.source === "manifest.json");
    assert.equal(manifest.sha256, manifestHash, "Review the legacy Worker before changing the manifest");
    const { icons } = JSON.parse(await readFile(join(temp, manifest.key), "utf8"));
    await verify(manifest);
    for (const { src } of icons) {
      const icon = files.find(file => file.url === src);
      assert.ok(icon, "Unknown manifest icon");
      await verify(icon);
    }

    const entries = retiredManifests.map(path => [path, manifest.url]);
    assert.equal(artworkStorage.published, true);
    for (const path of retiredArtwork) {
      const { sha256, bytes, contentType } = artworkStorage.files[path];
      const url = artworkObjectUrl(path);
      assert.match(sha256, /^[a-f0-9]{64}$/);
      assert.equal(contentType, "image/webp");
      assert.equal(url, DEFAULT_GAMES_ORIGIN + "/artwork/" + sha256 + "/" + path.split("/").at(-1));
      await verify({ url, sha256, size: bytes, contentType });
      entries.push([path, url]);
    }
    const routes = legacyAssetRoutes(files);
    assert.equal(new Map(entries).size, entries.length);
    return entries.map(([path, target]) => {
      assert.match(path, /^\/(?:[a-z0-9-]+\/manifest\.json|launcher\/(?:(?:responsive|optimized)\/)?[a-z0-9-]+\.webp)$/);
      const matches = routes.filter(route => new RegExp(route.src).test(path));
      assert.equal(matches.length, 1);
      assert.equal(matches[0].headers.Location, target);
      return [DEFAULT_SITE_URL + path, target];
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const output = process.argv[2];
  assert.ok(output, "Usage: node scripts/prepare-legacy-worker.mjs NEW_DIRECTORY");
  const entries = await workerEntries();
  await mkdir(output);
  await copyFile("cloudflare/legacy-assets.mjs", join(output, "legacy-assets.mjs"));
  await writeFile(join(output, "index.mjs"),
    'import { legacyWorker } from "./legacy-assets.mjs";\nexport default legacyWorker(' +
    JSON.stringify(entries, null, 2) + ');\n');
  await writeFile(join(output, "wrangler.json"), JSON.stringify({
    name: "scummweb-legacy-assets", main: "index.mjs", compatibility_date: "2026-01-01",
    workers_dev: false, preview_urls: false, observability: { enabled: false },
    routes: entries.map(([pattern]) => ({ pattern, zone_name: "tsilva.eu" })),
  }, null, 2) + "\n");
  console.log("Verified " + entries.length + " exact redirects and all manifest icons.");
}
