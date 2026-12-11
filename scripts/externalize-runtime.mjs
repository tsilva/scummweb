import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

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

// Verify once per content-addressed runtime. Hosted runners can receive a
// browser challenge from Cloudflare even when all objects are available.
export async function verifyPublicRuntime(directory, request = fetch) {
  const assets = await runtimePlan(directory);
  // No changes until all public objects, including the matching source, pass.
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

export async function externalizeRuntime(output = ".vercel/output", published) {
  const directory = join(output, "static");
  const configPath = join(output, "config.json");
  const config = await readJson(configPath);
  assert.ok(config.version === 3 && config.routes?.some(({ handle }) => handle === "filesystem"),
    "Expected Vercel Build Output v3 with filesystem routing");
  const assets = await runtimePlan(directory);
  const verified = published ?? await readJson(new URL("../data/runtime-storage.json", import.meta.url));
  assert.deepEqual(receipt(assets), verified,
    "Runtime differs from the verified R2 publication. Publish and verify the new bundle before deployment.");
  config.routes.unshift(...assets.map(({ path, key }) => ({
    src: `^/${path.replaceAll(".", "\\.")}$`,
    status: 307,
    headers: {
      Location: `${origin}/${key}`,
      "Cache-Control": "no-cache",
      Link: '</doc/scummvm-source.html>; rel="describedby", </doc/COPYING>; rel="license"',
    },
  })));
  for (const { path } of assets) {
    if (config.overrides) delete config.overrides[path];
    await unlink(join(directory, path));
  }
  await writeFile(configPath, JSON.stringify(config) + "\n");
  return { files: verified.files, bytes: verified.bytes };
}

if (import.meta.main) {
  if (process.argv[2] === "--verify-public" && process.argv.length === 4) {
    const verified = await verifyPublicRuntime(process.argv[3]);
    await writeFile(new URL("../data/runtime-storage.json", import.meta.url), JSON.stringify(verified, null, 2) + "\n");
    console.log(`Verified ${verified.files} public R2 objects and recorded their manifest digest.`);
  } else {
    assert.equal(process.argv.length, 2, "Usage: externalize-runtime.mjs [--verify-public BUNDLE]");
    const { files, bytes } = await externalizeRuntime();
    console.log(`Matched ${files} verified R2 objects. Removed ${bytes} bytes from the prebuilt deployment.`);
  }
}
