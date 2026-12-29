import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";

const gameRoutes = ["/[gameSlug]", "/[gameSlug]/play"];
const fixedRoutes = ["/", "/compatibility"];
const configSuffix = ".prerender-config.json";
const navigationHeaders = new Set(["vary", "x-nextjs-prerender", "x-nextjs-stale-time", "x-nextjs-postponed"]);
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

const literal = path => path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Group only slugs with identical sets of literal tails. A missing segment
// on one page must never acquire a header or an alias from a different page.
export function routePatterns(paths, suffix = "") {
  const bySlug = new Map();
  for (const path of paths) {
    const slug = path.match(/^[a-z0-9-]+/)[0];
    if (!bySlug.has(slug)) bySlug.set(slug, new Set());
    bySlug.get(slug).add(literal(path.slice(slug.length)));
  }
  const groups = new Map();
  for (const [slug, tails] of bySlug) {
    const tail = tails.size === 1 ? [...tails][0] : `(?:${[...tails].sort().join("|")})`;
    if (!groups.has(tail)) groups.set(tail, []);
    groups.get(tail).push(slug);
  }

  // Capture the complete page for /$1.rsc, excluding the fixed suffix.
  const patterns = [];
  const wrap = source => `^/(${source})${suffix}$`;
  let batch = "";
  for (const [tail, slugs] of groups) {
    let names = "";
    for (const slug of slugs) {
      const next = names ? names + "|" + slug : slug;
      if (wrap(batch + "(?:" + next + ")" + tail).length > 2500) {
        assert.ok(batch || names, "Oversized static route pattern");
        patterns.push(wrap(names ? batch + "(?:" + names + ")" + tail : batch.slice(0, -1)));
        batch = "";
        names = slug;
      } else {
        names = next;
      }
    }
    batch += "(?:" + names + ")" + tail + "|";
  }
  if (batch) patterns.push(wrap(batch.slice(0, -1)));
  assert.ok(patterns.every(pattern => pattern.length <= 2500), "Oversized static route pattern");
  return patterns;
}

function readPageAssets(nextDir, functionsDir, page) {
  const pageBase = join(nextDir, "server", "app", page);
  const segmentsDir = join(functionsDir, `${page}.segments`);
  const configs = [join(functionsDir, `${page}${configSuffix}`), join(functionsDir, `${page}.rsc${configSuffix}`)];
  const prefetch = join(functionsDir, `${page}.prefetch.rsc${configSuffix}`);
  if (existsSync(prefetch)) configs.push(prefetch);

  const { segmentPaths } = readJson(`${pageBase}.meta`);
  assert.ok(segmentPaths?.length, `Missing Next.js navigation segments for /${page}`);
  const segments = globSync(`**/*${configSuffix}`, { cwd: segmentsDir });
  assert.deepEqual(segments.toSorted(), segmentPaths.map((path) => `${path.slice(1)}.segment.rsc${configSuffix}`).toSorted(),
    `Incomplete Vercel navigation segments for /${page}`);
  configs.push(...segments.map((path) => join(segmentsDir, path)));

  return configs.map((path) => {
    const route = relative(functionsDir, path).split(sep).join("/").slice(0, -configSuffix.length);
    const { type, expiration, fallback, initialStatus = 200, initialHeaders = {} } = readJson(path);
    const file = typeof fallback === "string" ? fallback : fallback?.fsPath;
    assert.ok(type === "Prerender" && expiration === false && initialStatus === 200 && file && basename(file) === file,
      `Unexpected Vercel prerender configuration for /${route}`);
    const source = join(dirname(path), file);
    if (route === page || route === `${page}.rsc`) {
      const extension = route === page ? "html" : "rsc";
      assert.ok(readFileSync(source).equals(readFileSync(`${pageBase}.${extension}`)),
        `Vercel prerender differs from the Next.js build for /${route}`);
    }
    const headers = Object.entries(initialHeaders).filter(([name]) => navigationHeaders.has(name)).toSorted();
    return { route, source, headers, config: path };
  });
}

export function materializeStaticLandings({ nextDir = ".next", outputDir = ".vercel/output" } = {}) {
  const configPath = join(outputDir, "config.json");
  const config = readJson(configPath);
  const manifest = readJson(join(nextDir, "prerender-manifest.json"));
  const filesystem = config.routes?.findIndex(({ handle }) => handle === "filesystem");
  assert.ok(config.version === 3 && filesystem >= 0, "Invalid Vercel Build Output routing configuration");
  const functionsDir = join(outputDir, "functions");
  const staticDir = join(outputDir, "static");
  const pages = new Set(fixedRoutes.map((path) => {
    assert.equal(manifest.routes[path]?.initialRevalidateSeconds, false, `Expected a static page at ${path}`);
    return path.slice(1) || "index";
  }));
  const allRoutes = Object.entries(manifest.routes);
  const gamePagePaths = gameRoutes.map((pattern) => {
    assert.equal(manifest.dynamicRoutes?.[pattern]?.fallback, false, `${pattern} must have no runtime fallback`);
    const paths = allRoutes.filter(([, page]) => page.srcRoute === pattern).map(([path, page]) => {
      assert.ok(/^\/[a-z0-9][a-z0-9-]*(?:\/play)?$/.test(path) && page.initialRevalidateSeconds === false,
        `Expected a static game page at ${path}`);
      pages.add(path.slice(1));
      return path;
    });
    assert.ok(paths.length > 0, `No prerendered pages for ${pattern}`);
    return paths;
  });
  assert.deepEqual(gamePagePaths[0].toSorted(), gamePagePaths[1].map((path) => path.slice(0, -"/play".length)).toSorted(),
    "Build must prerender one launch page for each game landing");
  const assets = [...pages].flatMap((page) => readPageAssets(nextDir, functionsDir, page));
  const overrides = config.overrides ??= {};
  const payloads = new Map();
  const aliases = new Map();
  const headersByValue = new Map();

  for (const { route, source, headers } of assets) {
    if (headers.length) {
      const key = JSON.stringify(headers);
      if (!headersByValue.has(key)) headersByValue.set(key, { headers: Object.fromEntries(headers), paths: [] });
      headersByValue.get(key).paths.push(route);
    }
    const html = pages.has(route);
    const content = readFileSync(source);
    assert.ok(content.length > 0, `Empty Vercel prerender for /${route}`);
    // The runtime has its own public /index.html. Serve the app's root at /index.
    let filename = route === "index" ? "scummweb-index.html" : `${route}.html`;
    if (!html) {
      const digest = createHash("sha256").update(content).digest("hex");
      const existing = payloads.get(digest);
      if (existing) {
        if (!aliases.has(existing)) aliases.set(existing, []);
        aliases.get(existing).push(route);
        continue;
      }
      filename = route;
      payloads.set(digest, filename);
    }
    assert.ok(!Object.hasOwn(overrides, filename), `Existing Vercel override for ${filename}`);
    overrides[filename] = html ? { path: route } : { contentType: "text/x-component" };
    const destination = join(staticDir, filename);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, content, { flag: "wx" });
  }

  // Next's header-driven RSC rewrites run before the filesystem lookup.
  // Apply headers to those resolved paths, then resolve aliases on a filesystem miss.
  const headers = [...headersByValue.values()].flatMap(({ headers, paths }) =>
    routePatterns(paths).map((src) => ({ src, headers, continue: true })));
  const fullSegments = [];
  const rewrites = [...aliases].flatMap(([file, paths]) => {
    const page = file.endsWith(".rsc") ? file.slice(0, -".rsc".length) : null;
    const remaining = paths.filter((path) => {
      if (!pages.has(page) || path !== `${page}.segments/_full.segment.rsc`) return true;
      fullSegments.push(page);
      return false;
    });
    return routePatterns(remaining).map((src) => ({ src, dest: `/${file}`, check: true }));
  });
  rewrites.push(...routePatterns(fullSegments, "\\.segments/_full\\.segment\\.rsc").map((src) =>
    ({ src, dest: "/$1.rsc", check: true })));
  config.routes.splice(filesystem + 1, 0, ...rewrites);
  config.routes.splice(filesystem, 0, {
    src: "^/?$", dest: "/index", missing: [{ type: "header", key: "rsc", value: "1" }], continue: true,
  }, ...headers);

  for (const asset of assets) {
    rmSync(asset.config);
    rmSync(asset.source);
    rmSync(join(functionsDir, `${asset.route}.func`), { recursive: true, force: true });
  }
  for (const page of pages) {
    const segmentsDir = join(functionsDir, `${page}.segments`);
    const remaining = globSync("**/*", { cwd: segmentsDir, withFileTypes: true });
    assert.ok(remaining.every((entry) => entry.isDirectory()), `Unexpected function assets remain for /${page}`);
    rmSync(segmentsDir, { recursive: true, force: true });
  }
  // With fallback disabled, the Vercel builder can still emit unused aliases
  // for the dynamic launch template. The shared function serves other routes.
  for (const alias of ["[gameSlug]/play", "[gameSlug]/play.rsc"]) {
    assert.ok(!config.routes.some(({ dest }) => dest?.startsWith(`/${alias}`)) &&
      !existsSync(join(functionsDir, `${alias}${configSuffix}`)), `Unexpected runtime fallback at /${alias}`);
    rmSync(join(functionsDir, `${alias}.func`), { recursive: true, force: true });
  }
  writeFileSync(configPath, `${JSON.stringify(config)}\n`);
  return { pages: pages.size, navigationFiles: payloads.size, navigationAliases: assets.length - pages.size - payloads.size };
}

if (import.meta.main) {
  const { pages, navigationFiles, navigationAliases } = materializeStaticLandings();
  console.log(`Published ${pages} static pages and ${navigationFiles} navigation files with ${navigationAliases} aliases.`);
}
