import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { getPublicReleaseUrl, publicReleaseAsset } from "../lib/public-release-assets.mjs";
import { publicationByDigest } from "./runtime-publication.mjs";
import { walkPublicFiles } from "./prepare-public-site-assets.mjs";

const site = "https://scummweb.tsilva.eu";
const origin = "https://games.scummweb.tsilva.eu";
const archive = "doc/scummvm-source.zip";
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

// The regular bundle validator has already checked these hashes against the
// complete prebuilt output. Never turn arbitrary manifest keys into paths.
export async function runtimePlan(directory) {
  const { corresponding_source: offer } = await readJson(join(directory, "source-info.json"));
  assert.equal(offer.archive, `/${archive}`);
  const plugins = (await readdir(join(directory, "data/plugins"))).filter((file) => file.endsWith(".so")).sort();
  assert.ok(plugins.length && plugins.every((file) => /^lib[a-z0-9_]+\.so$/.test(file)), "Unexpected engine list");
  const paths = ["scummvm.wasm", ...plugins.map((file) => `data/plugins/${file}`), archive];
  return Promise.all(paths.map(async (path) => {
    const sha = path === archive ? offer.archive_sha256 : offer.runtime_sha256[path];
    assert.match(sha, /^[a-f0-9]{64}$/);
    // Emscripten side modules are Wasm. Give object stores the correct MIME hint.
    const key = `runtime/${sha}-${basename(path).replace(/\.so$/, ".wasm")}`;
    const file = await stat(join(directory, path));
    assert.ok(file.isFile() && file.size > 0, `Expected file: ${path}`);
    return { path, sha, key, size: file.size };
  }));
}

async function verify(asset, request) {
  const response = await request(`${origin}/${asset.key}`, {
    redirect: "error", headers: { Origin: site }, signal: AbortSignal.timeout(90_000),
  });
  assert.equal(response.status, 200, `R2 returned ${response.status} for ${asset.key}`);
  const cors = response.headers.get("access-control-allow-origin");
  assert.ok(cors === site || cors === "*", `Missing ScummWEB CORS access for ${asset.key}`);
  const caching = response.headers.get("cache-control") ?? "";
  assert.ok(/(?:^|,)\s*max-age=[1-9]\d*\s*(?:,|$)/i.test(caching) && /\bimmutable\b/i.test(caching) &&
    !/\b(?:no-store|private|no-cache)\b/i.test(caching), `Expected immutable caching for ${asset.key}`);
  const mime = response.headers.get("content-type")?.split(";")[0];
  assert.equal(mime, asset.path === archive ? "application/zip" : "application/wasm", asset.key);
  let length = 0;
  const hash = createHash("sha256");
  for await (const chunk of response.body) {
    length += chunk.length;
    assert.ok(length <= asset.size, `Oversized R2 response for ${asset.key}`);
    hash.update(chunk);
  }
  assert.equal(length, asset.size, asset.key);
  assert.equal(hash.digest("hex"), asset.sha, `Incorrect R2 bytes for ${asset.key}`);
}

function receipt(assets) {
  return {
    origin, files: assets.length, bytes: assets.reduce((sum, asset) => sum + asset.size, 0),
    manifestSha256: createHash("sha256").update(JSON.stringify(assets)).digest("hex"),
  };
}

export async function runtimeManifest(directory) {
  const assets = await runtimePlan(directory);
  return { version: 1, ...receipt(assets), assets };
}

export async function runtimeNeedsPublication(directory, published, request) {
  const plan = await runtimeManifest(directory);
  if (published) return !isDeepStrictEqual(receipt(plan.assets), published);
  const existing = await publicationByDigest(plan.manifestSha256, { request, allowMissing: true });
  if (!existing) return true;
  assert.deepEqual(existing, plan, "Conflicting runtime publication");
  return false;
}

// Verify once per content-addressed runtime. Hosted runners can receive a
// browser challenge from Cloudflare even when all objects are available.
export async function verifyPublicRuntime(directory, request = fetch) {
  return verifyPublicAssets(await runtimePlan(directory), request);
}

// Also used by the release skill after validating a proof against its durable receipt.
export async function verifyPublicAssets(assets, request = fetch) {
  for (let i = 0; i < assets.length; i += 4) {
    await Promise.all(assets.slice(i, i + 4).map((asset) => verify(asset, request)));
  }
  // The filesystem falls back to synchronous byte ranges on a prefetch miss.
  const engine = assets.filter(({ path }) => path.endsWith(".so")).sort((a, b) => b.size - a.size)[0];
  const range = await request(`${origin}/${engine.key}`, {
    redirect: "error", headers: { Origin: site, Range: "bytes=0-3" }, signal: AbortSignal.timeout(15_000),
  });
  assert.ok(range.status === 206 && range.headers.get("content-range") === `bytes 0-3/${engine.size}` &&
    [site, "*"].includes(range.headers.get("access-control-allow-origin")) &&
    Buffer.from(await range.arrayBuffer()).equals(Buffer.from([0, 97, 115, 109])),
    "R2 must serve cross-origin WebAssembly byte ranges");
  return receipt(assets);
}

// These are packaging hooks in the generated shell. A shell change must not
// silently leave one of the production loaders pointing at mutable URLs.
function replaceOnce(source, marker, replacement, file) {
  const matches = [...source.matchAll(new RegExp(marker.source, "g"))];
  assert.equal(matches.length, 1, `Missing or ambiguous runtime hook in ${file}`);
  return source.replace(marker, () => replacement(matches[0][0]));
}

const versionOf = (content) => `sha-${createHash("sha256").update(content).digest("hex").slice(0, 24)}`;
const inlineJson = (value) => JSON.stringify(value).replaceAll("<", "\\u003c");

// Keep the document, URL, storage and parser order on the application origin.
// Only the four reviewed classic script bodies leave the staged HTML.
export async function publishPlayerScripts(html, addPublicFile) {
  const blocks = [
    ["assets", "globalThis.SCUMMWEB_RUNTIME_ASSETS="],
    ["launch", "const scummwebInlineFrame ="],
    ["controls", "var statusElement=document.getElementById("],
    ["exit", "(function(){\nconst exitTo=new URLSearchParams("],
  ];
  const scripts = [...html.matchAll(/<script( id=scummweb-runtime-assets)?>([\s\S]*?)<\/script>/g)];
  const hints = [];
  let previous = -1;
  for (const [name, prefix] of blocks) {
    const matches = scripts.filter(([, , body]) => body.trimStart().startsWith(prefix));
    assert.equal(matches.length, 1, `Unexpected player script: ${name}`);
    const match = matches[0];
    assert.ok(match.index > previous, "Unexpected player script order");
    previous = match.index;
    const [, attributes = "", body] = match;
    const path = `/player/${name}.js`;
    const digest = createHash("sha256").update(body).digest();
    const url = await addPublicFile(path, body);
    assert.equal(url, publicReleaseAsset(path, digest.toString("hex")).url, "Unexpected player script URL");
    const integrity = `integrity="sha256-${digest.toString("base64")}" crossorigin="anonymous"`;
    hints.push(`<link rel="preload" as="script" href="${url}" ${integrity}>`);
    html = html.replace(match[0], () => `<script${attributes} src="${url}" ${integrity}></script>`);
  }
  return replaceOnce(html, /<\/head>/, () => hints.join("") + "</head>", "player script preloads");
}

async function pinRuntimeUrls(directory, assets, addPublicFile) {
  const urls = Object.fromEntries(assets.map(({ path, key, sha }) => [
    `/${path}`, `${origin}/${key}${addPublicFile ? `?v=${sha}` : ""}`,
  ]));
  const wasm = urls["/scummvm.wasm"];
  const names = ["scummvm.html", "scummvm_fs.js", "cloud.html", "cloud-service.mjs", "doc/scummvm-source.html"];
  const [playerHtml, filesystem, cloudHtml, cloudModule, sourceHtml] = await Promise.all(
    names.map((name) => readFile(join(directory, name), "utf8")),
  );
  const manifest = await readJson(join(directory, "runtime-assets.json"));
  assert.match(manifest.files["/scummvm.js"], /^sha-[a-f0-9]{24}$/);
  const wasmPreload = /<link id=scummweb-wasm-preload[^>]*>/;
  const playerMap = /<script id=scummweb-runtime-assets>[\s\S]*?<\/script>/;
  const assetUrl = /const resolvedUrl = new URL\(assetPath, scummwebLaunchUrl.href\);/;
  const fsUrl = /const resolved = new URL\(url, document.baseURI\);/;
  const cloudManifest = /const assetsResponse = await fetch\("runtime-assets.json", \{ cache: "no-cache" \}\);\s+if \(!assetsResponse.ok\) throw new Error\("Runtime unavailable"\);\s+const assets = await assetsResponse.json\(\);/;
  const cloudUrl = /const url = new URL\(path, location.href\);/;

  const pinnedFilesystem = replaceOnce(filesystem, fsUrl, (line) => `${line}
    const pinned = resolved.origin === location.origin && globalThis.SCUMMWEB_R2_ASSETS?.[resolved.pathname];
    if (pinned) return pinned;`, names[1]);
  const fsVersion = versionOf(pinnedFilesystem);
  const versions = { ...manifest.files, "/scummvm_fs.js": fsVersion };
  if (addPublicFile) {
    for (const path of Object.keys(versions)) {
      if (urls[path] || ["/scummvm.html", "/cloud-service.mjs", "/scummvm_fs.js"].includes(path)) continue;
      urls[path] = await addPublicFile(path, await readFile(join(directory, path)));
    }
    for (const subtree of ["doc", "launcher/notices"]) {
      for await (const name of walkPublicFiles(directory, subtree)) {
        const path = `/${name}`;
        if (urls[path] || name.endsWith(".html")) continue;
        urls[path] = await addPublicFile(path, await readFile(join(directory, name)));
      }
    }
    urls["/scummvm_fs.js"] = await addPublicFile("/scummvm_fs.js", pinnedFilesystem);
  }
  let player = replaceOnce(playerHtml, playerMap, () =>
    `<script id=scummweb-runtime-assets>globalThis.SCUMMWEB_RUNTIME_ASSETS=${inlineJson(versions)};globalThis.SCUMMWEB_R2_ASSETS=Object.freeze(${inlineJson(urls)});</script>`,
    names[0]);
  player = replaceOnce(player, wasmPreload, () =>
    `<link id=scummweb-wasm-preload rel=preload as=fetch crossorigin=anonymous href="${wasm}">`, names[0]);
  // Emscripten supplies a script-relative prefix when requesting its binary.
  const pinnedScriptLookup = addPublicFile ? `
  const scriptDirectory = new URL(".", globalThis.SCUMMWEB_R2_ASSETS["/scummvm.js"]);
  if (resolvedUrl.origin === scriptDirectory.origin && resolvedUrl.pathname.startsWith(scriptDirectory.pathname)) {
    const logicalPath = resolvedUrl.pathname.slice(scriptDirectory.pathname.length - 1);
    if (Object.hasOwn(globalThis.SCUMMWEB_R2_ASSETS, logicalPath)) {
      return globalThis.SCUMMWEB_R2_ASSETS[logicalPath];
    }
  }` : "";
  player = replaceOnce(player, assetUrl, (line) => `${line}
  const pinned = resolvedUrl.origin === scummwebLaunchUrl.origin && globalThis.SCUMMWEB_R2_ASSETS[resolvedUrl.pathname];
  if (pinned) return pinned;${pinnedScriptLookup}`, names[0]);

  const cloud = replaceOnce(cloudModule, cloudManifest, (code) => {
    const fallback = code.replace("const assets = await assetsResponse.json();", "assets = await assetsResponse.json();");
    return `let assets = globalThis.SCUMMWEB_CLOUD_RUNTIME;
      if (!assets) {
        ${fallback.split("\n").map((line) => line.trimStart()).join("\n        ")}
      }`;
  }, names[3]);
  const cloudScriptLookup = addPublicFile
    ? "\n        if (url.origin === location.origin && assets.urls?.[url.pathname]) return assets.urls[url.pathname];"
    : "";
  let pinnedCloud = replaceOnce(cloud, cloudUrl, (line) => `${line}${cloudScriptLookup}
        if (url.origin === location.origin && url.pathname === "/scummvm.wasm" && assets.wasmUrl) return assets.wasmUrl;`, names[3]);
  if (addPublicFile) {
    assert.ok(urls["/cloud-transfer-fetch.mjs"], "Missing the cloud transfer module in the runtime assets");
    pinnedCloud = replaceOnce(pinnedCloud, /"\.\/cloud-transfer-fetch\.mjs"/,
      () => JSON.stringify(urls["/cloud-transfer-fetch.mjs"]), names[3]);
    urls["/cloud-service.mjs"] = await addPublicFile("/cloud-service.mjs", pinnedCloud);
    player = replaceOnce(player, /<link id=scummweb-js-preload[^>]*>/,
      () => `<link id=scummweb-js-preload rel=preload as=script href="${urls["/scummvm.js"]}">`, names[0]);
    const manifestUrl = getPublicReleaseUrl("/manifest.json");
    const iconUrl = getPublicReleaseUrl("/scummvm-192.png");
    if (manifestUrl && iconUrl) {
      player = replaceOnce(player, /href="?manifest\.json\?v=[^" >]+"?/,
        () => `href="${manifestUrl}"`, names[0]);
      player = replaceOnce(player, /href="?scummvm-192\.png\?v=[^" >]+"?/,
        () => `href="${iconUrl}"`, names[0]);
    }
    player = await publishPlayerScripts(player, addPublicFile);
  }
  const cloudVersion = versionOf(pinnedCloud);
  const cloudAssets = {
    files: { "/scummvm.js": manifest.files["/scummvm.js"] },
    wasmUrl: wasm,
    ...(addPublicFile && { urls: { "/scummvm.js": urls["/scummvm.js"] } }),
  };
  const cloudModuleUrl = urls["/cloud-service.mjs"] ?? `cloud-service.mjs?v=${cloudVersion}`;
  const cloudEntry = replaceOnce(cloudHtml, /<script type="module" src="cloud-service.mjs"><\/script>/, () =>
    `<script>globalThis.SCUMMWEB_CLOUD_RUNTIME=Object.freeze(${inlineJson(cloudAssets)});</script><script type="module" src="${cloudModuleUrl}"></script>`,
    names[2]);
  const source = replaceOnce(sourceHtml, /href="scummvm-source\.zip"/, () => `href="${urls[`/${archive}`]}"`, names[4]);

  // Replace only the staged copies even if Vercel used symlinks to its inputs.
  await Promise.all([player, pinnedFilesystem, cloudEntry, pinnedCloud, source].map(async (content, index) => {
    const path = join(directory, names[index]);
    const temporary = `${path}.r2-tmp`;
    await writeFile(temporary, content, { flag: "wx" });
    await rename(temporary, path);
  }));
  if (addPublicFile) {
    for (const name of ["source-info.json", "runtime-version.json", "runtime-assets.json"]) {
      const bytes = await readFile(join(directory, name));
      const body = name === "runtime-assets.json"
        ? JSON.stringify({ ...JSON.parse(bytes), urls })
        : bytes;
      await addPublicFile(`/${name}`, body);
    }
  }
  return urls;
}

// Call after the bundle validator has checked the actual bytes against source-info.json.
export async function publishedRuntime(directory, published) {
  const plan = await runtimeManifest(directory);
  const verified = receipt(plan.assets);
  if (published) {
    assert.deepEqual(verified, published, "Runtime differs from the verified R2 publication.");
  } else {
    assert.deepEqual(await publicationByDigest(plan.manifestSha256), plan,
      "Runtime differs from the verified R2 publication.");
  }
  return { assets: plan.assets, verified };
}

export async function externalizeRuntime(output = ".vercel/output", published, addPublicFile) {
  const directory = join(output, "static");
  const configPath = join(output, "config.json");
  const config = await readJson(configPath);
  assert.ok(config.version === 3 && config.routes?.some(({ handle }) => handle === "filesystem"),
    "Expected Vercel Build Output v3 with filesystem routing");
  const { assets, verified } = await publishedRuntime(directory, published);
  const urls = await pinRuntimeUrls(directory, assets, addPublicFile);
  const redirects = assets.map(({ path, key }) => ({ path, url: origin + "/" + key }));
  if (addPublicFile) {
    for (const [name, url] of Object.entries(urls)) {
      if (name !== "/scummvm.js" && !/^\/data\/(?!plugins\/)[\w./-]+$/.test(name)) continue;
      const body = await readFile(join(directory, name));
      const digest = createHash("sha256").update(body).digest("hex");
      assert.equal(url, publicReleaseAsset(name, digest).url, "Unexpected runtime redirect");
      redirects.push({ path: name.slice(1), url });
    }
  }
  // An unconditional redirect ends routing before Next's version header
  // can run. Drop only the exact, single-purpose rules for those files.
  const shadowed = new Set(redirects.map(({ path }) => "^/" + path.replaceAll(".", "\\.")));
  const before = config.routes.length;
  config.routes = config.routes.filter((route) => {
    const condition = route.has?.[0];
    if (route.continue !== true || route.has?.length !== 1 || condition.type !== "query" ||
        condition.key !== "v" || !/^sha-[a-f0-9]{24}$/.test(condition.value) ||
        route.headers?.["Cache-Control"] !== "public, max-age=31536000, immutable" ||
        Object.keys(route.headers).length !== 1 ||
        Object.keys(route).some(key => !["src", "headers", "has", "continue"].includes(key))) return true;
    const src = route.src.replaceAll("\\/", "/");
    return !src.endsWith("$") || !shadowed.has(src.slice(0, -1).replace(/\(\?:\/\)\?$/, ""));
  });
  console.log("Removed redundant runtime header rules:", before - config.routes.length);
  config.routes.unshift(...redirects.map(({ path, url }) => ({
    src: `^/${path.replaceAll(".", "\\.")}$`,
    status: 307,
    headers: {
      Location: url,
      "Cache-Control": "no-cache",
      Link: '</doc/scummvm-source.html>; rel="describedby", </doc/COPYING>; rel="license"',
    },
  })));
  for (const { path } of redirects) {
    if (config.overrides) delete config.overrides[path];
    await unlink(join(directory, path));
  }
  await writeFile(join(directory, "runtime-storage.json"), JSON.stringify({
    version: 1, ...verified, assets,
  }) + "\n", { flag: "wx" });
  await writeFile(configPath, JSON.stringify(config) + "\n");
  return { files: verified.files, bytes: verified.bytes };
}

if (import.meta.main) {
  if (process.argv[2] === "--verify-public" && process.argv.length === 4) {
    const verified = await verifyPublicRuntime(process.argv[3]);
    const { verified: stored } = await publishedRuntime(process.argv[3]);
    assert.deepEqual(verified, stored, "Runtime changed during verification");
    console.log(`Verified ${verified.files} public R2 objects against ${stored.manifestSha256}.`);
  } else {
    assert.equal(process.argv.length, 2, "Usage: externalize-runtime.mjs [--verify-public BUNDLE]");
    const { files, bytes } = await externalizeRuntime();
    console.log(`Matched ${files} verified R2 objects. Removed ${bytes} bytes from the prebuilt deployment.`);
  }
}
