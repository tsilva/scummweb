import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { materializeStaticLandings } from "../scripts/materialize-static-landings.mjs";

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
    routes: { [landing]: { srcRoute: "/[gameSlug]", initialRevalidateSeconds: false } },
    dynamicRoutes: { "/[gameSlug]": { fallback: false }, "/[gameSlug]/play": { fallback: null } },
  });
  write(join(nextDir, "server", "app", `${slug}.html`), html);
  write(join(nextDir, "server", "app", `${slug}.rsc`), rsc);
  write(join(nextDir, "server", "app", `${slug}.meta`), { segmentPaths: ["/_full", "/$d$gameSlug/__PAGE__"] });
  const runtime = join(functions, "[gameSlug].func");
  write(join(runtime, "index.js"), "export default run;");
  write(join(functions, "[gameSlug]", "play.prerender-config.json"), { expiration: 1 });
  write(join(outputDir, "config.json"), {
    version: 3,
    overrides: { "404.html": { path: "404" } },
    routes: [{ src: "^/([^/]+)$", dest: "/$1.rsc", continue: true }, { handle: "filesystem" }, { handle: "error" }],
  });
  const files = {
    [slug]: html,
    [`${slug}.rsc`]: rsc,
    [`${slug}.segments/_full.segment.rsc`]: rsc,
    [`${slug}.segments/$d$gameSlug/__PAGE__.segment.rsc`]: '0:["game segment"]\n',
  };
  for (const [route, content] of Object.entries(files)) {
    if (missingSegment && route.includes("__PAGE__")) continue;
    const path = join(functions, route);
    const fallback = route === slug ? `${slug}.prerender-fallback.html` : `${route.split("/").at(-1)}.prerender-fallback.rsc`;
    write(join(dirname(path), fallback), content);
    write(`${path}.prerender-config.json`, {
      type: "Prerender",
      expiration,
      fallback: { type: "FileFsRef", fsPath: fallback },
      initialHeaders: route.includes(".segments/") ? { vary, "x-nextjs-postponed": "2" } : { vary },
    });
    symlinkSync(relative(dirname(path), runtime), `${path}.func`, "dir");
  }
  return { nextDir, outputDir, functions };
}

test("publishes static HTML and navigation payloads without duplicating identical RSC", (t) => {
  const { nextDir, outputDir, functions } = fixture(t);
  assert.deepEqual(materializeStaticLandings({ nextDir, outputDir }), { landings: 1, navigationFiles: 2, navigationAliases: 1 });
  assert.equal(readFileSync(join(outputDir, "static", `${slug}.html`), "utf8"), html);
  assert.equal(readFileSync(join(outputDir, "static", `${slug}.rsc`), "utf8"), rsc);
  assert.ok(!existsSync(join(functions, `${slug}.segments`)));
  assert.ok(!existsSync(join(functions, `${slug}.func`)));
  assert.ok(existsSync(join(functions, "[gameSlug].func", "index.js")));
  assert.ok(existsSync(join(functions, "[gameSlug]", "play.prerender-config.json")));
  const config = JSON.parse(readFileSync(join(outputDir, "config.json"), "utf8"));
  assert.deepEqual(config.overrides[`${slug}.html`], { path: slug });
  assert.deepEqual(config.overrides[`${slug}.rsc`], { contentType: "text/x-component" });
  const filesystem = config.routes.findIndex(({ handle }) => handle === "filesystem");
  const alias = `${landing}.segments/_full.segment.rsc`;
  assert.equal(config.routes[filesystem + 1].dest, `${landing}.rsc`);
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
    assert.ok(!existsSync(join(outputDir, "static")));
    assert.ok(existsSync(join(functions, `${slug}.prerender-config.json`)));
  }
});
