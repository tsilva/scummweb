import assert from "node:assert/strict";
import test from "node:test";
import { artworkObjectUrl } from "../lib/artwork-storage.mjs";
import { legacyAssetRoutes, retiredArtwork } from "../scripts/legacy-asset-routes.mjs";
import { socialCardRoutes } from "../scripts/verify-public-release-assets.mjs";
import { publicReleaseAsset } from "../lib/public-release-assets.mjs";

const file = source => ({ source, sha256: "f".repeat(64), ...publicReleaseAsset("/" + source, "f".repeat(64)) });
const matches = (routes, path) => routes.filter(route => new RegExp(route.src).test(path));

test("retired paths use exact published targets without masking unrelated 404s", () => {
  const files = [file("manifest.json"), file("brand/web-seo/apple-touch-icon.png")];
  const routes = legacyAssetRoutes(files);
  assert.equal(routes.length, retiredArtwork.length + 2);
  assert.ok(!routes[0].headers["Cloudflare-CDN-Cache-Control"]);
  assert.equal(matches(routes, "/beneath-a-steel-sky/manifest.json")[0].headers.Location, files[0].url);
  assert.equal(matches(routes, "/apple-touch-icon-precomposed.png")[0].headers.Location, files[1].url);
  const recovered = "/launcher/responsive/sheila-rae-the-brave-scummweb-generated-2026-11-07-r1-hero-1280.webp";
  assert.equal(matches(routes, recovered)[0].headers.Location, artworkObjectUrl(recovered));
  for (const suffix of [".bak", "/", ".jpg"]) assert.deepEqual(matches(routes, recovered + suffix), []);
  for (const probe of ["/.well-known/assetlinks.json", "/.well-known/traffic-advice", "/about", "/contact"]) {
    assert.deepEqual(matches(routes, probe), []);
  }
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

test("retired social previews resolve only for their exact historic version", () => {
  for (const [slug, digest] of [
    ["beneath-a-steel-sky", "5f752d1fd44010106f0ba7f6933c04bd8c82d22c44ddf4b81c2cc26f5a165c57"],
    ["grim-fandango-demo", "ddb60a337d56f287f28248a9d0dbf32e30d06c033a1ce6dac6cf013e397f8ff3"],
  ]) {
    const current = file("social-cards/" + slug + "-" + "a".repeat(64) + ".jpg");
    const routes = socialCardRoutes([], [current]);
    const old = "/social-cards/" + slug + "-" + digest + ".jpg";
    const [redirect] = matches(routes, old);
    assert.equal(redirect.headers.Location, current.url);
    assert.equal(redirect.headers["Cloudflare-CDN-Cache-Control"], "public, max-age=86400");
    assert.equal(matches(routes, old.replace(digest, "f".repeat(64))).length, 0);
  }
});

test("retired launcher artwork redirects only exact paths to matching R2 objects", () => {
  const routes = legacyAssetRoutes([file("manifest.json"), file("brand/web-seo/apple-touch-icon.png")]);
  const images = routes.filter(route => route.headers.Location.includes("/artwork/"));
  assert.equal(images.length, 162);
  assert.equal(new Set(retiredArtwork).size, images.length);
  assert.equal(retiredArtwork.filter(p => p.endsWith(".png")).length, 7);
  for (const route of images) {
    const path = new URL(route.headers.Location).pathname.split("/").at(-1);
    const candidates = ["/launcher/" + path, "/launcher/responsive/" + path, "/launcher/optimized/" + path];
    const found = candidates.filter(name => matches(routes, name).length);
    assert.equal(found.length, 1);
    const [name] = found;
    assert.equal(matches(routes, name).length, 1);
    assert.equal(route.status, 307);
    assert.equal(route.headers.Location, artworkObjectUrl(name));
    assert.equal(route.headers["Cache-Control"], "no-cache");
    assert.equal(route.headers["Cloudflare-CDN-Cache-Control"], "public, max-age=86400");
    for (const invalid of [name + ".bak", name.replace(".", "X"), name + "/"]) {
      assert.deepEqual(matches(routes, invalid), []);
    }
  }
  for (const path of [
    "/launcher/retro-made-rodney-shot.webp", "/launcher/responsive/retro-local-road-shot-640.webp",
    "/launcher/responsive/msastrochicken-scummweb-generated-2026-11-06-r1-hero-640.webp",
    "/launcher/responsive/putt-putt-travels-through-time-scummweb-generated-2026-11-07-r1-hero-640.webp",
    "/launcher/optimized/drascula-shot-2.webp",
    "/launcher/responsive/neverhood-scummweb-generated-2026-11-05-r1-hero-640.webp",
    "/launcher/responsive/kyra2-scummweb-generated-2026-11-05-r2-hero-1280.webp",
    "/launcher/responsive/lsl7-scummweb-generated-2026-11-05-r1-hero-1280.webp",
    "/launcher/responsive/myst-scummweb-generated-2026-11-06-r1-cover-480.webp",
    "/launcher/gk1-scummweb-generated-2026-11-06-r1-hero.webp",
    "/launcher/lsl7-scummweb-generated-2026-11-05-r1-hero.webp",
    "/launcher/responsive/indiana-jones-and-the-fate-of-atlantis-demo-shot-3-480.webp",
  ]) {
    assert.equal(matches(routes, path)[0].headers.Location, artworkObjectUrl(path));
  }
});

test("only sealed public image copies leave the prebuilt artifact", async t => {
  const { mkdir, mkdtemp, writeFile, readFile, rm, access } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { dirname, join } = await import("node:path");
  const { externalizeImages, publicImages } = await import("../scripts/verify-public-release-assets.mjs");
  const { sha256Of, writeReleaseObject } = await import("../scripts/public-release-publication.mjs");
  const output = await mkdtemp(join(tmpdir(), "scummweb-images-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const fixture = source => Buffer.from("fixture for " + source);
  const files = [];
  const config = join(output, "config.json");
  const overrides = { "game-progress/v1.mjs": {} };
  for (const source of publicImages) {
    const data = fixture(source);
    const sha256 = sha256Of(data);
    const file = { source, sha256, sourceSha256: sha256, size: data.length, ...publicReleaseAsset("/" + source, sha256) };
    const path = join(output, "static", source);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
    await writeReleaseObject(output, file, data);
    overrides[source] = {};
    files.push(file);
  }
  await writeFile(config, JSON.stringify({ routes: [{ handle: "filesystem" }], overrides }));
  const run = () => externalizeImages(output, output, files);
  await assert.rejects(() => externalizeImages(output, output, files.slice(1)), /Missing/);
  const last = files.at(-1);
  await writeFile(join(output, last.key), "wrong bytes");
  await assert.rejects(run, /Changed publication/);
  await access(join(output, "static", files[0].source));
  await writeFile(join(output, last.key), fixture(last.source));
  await assert.rejects(() => externalizeImages(output, output, [...files.slice(0,-1), {...last, url:"https://example.org"}]), /Mismatched/);
  assert.equal(await run(), files.reduce((total, file) => total + file.size, 0));
  const result = JSON.parse(await readFile(config, "utf8"));
  assert.deepEqual(Object.keys(result.overrides), ["game-progress/v1.mjs"]);
  assert.deepEqual(result.routes.pop(), { handle: "filesystem" });
  for (const file of files) {
    await assert.rejects(access(join(output, "static", file.source)), { code: "ENOENT" });
    const [route] = matches(result.routes, "/" + file.source);
    assert.equal(route.status, 307);
    assert.equal(route.headers.Location, file.url);
    assert.equal(route.headers["Cache-Control"], "no-cache");
  }
  assert.equal(matches(result.routes, "/opengraph-image")[0].headers.Location,
    files.find(file => file.source.endsWith(".jpg")).url);
  for (const path of ["/logoXsvg", "/logo.svg/other", "/game-progress/v1.mjs", "/brand/unknown.png"])
    assert.deepEqual(matches(result.routes, path), []);
});
