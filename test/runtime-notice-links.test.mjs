import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { preparePublicSiteAssets } from "../scripts/prepare-public-site-assets.mjs";
import { describePublicReleaseFile } from "../scripts/public-release-publication.mjs";
import { verifyNoticeLinks } from "../scripts/verify-public-release-assets.mjs";

test("notice links resolve to the existing runtime publication and require identical staged files", async t => {
  const output = await mkdtemp(join(tmpdir(), "scummweb-notices-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const { hashes, files } = await preparePublicSiteAssets("public", output, { cards: {} });
  const notices = Object.keys(hashes).filter(path => path.startsWith("/launcher/notices/"));
  assert.ok(notices.includes("/launcher/notices/sky.txt"));
  assert.ok(!files.some(file => file.source.startsWith("launcher/notices/")));
  const assets = await Promise.all(notices.map(async path =>
    describePublicReleaseFile(path, await readFile("public" + path))));
  verifyNoticeLinks(hashes, assets);
  const [first, ...others] = assets;
  for (const replacement of [[], [{ ...first, sha256: "0".repeat(64) }], [{ ...first, contentType: "text/html" }],
    [{ ...first, cacheControl: "private" }], [{ ...first, url: "https://example.test/" }]]) {
    assert.throws(() => verifyNoticeLinks(hashes, [...others, ...replacement]), /Missing or changed notice/);
  }
  const old = process.env.SCUMMWEB_PUBLIC_FILE_HASHES;
  t.after(() => {
    if (old === undefined) delete process.env.SCUMMWEB_PUBLIC_FILE_HASHES;
    else process.env.SCUMMWEB_PUBLIC_FILE_HASHES = old;
  });
  process.env.SCUMMWEB_PUBLIC_FILE_HASHES = JSON.stringify(hashes);
  const { getGamePresentation } = await import("../app/game-presentation.js");
  const info = readmeHref => getGamePresentation({ target: "sky", readmeHref }).infoHref;
  for (const [i, path] of notices.entries()) assert.equal(info(path), assets[i].url);
  assert.equal(info("/launcher/notices/unpublished.txt"), "/launcher/notices/unpublished.txt");
  assert.equal(info(undefined), null);
});
