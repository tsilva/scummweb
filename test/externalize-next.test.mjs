import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { externalizeNext } from "../scripts/externalize-next.mjs";
import { sha256Of } from "../scripts/public-release-publication.mjs";

const origin = "https://games.scummweb.tsilva.eu/site-assets/next/_next/static/";
const font = "media/0123456789abcdef-s.1234abcd.woff2";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "scummweb-next-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const base = join(root, "static/_next/static");
  for (const dir of ["chunks", "media"]) await mkdir(join(base, dir), { recursive: true });
  const html = join(root, "static/scummweb-index.html");
  await writeFile(join(root, "config.json"), JSON.stringify({
    deploymentId: "gha-42-1",
    overrides: {
      "scummweb-index.html": { path: "index" },
      "compatibility.html": { path: "compatibility" },
      "game/play.html": { path: "game/play" },
    },
  }));
  await writeFile(html, '<html data-dpl-id="gha-42-1"><script src="' + origin + 'chunks/12341234.js?dpl=gha-42-1"></script>' +
    '<link href="' + origin + 'chunks/abcdefgh.css?dpl=gha-42-1">');
  await mkdir(join(root, "static/game"));
  await writeFile(join(root, "static/compatibility.html"), await readFile(html));
  await writeFile(join(root, "static/game/play.html"), await readFile(html));
  await writeFile(join(base, "chunks/12341234.js"), "example()");
  await writeFile(join(base, "chunks/abcdefgh.css"), "url(../" + font + "?dpl=gha-42-1)");
  await writeFile(join(base, font), "font");
  return { root, base, html };
}

test("Next packaging retains exact scripts and addresses fonts by content", async (t) => {
  const { root, base } = await fixture(t);
  await writeFile(join(base, "not-found.txt"), "Not Found");
  const files = await externalizeNext(root, root);
  assert.equal(files.length, 3);
  assert.equal(await readFile(join(base, "not-found.txt"), "utf8"), "Not Found");
  const byType = (type) => files.find((f) => f.contentType === type);
  const url = origin + font + "?v=" + sha256Of("font");
  assert.equal(byType("font/woff2").url, url);
  const css = byType("text/css");
  const rule = await readFile(join(root, css.key), "utf8");
  assert.equal(new URL(rule.slice(4, -1), css.url).href, url);
  assert.equal(byType("text/javascript").sha256, sha256Of("example()"));
  await assert.rejects(readFile(join(base, font)), { code: "ENOENT" });
});

test("unknown files, missing fonts or local URLs stop packaging before removal", async (t) => {
  for (const failure of ["map", "missing", "local"]) {
    const { root, base, html } = await fixture(t);
    if (failure === "map") await writeFile(join(base, "chunks/12341234.js.map"), "private");
    if (failure === "missing") await rm(join(base, font));
    if (failure === "local") await writeFile(html, '<html data-dpl-id="gha-42-1"><script src="/_next/static/chunks/12341234.js">');
    await assert.rejects(externalizeNext(root, root), /Unexpected|Unpublished/);
    assert.equal(await readFile(join(base, "chunks/12341234.js"), "utf8"), "example()");
  }
});

test("an old document, mixed chunks or missing CSS on a secondary page blocks publication", async (t) => {
  for (const [file, current, bad] of [
    ["compatibility.html", 'data-dpl-id="gha-42-1"', 'data-dpl-id="gha-41-1"'],
    ["game/play.html", "12341234.js?dpl=gha-42-1", "12341234.js?dpl=gha-41-1"],
    ["game/play.html", "abcdefgh.css?dpl=gha-42-1", "abcdefgh.css"],
    ["compatibility.html", "abcdefgh.css", "missing1.css"],
    ["game/play.html", "href=", "title="],
  ]) {
    const { root, html, base } = await fixture(t);
    await writeFile(join(root, "static", file), (await readFile(html, "utf8")).replace(current, bad));
    await assert.rejects(externalizeNext(root, root), /Wrong deployment|Unpublished|Expected R2/);
    assert.equal(await readFile(join(base, "chunks/12341234.js"), "utf8"), "example()");
  }
});
