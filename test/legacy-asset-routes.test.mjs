import assert from "node:assert/strict";
import test from "node:test";
import { artworkObjectUrl } from "../lib/artwork-storage.mjs";
import { legacyAssetRoutes } from "../scripts/legacy-asset-routes.mjs";
import { socialCardRoutes } from "../scripts/verify-public-release-assets.mjs";
import { publicReleaseAsset } from "../lib/public-release-assets.mjs";

const file = source => ({ source, sha256: "f".repeat(64), ...publicReleaseAsset("/" + source, "f".repeat(64)) });
const matches = (routes, path) => routes.filter(route => new RegExp(route.src).test(path));

test("retired paths use exact published targets without masking unrelated 404s", () => {
  const files = [file("manifest.json"), file("brand/web-seo/apple-touch-icon.png")];
  const routes = legacyAssetRoutes(files);
  assert.equal(routes.length, 26);
  assert.equal(matches(routes, "/beneath-a-steel-sky/manifest.json")[0].headers.Location, files[0].url);
  assert.equal(matches(routes, "/apple-touch-icon-precomposed.png")[0].headers.Location, files[1].url);
  const old = "/launcher/responsive/pajama-sam-2-publisher-portrait-cover-320.webp";
  assert.match(matches(routes, old)[0].headers.Location, /^https:\/\/games\.scummweb\.tsilva\.eu\/artwork\//);
  for (const path of [old + "x", "/unknown/manifest.json", "/apple-touch-iconXpng", "/manifest.json"]) {
    assert.equal(matches(routes, path).length, 0);
  }
  assert.throws(() => legacyAssetRoutes(files.slice(1)), /Missing published asset/);
  assert.throws(() => legacyAssetRoutes([{ ...files[0], url: "https://example.com/" }, files[1]]));
});

test("known former card revisions share the current exact redirect", () => {
  const card = file("social-cards/dreamweb-" + "a".repeat(64) + ".jpg");
  const routes = socialCardRoutes([], [card]);
  assert.equal(routes.length, 1);
  const old = "/social-cards/dreamweb-1e8e7eb571e37b4acf37bcd3cea05c7c262172d94543c780a87f24efc20198f3.jpg";
  assert.equal(matches(routes, old)[0].headers.Location, card.url);
  assert.equal(matches(routes, "/" + card.source)[0].headers.Location, card.url);
  assert.equal(matches(routes, old.replace("dreamweb", "other")).length, 0);
  assert.equal(matches(routes, old.replace("1e8e", "ffff")).length, 0);
});

test("retired launcher artwork redirects only exact paths to matching R2 objects", () => {
  const routes = legacyAssetRoutes([file("manifest.json"), file("brand/web-seo/apple-touch-icon.png")]);
  const images = routes.filter(route => route.headers.Location.includes("/artwork/"));
  assert.equal(images.length, 24);
  for (const route of images) {
    const path = new URL(route.headers.Location).pathname.split("/").at(-1);
    const candidates = ["/launcher/" + path, "/launcher/responsive/" + path];
    const found = candidates.filter(name => matches(routes, name).length);
    assert.equal(found.length, 1);
    const [name] = found;
    assert.equal(matches(routes, name).length, 1);
    assert.equal(route.status, 307);
    assert.equal(route.headers.Location, artworkObjectUrl(name));
    assert.equal(route.headers["Cache-Control"], "no-cache");
    for (const invalid of [name + ".bak", name.replace(".webp", "Xwebp"), name + "/"]) {
      assert.deepEqual(matches(routes, invalid), []);
    }
  }
  for (const path of ["/launcher/retro-made-rodney-shot.webp", "/launcher/responsive/retro-local-road-shot-640.webp"]) {
    assert.equal(matches(routes, path)[0].headers.Location, artworkObjectUrl(path));
  }
});
