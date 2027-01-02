import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { get } from "node:https";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artworkObjectUrl, artworkStorage } from "../lib/artwork-storage.mjs";
import { retiredManifests } from "../lib/retired-manifests.mjs";
import { DEFAULT_GAMES_ORIGIN, DEFAULT_SITE_URL } from "../lib/site-config.mjs";
import { legacyAssetRoutes, retiredArtwork } from "./legacy-asset-routes.mjs";
import { preparePublicSiteAssets } from "./prepare-public-site-assets.mjs";
import { verifyPublicReleaseAsset } from "./public-release-publication.mjs";
import { previewImage, publicImageRoute } from "./verify-public-release-assets.mjs";

// Changing these files or the manifest icons requires a coordinated Worker rollout.
const manifestHash = "0537bd62b1fb76f0365cb697b2455f45c0bd296c2ffd146248d4629775f76596";
const previewHash = "64d093a31605192c5dc322bbd9e6ce98e0c65a89e84bb3d68ba24b1e1d1897de";

// Use the same identified HTTPS client as the fleet's public release probes.
// A redirect or challenge must reach the validator without a second request.
function readAsset(url, { headers, signal }) {
  return new Promise((resolve, reject) => {
    get(url, { headers, signal }, response => {
      const status = response.statusCode;
      if (status !== 200) response.destroy();
      resolve(new Response(status === 200 ? Readable.toWeb(response) : null,
        { status, headers: response.headers }));
    }).on("error", reject);
  });
}

export function verifyLegacyAsset(asset, request = readAsset) {
  const target = new URL(asset.url);
  assert.ok(target.origin === DEFAULT_GAMES_ORIGIN && !target.username && !target.password && !target.hash,
    "Unregistered legacy asset URL");
  return verifyPublicReleaseAsset(asset, (url, options) => request(url, {
    ...options,
    headers: { ...options.headers, "User-Agent": "ScummWEB-Release-Verification/1.0 (+https://github.com/tsilva/scummweb)" },
  }));
}

export async function workerEntries(verify = verifyLegacyAsset) {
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
    const preview = files.find(file => file.source === previewImage);
    assert.equal(preview?.sha256, previewHash, "Review the Worker before changing the social preview");
    await verify(preview);
    entries.push(["/opengraph-image", preview.url]);
    assert.equal(artworkStorage.published, true);
    for (const path of retiredArtwork) {
      const { sha256, bytes, contentType } = artworkStorage.files[path];
      const url = artworkObjectUrl(path);
      assert.match(sha256, /^[a-f0-9]{64}$/);
      assert.equal(contentType, path.endsWith(".png") ? "image/png" : "image/webp");
      assert.equal(url, DEFAULT_GAMES_ORIGIN + "/artwork/" + sha256 + "/" + path.split("/").at(-1));
      await verify({ url, sha256, size: bytes, contentType });
      entries.push([path, url]);
    }
    const routes = legacyAssetRoutes(files);
    routes.push(publicImageRoute(previewImage, preview.url));
    assert.equal(new Map(entries).size, entries.length);
    return entries.map(([path, target]) => {
      assert.match(path, /^\/(?:opengraph-image|[a-z0-9-]+\/manifest\.json|launcher\/(?:(?:responsive|optimized)\/)?[a-z0-9-]+\.(?:webp|png))$/);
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
