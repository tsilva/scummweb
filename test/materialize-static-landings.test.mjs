import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { materializeStaticLandings } from "../scripts/materialize-static-landings.mjs";
import { describePublicReleaseFile } from "../scripts/public-release-publication.mjs";
import { externalizeSocialCards } from "../scripts/verify-public-release-assets.mjs";

const slug = "beneath-a-steel-sky";
const landing = `/${slug}`;
const html = "<!doctype html><title>Beneath a Steel Sky</title>";
const rsc = '0:["flight payload"]\n';
const vary = "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch";

function fixture(t, { expiration = false, missingSegment = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "scummweb-static-landings-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const nextDir = join(root, ".next");
  const outputDir = join(root, ".vercel", "output");
  const functions = join(outputDir, "functions");
  function write(path, content) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  }
  write(join(nextDir, "prerender-manifest.json"), {
    routes: {
      "/": { initialRevalidateSeconds: false },
      "/compatibility": { initialRevalidateSeconds: false },
      [landing]: { srcRoute: "/[gameSlug]", initialRevalidateSeconds: false },
      [`${landing}/play`]: { srcRoute: "/[gameSlug]/play", initialRevalidateSeconds: false },
    },
    dynamicRoutes: { "/[gameSlug]": { fallback: false }, "/[gameSlug]/play": { fallback: false } },
  });
  const runtime = join(functions, "[gameSlug].func");
  write(join(runtime, "index.js"), "export default run;");
  mkdirSync(join(functions, "[gameSlug]"));
  symlinkSync("../[gameSlug].func", join(functions, "[gameSlug]/play.func"), "dir");
  write(join(outputDir, "static", "index.html"), "<title>Legacy runtime</title>");
  write(join(outputDir, "config.json"), {
    version: 3,
    overrides: { "404.html": { path: "404" } },
    routes: [{ src: "^/([^/]+)$", dest: "/$1.rsc", continue: true }, { handle: "filesystem" }, { handle: "error" }],
  });
  for (const page of ["index", "compatibility", slug, `${slug}/play`]) {
    write(join(nextDir, "server", "app", `${page}.html`), html);
    write(join(nextDir, "server", "app", `${page}.rsc`), rsc);
    write(join(nextDir, "server", "app", `${page}.meta`), { segmentPaths: ["/_full", "/$d$gameSlug/__PAGE__"] });
    const files = {
      [page]: html,
      [`${page}.rsc`]: rsc,
      [`${page}.segments/_full.segment.rsc`]: rsc,
      [`${page}.segments/$d$gameSlug/__PAGE__.segment.rsc`]: `0:["${page} segment"]\n`,
    };
    for (const [route, content] of Object.entries(files)) {
      if (missingSegment && route.includes("__PAGE__")) continue;
      const path = join(functions, route);
      const fallback = `${route.split("/").at(-1)}.prerender-fallback.${route === page ? "html" : "rsc"}`;
      write(join(dirname(path), fallback), content);
      write(`${path}.prerender-config.json`, {
        type: "Prerender",
        expiration,
        fallback: { type: "FileFsRef", fsPath: fallback },
        initialHeaders: route.includes(".segments/") ? { vary, "x-nextjs-postponed": "2" } : { vary },
      });
      symlinkSync(relative(dirname(path), runtime), `${path}.func`, "dir");
    }
  }
  return { nextDir, outputDir, functions };
}

test("publishes static HTML and navigation payloads without duplicating identical RSC", (t) => {
  const { nextDir, outputDir, functions } = fixture(t);
  assert.deepEqual(materializeStaticLandings({ nextDir, outputDir }), { pages: 4, navigationFiles: 5, navigationAliases: 7 });
  assert.equal(readFileSync(join(outputDir, "static", `${slug}.html`), "utf8"), html);
  assert.equal(readFileSync(join(outputDir, "static", `${slug}/play.html`), "utf8"), html);
  assert.equal(readFileSync(join(outputDir, "static", "scummweb-index.html"), "utf8"), html);
  assert.match(readFileSync(join(outputDir, "static", "index.html"), "utf8"), /Legacy runtime/);
  assert.equal(readFileSync(join(outputDir, "static", "index.rsc"), "utf8"), rsc);
  assert.ok(!existsSync(join(functions, `${slug}.segments`)));
  assert.ok(!existsSync(join(functions, `${slug}.func`)));
  assert.ok(existsSync(join(functions, "[gameSlug].func", "index.js")));
  assert.ok(!existsSync(join(functions, "[gameSlug]", "play.func")));
  const config = JSON.parse(readFileSync(join(outputDir, "config.json"), "utf8"));
  assert.deepEqual(config.overrides[`${slug}.html`], { path: slug });
  assert.deepEqual(config.overrides["index.rsc"], { contentType: "text/x-component" });
  const filesystem = config.routes.findIndex(({ handle }) => handle === "filesystem");
  const alias = `${landing}.segments/_full.segment.rsc`;
  assert.equal(config.routes[filesystem + 1].dest, "/index.rsc");
  assert.match(alias, new RegExp(config.routes[filesystem + 1].src));
  const pageSegment = `${landing}.segments/$d$gameSlug/__PAGE__.segment.rsc`;
  assert.ok(config.routes.slice(0, filesystem).some((route) =>
    route.headers?.["x-nextjs-postponed"] === "2" && new RegExp(route.src).test(pageSegment)));
});

test("rejects regenerating pages and missing segments before writing static files", (t) => {
  for (const [options, expected] of [[{ expiration: 60 }, /Unexpected Vercel prerender/],
    [{ missingSegment: true }, /Incomplete Vercel navigation segments/]]) {
    const { nextDir, outputDir, functions } = fixture(t, options);
    assert.throws(() => materializeStaticLandings({ nextDir, outputDir }), expected);
    assert.ok(!existsSync(join(outputDir, "static", "scummweb-index.html")));
    assert.ok(existsSync(join(functions, `${slug}.prerender-config.json`)));
  }
});

test("removes staged social-card copies and redirects direct URLs and Next.js aliases", async (t) => {
  const { outputDir } = fixture(t);
  const source = `social-cards/${slug}-${"a".repeat(64)}.jpg`;
  const path = join(outputDir, "static", source);
  const body = "social image";
  mkdirSync(dirname(path));
  writeFileSync(path, body);
  const asset = describePublicReleaseFile(`/${source}`, body);
  const route = {
    src: `^/${slug}/social-card\\.png(?:/)?(?<rscsuff>\\.rsc|\\.segments/.+\\.segment\\.rsc)?$`,
    dest: `/${source}$rscsuff`,
    check: true,
  };
  const configPath = join(outputDir, "config.json");
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(configPath, "utf8")),
    routes: [{ handle: "filesystem" }, route],
  }));
  assert.deepEqual(await externalizeSocialCards(outputDir, [{ source, ...asset }]), { files: 1, bytes: body.length });
  assert.ok(!existsSync(path));
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const redirects = config.routes.filter(({ status }) => status === 307);
  assert.equal(redirects.length, 2);
  for (const [index, path] of [`/${source}`, `/${slug}/social-card.png`].entries()) {
    assert.match(path, new RegExp(redirects[index].src));
    assert.equal(redirects[index].headers.Location, asset.url);
  }
});
