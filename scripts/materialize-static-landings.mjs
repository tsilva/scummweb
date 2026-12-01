import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";

const landingRoute = "/[gameSlug]";
const configSuffix = ".prerender-config.json";
const navigationHeaders = new Set(["vary", "x-nextjs-prerender", "x-nextjs-stale-time", "x-nextjs-postponed"]);
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

function routePatterns(paths) {
  const patterns = [];
  let alternatives = [];
  let length = 0;
  for (const path of paths) {
    const source = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (length + source.length > 2500 && alternatives.length) {
      patterns.push(`^/(?:${alternatives.join("|")})$`);
      alternatives = [];
      length = 0;
    }
    alternatives.push(source);
    length += source.length + 1;
  }
  if (alternatives.length) patterns.push(`^/(?:${alternatives.join("|")})$`);
  return patterns;
}

function readLandingAssets(nextDir, functionsDir, slug) {
  const landingBase = join(nextDir, "server", "app", slug);
  const segmentsDir = join(functionsDir, `${slug}.segments`);
  const configs = [join(functionsDir, `${slug}${configSuffix}`), join(functionsDir, `${slug}.rsc${configSuffix}`)];
  const prefetch = join(functionsDir, `${slug}.prefetch.rsc${configSuffix}`);
  if (existsSync(prefetch)) configs.push(prefetch);

  const { segmentPaths } = readJson(`${landingBase}.meta`);
  assert.ok(segmentPaths?.length, `Missing Next.js navigation segments for /${slug}`);
  const segments = globSync(`**/*${configSuffix}`, { cwd: segmentsDir });
  assert.deepEqual(segments.toSorted(), segmentPaths.map((path) => `${path.slice(1)}.segment.rsc${configSuffix}`).toSorted(),
    `Incomplete Vercel navigation segments for /${slug}`);
  configs.push(...segments.map((path) => join(segmentsDir, path)));

  return configs.map((path) => {
    const route = relative(functionsDir, path).split(sep).join("/").slice(0, -configSuffix.length);
    const { type, expiration, fallback, initialStatus = 200, initialHeaders = {} } = readJson(path);
    const file = typeof fallback === "string" ? fallback : fallback?.fsPath;
    assert.ok(type === "Prerender" && expiration === false && initialStatus === 200 && file && basename(file) === file,
      `Unexpected Vercel prerender configuration for /${route}`);
    const source = join(dirname(path), file);
    if (route === slug || route === `${slug}.rsc`) {
      const extension = route === slug ? "html" : "rsc";
      assert.ok(readFileSync(source).equals(readFileSync(`${landingBase}.${extension}`)),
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
  assert.equal(manifest.dynamicRoutes?.[landingRoute]?.fallback, false, "Game landings must have no runtime fallback");

  const functionsDir = join(outputDir, "functions");
  const staticDir = join(outputDir, "static");
  const routes = Object.entries(manifest.routes).filter(([, route]) => route.srcRoute === landingRoute);
  assert.ok(routes.length > 0, "No prerendered game landings in the Next.js build");
  const landings = new Set(routes.map(([path, page]) => {
    assert.ok(/^\/[a-z0-9][a-z0-9-]*$/.test(path) && page.initialRevalidateSeconds === false,
      `Expected a static game landing at ${path}`);
    return path.slice(1);
  }));
  const assets = [...landings].flatMap((slug) => readLandingAssets(nextDir, functionsDir, slug));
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
    const html = landings.has(route);
    const content = readFileSync(source);
    assert.ok(content.length > 0, `Empty Vercel prerender for /${route}`);
    let filename = `${route}.html`;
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
  const rewrites = [...aliases].flatMap(([file, paths]) =>
    routePatterns(paths).map((src) => ({ src, dest: `/${file}`, check: true })));
  config.routes.splice(filesystem + 1, 0, ...rewrites);
  config.routes.splice(filesystem, 0, ...headers);

  for (const asset of assets) {
    rmSync(asset.config);
    rmSync(asset.source);
    rmSync(join(functionsDir, `${asset.route}.func`), { recursive: true, force: true });
  }
  for (const slug of landings) {
    const segmentsDir = join(functionsDir, `${slug}.segments`);
    const remaining = globSync("**/*", { cwd: segmentsDir, withFileTypes: true });
    assert.ok(remaining.every((entry) => entry.isDirectory()), `Unexpected function assets remain for /${slug}`);
    rmSync(segmentsDir, { recursive: true, force: true });
  }
  writeFileSync(configPath, `${JSON.stringify(config)}\n`);
  return { landings: landings.size, navigationFiles: payloads.size, navigationAliases: assets.length - landings.size - payloads.size };
}

if (import.meta.main) {
  const { landings, navigationFiles, navigationAliases } = materializeStaticLandings();
  console.log(`Published ${landings} static game landings and ${navigationFiles} navigation files with ${navigationAliases} aliases.`);
}
