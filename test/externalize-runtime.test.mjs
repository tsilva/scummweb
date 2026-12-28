import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { externalizeRuntime, publishPlayerScripts, runtimeNeedsPublication, runtimePlan, verifyPublicRuntime } from "../scripts/externalize-runtime.mjs";
import { describePublicReleaseFile } from "../scripts/public-release-publication.mjs";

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
  for (const [fileName, template] of [
    ["scummvm.html", "web-shell/scummvm.html"],
    ["scummvm_fs.js", "web-shell/scummvm_fs.js"],
    ["cloud.html", "web-shell/cloud.html"],
    ["cloud-service.mjs", "web-shell/cloud-service.mjs"],
    ["doc/scummvm-source.html", "scummvm-shell/doc/scummvm-source.html"],
  ]) {
    writeFileSync(file(fileName), readFileSync(new URL("../" + template, import.meta.url)));
  }
  writeFileSync(file("runtime-assets.json"), JSON.stringify({ files: {
    "/scummvm.js": `sha-${sha("scummvm.js").slice(0, 24)}`,
    "/scummvm_fs.js": `sha-${sha("filesystem").slice(0, 24)}`,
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

test("CI exports a changed runtime even when its size and file count match the publication", async (t) => {
  const { output, request } = fixture(t);
  const directory = join(output, "static");
  const published = await verifyPublicRuntime(directory, request);
  assert.equal(await runtimeNeedsPublication(directory, published), false);
  assert.equal(await runtimeNeedsPublication(directory, { ...published, manifestSha256: sha("previous") }), true);
});

test("packaging cannot remove bytes or reach submission without the exact public receipt", async t => {
  const { output, file, request } = fixture(t);
  const directory = join(output, "static");
  const receipt = await verifyPublicRuntime(directory, request);
  const publication = { version: 1, ...receipt, assets: await runtimePlan(directory) };
  let response = () => new Response(null, { status: 404 });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, receipt.origin + "/runtime/manifests/" + receipt.manifestSha256 + ".json");
    assert.equal(options.redirect, "error");
    return response();
  });
  await assert.rejects(externalizeRuntime(output), /Missing runtime publication/);
  response = () => Response.json({ ...publication, bytes: 42 });
  await assert.rejects(externalizeRuntime(output));
  assert(!existsSync(file("runtime-storage.json")));
  for (const path of paths) assert(existsSync(file(path)));
  response = () => Response.json(publication);
  await externalizeRuntime(output);
  assert.deepEqual(JSON.parse(readFileSync(file("runtime-storage.json"))), publication);
});

test("only verified binaries and source leave the artifact, with exact public redirects", async (t) => {
  const { output, config, file, request } = fixture(t);
  const plan = await runtimePlan(join(output, "static"));
  assert.equal(plan[1].key, `runtime/${sha(engine)}-libsky.wasm`);
  const receipt = await verifyPublicRuntime(join(output, "static"), request);
  assert.deepEqual(await externalizeRuntime(output, receipt), { files: 3, bytes: paths.join("").length });
  const deploymentManifest = JSON.parse(readFileSync(file("runtime-storage.json")));
  assert.deepEqual(deploymentManifest, { version: 1, ...receipt, assets: plan });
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

const r2Url = (body, name) => `https://games.scummweb.tsilva.eu/runtime/${sha(body)}-${name}`;

test("redirects supersede exact version rules without removing other headers or local assets", async (t) => {
  const { output, config, request } = fixture(t);
  const version = {
    src: "^/scummvm\\.wasm(?:/)?$", continue: true,
    has: [{ type: "query", key: "v", value: "sha-" + "0".repeat(24) }],
    headers: { "Cache-Control": "public, max-age=31536000, immutable" },
  };
  const keep = [
    { ...version, src: "^/scummvm\\.js$" },
    { ...version, src: "^/data/.*$" },
    { ...version, headers: { ...version.headers, Link: "source" } },
    { ...version, has: [{ type: "header", key: "v" }] },
    { ...version, missing: [{ type: "cookie", key: "session" }] },
    { handle: "filesystem" },
  ];
  writeFileSync(config, JSON.stringify({ version: 3, routes: [
    version, { ...version, src: "^\\/data\\/plugins\\/libsky\\.so$" }, ...keep,
  ] }));
  await externalizeRuntime(output, await verifyPublicRuntime(join(output, "static"), request));
  const { routes } = JSON.parse(readFileSync(config));
  assert.deepEqual(routes.slice(paths.length), keep);
  assert.ok(routes.slice(0, paths.length).every(route => route.status === 307 && route.headers.Link.includes("COPYING")));
});

test("the full rollout pins the player and cloud loaders to their published bytes", async (t) => {
  const { output, file, request } = fixture(t);
  mkdirSync(file("launcher/notices"), { recursive: true });
  writeFileSync(file("launcher/notices/example.txt"), "Notice");
  writeFileSync(file("runtime-version.json"), "{}");
  writeFileSync(file("cloud-transfer-fetch.mjs"), "export const createCloudTransferFetch = () => fetch;");
  const versionPath = file("runtime-assets.json");
  const versions = JSON.parse(readFileSync(versionPath));
  versions.files["/cloud-transfer-fetch.mjs"] = "sha-transfer";
  versions.files["/data/plugins/index.json"] = "sha-index";
  writeFileSync(file("data/fonts.dat"), "font");
  versions.files["/data/fonts.dat"] = "sha-font";
  writeFileSync(versionPath, JSON.stringify(versions));
  const published = new Map();
  const receipt = await verifyPublicRuntime(join(output, "static"), request);
  await externalizeRuntime(output, receipt, async (path, body) => {
    const asset = describePublicReleaseFile(path, body);
    published.set(path, { ...asset, body: body.toString() });
    return asset.url;
  });
  const player = readFileSync(file("scummvm.html"), "utf8");
  const cloud = readFileSync(file("cloud.html"), "utf8");
  const { routes } = JSON.parse(readFileSync(join(output, "config.json")));
  for (const path of ["/scummvm.js", "/data/fonts.dat"]) {
    assert.equal(existsSync(file(path.slice(1))), false);
    const redirect = routes.find(({ src }) => new RegExp(src).test(path));
    assert.equal(redirect.status, 307);
    assert.equal(redirect.headers.Location, published.get(path).url);
    assert.equal(redirect.headers["Cache-Control"], "no-cache");
  }
  assert.ok(player.includes(published.get("/scummvm.js").url));
  const map = published.get("/player/assets.js").body;
  let previous = -1;
  for (const name of ["assets", "launch", "controls", "exit"]) {
    const file = published.get(`/player/${name}.js`);
    assert.equal(file.contentType, "text/javascript");
    assert.equal(file.sha256, sha(file.body));
    const integrity = `integrity="sha256-${Buffer.from(file.sha256, "hex").toString("base64")}" crossorigin="anonymous"`;
    assert.ok(player.includes(`href="${file.url}" ${integrity}>`));
    const index = player.indexOf(`src="${file.url}" ${integrity}></script>`);
    assert.ok(index > previous);
    previous = index;
    assert.ok(!player.includes(file.body));
  }
  assert.ok(player.includes('<script id=scummweb-runtime-assets src="'));
  await assert.rejects(publishPlayerScripts(player, assert.fail), /Unexpected player script/);
  assert.ok(map.includes(published.get("/scummvm_fs.js").url));
  assert.ok(map.includes(published.get("/data/plugins/index.json").url));
  assert.ok(cloud.includes(published.get("/cloud-service.mjs").url));
  assert.ok(published.get("/cloud-service.mjs").body.includes(published.get("/cloud-transfer-fetch.mjs").url));
  assert.equal(published.get("/cloud-service.mjs").body, readFileSync(file("cloud-service.mjs"), "utf8"));
  assert.equal(JSON.parse(published.get("/runtime-assets.json").body).urls["/scummvm.js"],
    published.get("/scummvm.js").url);
  const wasm = `${r2Url("scummvm.wasm", "scummvm.wasm")}?v=${sha("scummvm.wasm")}`;
  assert.ok(map.includes(wasm));
  const location = new URL("/scummvm.html?v=build", site);
  const context = vm.createContext({ URL, scummwebLaunchUrl: location });
  const resolver = published.get("/player/launch.js").body.match(/function buildVersionedAssetUrl\(assetPath\) \{[\s\S]+?\n\}/)[0];
  vm.runInContext(`${map}\n${resolver}`, context);
  assert.equal(context.buildVersionedAssetUrl(new URL("scummvm.wasm", published.get("/scummvm.js").url).href), wasm);
  assert.equal(context.buildVersionedAssetUrl("https://other.example/scummvm.wasm"),
    "https://other.example/scummvm.wasm?v=build");
  assert.ok(published.has("/launcher/notices/example.txt"));
});

test("a loaded build keeps its original R2 paths after a new runtime is packaged", async (t) => {
  const prior = fixture(t);
  const updated = fixture(t);
  const newCore = "new core";
  const newEngine = "new engine";
  const changes = [["scummvm.wasm", newCore], [engine, newEngine]];
  const info = JSON.parse(readFileSync(updated.file("source-info.json")));
  for (const [name, content] of changes) {
    writeFileSync(updated.file(name), content);
    info.corresponding_source.runtime_sha256[name] = sha(content);
  }
  writeFileSync(updated.file("source-info.json"), JSON.stringify(info));
  const requests = (url, options) => {
    const changed = changes.find(([, content]) => url.includes(sha(content)));
    if (!changed) return prior.request(url, options);
    const [, content] = changed;
    if (options.headers.Range) return new Response(new Uint8Array([0, 97, 115, 109]), { status: 206, headers: {
      "access-control-allow-origin": site, "content-range": `bytes 0-3/${content.length}`,
    } });
    return new Response(content, { headers: {
      "cache-control": "public, max-age=31536000, immutable",
      "access-control-allow-origin": site, "content-type": "application/wasm",
    } });
  };
  await externalizeRuntime(prior.output, await verifyPublicRuntime(join(prior.output, "static"), prior.request));
  const priorHtml = readFileSync(prior.file("scummvm.html"), "utf8");
  function playerContext(html, filesystem) {
    const location = new URL("/scummvm.html?v=build", site);
    const context = vm.createContext({ URL, URLSearchParams, location, document: { baseURI: location.href }, scummwebLaunchUrl: location });
    const map = html.match(/<script id=scummweb-runtime-assets>([^<]+)<\/script>/)[1];
    const resolveForPlayer = html.match(/function buildVersionedAssetUrl\(assetPath\) \{[\s\S]+?\n\}/)[0];
    const resolveForFs = filesystem.slice(filesystem.indexOf("function getScummvmAssetVersion"), filesystem.indexOf("function isLoopbackHost"));
    vm.runInContext([map, resolveForPlayer, resolveForFs].join("\n"), context);
    return context;
  }
  const olderTab = playerContext(priorHtml, readFileSync(prior.file("scummvm_fs.js"), "utf8"));
  await externalizeRuntime(updated.output, await verifyPublicRuntime(join(updated.output, "static"), requests));
  const newHtml = readFileSync(updated.file("scummvm.html"), "utf8");
  const newTab = playerContext(newHtml, readFileSync(updated.file("scummvm_fs.js"), "utf8"));
  for (const [tab, html, wasmBytes, pluginBytes] of [
    [olderTab, priorHtml, "scummvm.wasm", engine],
    [newTab, newHtml, newCore, newEngine],
  ]) {
    const wasm = r2Url(wasmBytes, "scummvm.wasm");
    assert.ok(html.includes(`crossorigin=anonymous href="${wasm}">`));
    assert.equal(tab.buildVersionedAssetUrl("scummvm.wasm"), wasm);
    assert.equal(tab.buildRemoteUrl("/data", "/plugins/libsky.so"), r2Url(pluginBytes, "libsky.wasm"));
    assert.equal(tab.buildRemoteUrl("/data", "/plugins/index.json"), `${site}/data/plugins/index.json?v=build`);
    assert.equal(tab.buildRemoteUrl("https://other.example/data", "/plugins/libsky.so"), "https://other.example/data/plugins/libsky.so?v=build");
  }
  for (const [build, expected] of [[prior, "scummvm.wasm"], [updated, newCore]]) {
    const cloud = readFileSync(build.file("cloud.html"), "utf8");
    const js = readFileSync(build.file("cloud-service.mjs"), "utf8");
    const location = new URL("/cloud.html", site);
    const context = vm.createContext({ URL, location });
    const data = cloud.match(/<script>([^<]+)<\/script>/)[1];
    const resolver = js.match(/const versioned = .*?[\s\S]+?\n      \};/)[0];
    const url = vm.runInContext(`${data}\nconst assets = SCUMMWEB_CLOUD_RUNTIME;\n${resolver}\nversioned("scummvm.wasm")`, context);
    assert.equal(url, r2Url(expected, "scummvm.wasm"));
    assert.match(cloud, /cloud-service\.mjs\?v=sha-[0-9a-f]{24}/);
    assert.ok(readFileSync(build.file("doc/scummvm-source.html"), "utf8").includes(r2Url(archive, "scummvm-source.zip")));
  }
});

test("a missing packaging hook fails before removing the runtime files", async (t) => {
  const { output, config, file, request } = fixture(t);
  const original = readFileSync(config);
  const verified = await verifyPublicRuntime(join(output, "static"), request);
  writeFileSync(file("cloud.html"), "<html></html>");
  await assert.rejects(externalizeRuntime(output, verified), /runtime hook in cloud.html/);
  assert.deepEqual(readFileSync(config), original);
  for (const path of paths) assert.ok(existsSync(file(path)));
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
