import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { externalizeRuntime, runtimePlan, verifyPublicRuntime } from "../scripts/externalize-runtime.mjs";

const sha = (data) => createHash("sha256").update(data).digest("hex");
const site = "https://scummweb.tsilva.eu";
const archive = "doc/scummvm-source.zip";
const engine = "data/plugins/libsky.so";
const paths = ["scummvm.wasm", engine, archive];

function fixture(t) {
  const output = mkdtempSync(join(tmpdir(), "scummweb-externalize-"));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const file = (path) => join(output, "static", path);
  for (const name of [...paths, "scummvm.js", "data/plugins/index.json", "doc/COPYING"]) {
    mkdirSync(dirname(file(name)), { recursive: true });
    writeFileSync(file(name), name);
  }
  writeFileSync(file("source-info.json"), JSON.stringify({ corresponding_source: {
    archive: "/" + archive, archive_sha256: sha(archive),
    runtime_sha256: { [engine]: sha(engine), "scummvm.wasm": sha("scummvm.wasm"), "scummvm.js": sha("scummvm.js") },
  } }));
  const config = join(output, "config.json");
  writeFileSync(config, JSON.stringify({
    version: 3, routes: [{ handle: "filesystem" }],
    overrides: { [engine]: { contentType: "application/wasm" }, "other.html": { path: "other" } },
  }));
  const request = (url, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Origin, site);
    const path = paths.find((path) => url.includes(sha(path)));
    assert.ok(path);
    if (options.headers.Range) {
      assert.equal(path, engine);
      assert.equal(options.headers.Range, "bytes=0-3");
      return new Response(new Uint8Array([0, 97, 115, 109]), { status: 206, headers: {
        "access-control-allow-origin": site, "content-range": `bytes 0-3/${engine.length}`,
      } });
    }
    return new Response(path, { headers: {
      "cache-control": "public, max-age=31536000, immutable",
      "access-control-allow-origin": site, "content-type": path === archive ? "application/zip" : "application/wasm",
    } });
  };
  return { output, config, file, request };
}

test("only verified binaries and source leave the artifact, with exact public redirects", async (t) => {
  const { output, config, file, request } = fixture(t);
  const plan = await runtimePlan(join(output, "static"));
  assert.equal(plan[1].key, `runtime/${sha(engine)}-libsky.wasm`);
  const receipt = await verifyPublicRuntime(join(output, "static"), request);
  assert.deepEqual(await externalizeRuntime(output, receipt), { files: 3, bytes: paths.join("").length });
  const result = JSON.parse(readFileSync(config));
  assert.deepEqual(result.overrides, { "other.html": { path: "other" } });
  assert.deepEqual(result.routes.at(-1), { handle: "filesystem" });
  for (const { path, key } of plan) {
    assert.ok(!existsSync(file(path)));
    const routes = result.routes.filter(({ src }) => src && new RegExp(src).test("/" + path));
    assert.equal(routes.length, 1);
    assert.equal(routes[0].status, 307);
    assert.equal(routes[0].headers.Location, "https://games.scummweb.tsilva.eu/" + key);
    assert.ok(!new RegExp(routes[0].src).test("/" + path.replace(".", "X")));
  }
  for (const name of ["scummvm.js", "data/plugins/index.json", "doc/COPYING", "source-info.json"]) {
    assert.ok(existsSync(file(name)));
  }
});

for (const error of ["missing", "corrupt", "CORS", "MIME", "uncacheable", "range"]) {
  test(`failed verification (${error}) leaves the whole prebuilt output intact`, async (t) => {
    const { output, config, file, request } = fixture(t);
    const original = readFileSync(config);
    await assert.rejects(verifyPublicRuntime(join(output, "static"), (url, options) => {
      const response = request(url, options);
      if (error === "range" && options.headers.Range) return new Response(null, { status: 416 });
      if (!url.endsWith(".zip") || error === "range") return response;
      if (error === "uncacheable") {
        response.headers.set("cache-control", "no-store");
        return response;
      }
      if (error === "missing") return new Response(null, { status: 404 });
      if (error === "corrupt") return new Response("x".repeat(archive.length), { headers: response.headers });
      response.headers.delete(error === "CORS" ? "access-control-allow-origin" : "content-type");
      return response;
    }), /R2|CORS|scummvm-source/);
    assert.deepEqual(readFileSync(config), original);
    for (const path of paths) assert.equal(readFileSync(file(path), "utf8"), path);
  });
}

test("an unverified replacement with the same byte count cannot change production routing", async (t) => {
  const { output, config, file, request } = fixture(t);
  const original = readFileSync(config);
  const verified = await verifyPublicRuntime(join(output, "static"), request);
  const info = JSON.parse(readFileSync(file("source-info.json")));
  const replacement = "x".repeat(engine.length);
  writeFileSync(file(engine), replacement);
  info.corresponding_source.runtime_sha256[engine] = sha(replacement);
  writeFileSync(file("source-info.json"), JSON.stringify(info));
  await assert.rejects(externalizeRuntime(output, verified), /differs from the verified R2/);
  assert.deepEqual(readFileSync(config), original);
  for (const path of paths) assert.ok(existsSync(file(path)));
});
