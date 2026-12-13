import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import swc from "next/dist/build/swc/index.js";
import compatibility from "../data/game-compatibility.json" with { type: "json" };
import library from "../scummvm-shell/games.json" with { type: "json" };
import { getBundledGameLibrary } from "../lib/catalog.mjs";
import { buildCompatibilityPageEntries, filterCompatibilityEntries, getCompatibilitySummary } from "../lib/game-compatibility.mjs";
import { getRecognizedGames } from "../app/recognized-games.mjs";

const games = getRecognizedGames(getBundledGameLibrary(library).games);
const entries = buildCompatibilityPageEntries(compatibility.entries, games);

test("compatibility links cover every recognized game without changing recorded evidence", () => {
  assert.deepEqual(new Set(entries.filter((entry) => entry.href).map((entry) => entry.href)), new Set(games.map((game) => game.href)));
  for (const [index, entry] of compatibility.entries.entries()) {
    const { href, ...record } = entries[index];
    assert.deepEqual(record, entry);
  }
  const demo = entries.find((entry) => entry.href === "/the-secret-of-monkey-island-demo");
  assert.equal(demo.status, "startup-verified");
  assert.match(demo.edition, /DOS EGA demo/);
  assert.equal(entries.find((entry) => entry.href === "/the-secret-of-monkey-island").status, "startup-verified");
});

test("matching keeps engine identities and editions separate and does not fabricate ratings", () => {
  const games = [
    { familyId: "agi:pq1", displayTitle: "Police Quest", href: "/original" },
    { familyId: "sci:pq1sci", displayTitle: "Police Quest", href: "/remake" },
    { familyId: "scumm:monkey", displayTitle: "Monkey (Demo)", href: "/demo" },
  ];
  const source = [
    { gameId: "agi:pq1", title: "Police Quest", status: "startup-verified", edition: "Amiga.zip" },
    { gameId: "agi:pq1", title: "Police Quest", status: "startup-warning", edition: "DOS.zip" },
    { gameId: "sci:pq1sci", title: "Police Quest", status: "not-tested", upstreamRating: "Good" },
    { gameId: "scumm:monkey", title: "Monkey", status: "startup-verified", edition: "CD.zip" },
  ];
  const result = buildCompatibilityPageEntries(source, games);
  assert.deepEqual(result.slice(0, 4).map((entry) => entry.href), ["/original", "/original", "/remake", undefined]);
  assert.equal(result[4].href, "/demo");
  assert.equal(result[4].status, "not-tested");
  assert.equal(result[4].upstreamRating, undefined);
});

const componentUrl = new URL("../app/compatibility/compatibility-view.js", import.meta.url);
await swc.loadBindings();
const { code } = await swc.transform(await readFile(componentUrl, "utf8"), {
  filename: componentUrl.pathname, swcrc: false, configFile: false,
  module: { type: "commonjs" },
  jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
});
const compiled = { exports: {} };
const requireView = createRequire(componentUrl);
runInNewContext(code, { module: compiled, exports: compiled.exports, require(name) {
  if (name === "../styles/compatibility.css") return {};
  return requireView(name);
} });

test("legacy compatibility HTML contains every game link before any interaction", () => {
  const html = renderToStaticMarkup(createElement(compiled.exports.default, {
    entries, recordedOn: compatibility.recordedOn, upstreamReference: compatibility.upstreamReference, standalone: true,
  }));
  assert.match(html, /<h1 id="compatibility-page-title">Game compatibility<\/h1>/);
  for (const game of games) assert.ok(html.includes(`href="${game.href}"`), game.displayTitle);
  assert.match(html, /Search game compatibility/);
  assert.match(html, /Not yet tested/);
});

test("immutable compatibility HTML keeps the first entries and the full summary", () => {
  const initial = filterCompatibilityEntries(entries).slice(0, 24);
  const html = renderToStaticMarkup(createElement(compiled.exports.default, {
    entries: initial, entriesUrl: "/compatibility.json?v=sha", summary: getCompatibilitySummary(entries),
    recordedOn: compatibility.recordedOn, upstreamReference: compatibility.upstreamReference,
  }));
  assert.match(html, /24 entries shown/);
  assert.match(html, new RegExp(`All entries <span>${entries.length}</span>`));
  assert.match(html, /Load all compatibility entries/);
  const visible = new Set(initial.map(({ href }) => href));
  assert.doesNotMatch(html, new RegExp(`href="${games.find(({ href }) => !visible.has(href)).href}"`));
});

test("compatibility settings use the pinned catalog when available", async () => {
  const pageUrl = new URL("../app/compatibility/page.js", import.meta.url);
  const { code } = await swc.transform(await readFile(pageUrl, "utf8"), {
    filename: pageUrl.pathname, swcrc: false, configFile: false,
    module: { type: "commonjs" },
    jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
  });
  const page = { exports: {} };
  const catalog = [{ target: "sky", displayTitle: "Beneath a Steel Sky" }];
  const catalogUrl = "/catalog.json?v=sha";
  const entriesUrl = "/compatibility.json?v=sha";
  let immutable = false;
  const require = createRequire(pageUrl);
  runInNewContext(code, { module: page, exports: page.exports, require(name) {
    if (name.endsWith("/game-page-data")) return { getHomeShellData: () => ({ catalog }) };
    if (name.endsWith("/shared-catalog-data")) return {
      getCompatibilityEntries: () => entries,
      getCompatibilitySnapshotUrl: () => immutable ? entriesUrl : undefined,
      getImmutableSharedCatalogUrl: () => immutable ? catalogUrl : undefined,
    };
    if (name.endsWith("/home-shell")) return { default: function HomeShell() {} };
    if (name === "./compatibility-view") return {};
    return require(name);
  } });
  assert.equal(page.exports.default().props.catalog, catalog);
  immutable = true;
  const { props } = page.exports.default();
  assert.equal(props.catalog, undefined);
  assert.equal(props.catalogUrl, catalogUrl);
  assert.equal(props.children.props.children.props.entriesUrl, entriesUrl);
  assert.equal(props.children.props.children.props.entries.length, 24);
});
