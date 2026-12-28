import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { parse } from "yaml";
import { authorizeRuntime, serveRuntime } from "../cloudflare/runtime-publisher.mjs";
import { runtimeNeedsPublication } from "../scripts/externalize-runtime.mjs";
import { proofFor, validateProof } from "../scripts/runtime-handoff.mjs";
import { publicationByDigest } from "../scripts/runtime-publication.mjs";
import { collectRuntimeInventory } from "../scripts/scan-runtime-cleanup.mjs";

const hash = data => createHash("sha256").update(data).digest("hex");
const yaml = file => parse(readFileSync(file, "utf8"));
const ci = yaml(".github/workflows/ci.yml").jobs;
const publisher = yaml(".github/workflows/runtime-publish.yml").jobs.publish;
const action = yaml(".github/actions/build-prebuilt/action.yml").runs.steps;
const client = publisher.steps.find(s => s.id === "publish").run.split("<<'JS'\n")[1].split("\nJS\n")[0];
const origin = "https://games.scummweb.tsilva.eu";
const endpoint = "https://scummweb-runtime-publisher.eng-tiago-silva.workers.dev";
const identity = { sha: "a".repeat(40), run: "355", attempt: "2" };

test("only a gated main push can enter the isolated runtime publisher", () => {
  const job = ci["publish-runtime"];
  assert.deepEqual(job.needs, ["application", "build", "production-scan", "dependency-review"]);
  assert.match(job.if, /github.event_name == 'push'.*refs\/heads\/main.*1194484994.*outputs.runtime == 'true'/s);
  assert.doesNotMatch(job.if, /always\(|\|\|/);
  assert.equal(job.uses, "./.github/workflows/runtime-publish.yml");
  assert.equal(job.with["artifact-id"], "${{ needs.build.outputs.artifact }}");
  assert.equal(job.with.manifest, "${{ needs.build.outputs.manifest }}");
  assert.deepEqual(job.permissions, { actions: "read", "id-token": "write" });
  assert.equal(publisher.environment.name, "Production");
  assert.doesNotMatch(JSON.stringify(publisher), /checkout|secrets\.|contents: write/);
  assert.match(publisher.steps[1].uses, /^actions\/download-artifact@[0-9a-f]{40}$/);
  assert.equal(publisher.steps[1].with["artifact-ids"], "${{ inputs.artifact-id }}");
  const check = action.findIndex(s => s.run?.includes("runtime-handoff.mjs check"));
  assert(check > 0 && check < action.findIndex(s => s.run?.includes("--stage")));
  assert.equal(action[check - 1].with["run-id"], "${{ github.event.workflow_run.id }}");
  assert.equal(action[check].env.CI_ATTEMPT, "${{ github.event.workflow_run.run_attempt }}");
});

test("runtime token fixes the audience, canonical CI, attempt, workflow and commit", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), alg: "RS256", kid: "example" };
  const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = 1760000000;
  const claims = {
    iss: "https://token.actions.githubusercontent.com", aud: endpoint, repository: "tsilva/scummweb",
    repository_id: "1194484994", repository_owner_id: "26742", ref: "refs/heads/main", event_name: "push",
    runner_environment: "github-hosted", environment: "Production", sha: identity.sha,
    workflow_ref: "tsilva/scummweb/.github/workflows/ci.yml@refs/heads/main",
    job_workflow_ref: "tsilva/scummweb/.github/workflows/runtime-publish.yml@refs/heads/main",
    workflow_sha: identity.sha, job_workflow_sha: identity.sha, run_id: identity.run, run_attempt: identity.attempt,
    iat: now - 60, nbf: now - 60, exp: now + 240,
  };
  const headers = new Headers({ "X-Commit": identity.sha, "X-Run": identity.run, "X-Attempt": identity.attempt });
  const check = updates => {
    const body = b64({ alg: "RS256", kid: "example" }) + "." + b64({ ...claims, ...updates });
    const jwt = body + "." + sign("sha256", Buffer.from(body), privateKey).toString("base64url");
    return authorizeRuntime(jwt, headers, async () => Response.json({ keys: [jwk] }), now, () => {});
  };
  assert(await check({}));
  for (const key of Object.keys(claims)) assert.equal(await check({ [key]: "other" }), false, key);
});

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "runtime-publish-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "runtime");
  const write = (name, bytes) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), bytes);
  };
  const core = Buffer.from([0, 97, 115, 109, 1]);
  const plugin = Buffer.from([0, 97, 115, 109, 2]);
  const source = Buffer.from("source");
  write("scummvm.js", "loader");
  write("scummvm.wasm", core);
  write("data/plugins/libsky.so", plugin);
  write("doc/scummvm-source.zip", source);
  write("source-info.json", JSON.stringify({ corresponding_source: {
    archive: "/doc/scummvm-source.zip", archive_sha256: hash(source),
    runtime_sha256: { "scummvm.js": hash("loader"), "scummvm.wasm": hash(core), "data/plugins/libsky.so": hash(plugin) },
  } }));
  const proof = await proofFor(root, identity);
  const plan = proof.publication;
  write("runtime-proof.json", JSON.stringify(proof));
  const records = new Map(), writes = [];
  const bucket = {
    head: key => records.get(key),
    async put(key, input, options) {
      assert.equal(options.onlyIf.get("if-none-match"), "*");
      const data = Buffer.from(await new Response(input).arrayBuffer());
      assert.equal(hash(data), options.sha256);
      if (records.has(key)) return null;
      const item = { data, size: data.length, checksums: { sha256: Buffer.from(options.sha256, "hex") },
        httpMetadata: options.httpMetadata };
      records.set(key, item);
      writes.push(key);
      return item;
    },
  };
  const manifest = "runtime/manifests/" + plan.manifestSha256 + ".json";
  const config = {};
  async function request(url, options = {}) {
    assert.equal(options.redirect, "error");
    const { origin: host, pathname } = new URL(url);
    const key = pathname.slice(1);
    if (host === "https://issuer.test") {
      assert.equal(url.searchParams.get("audience"), endpoint);
      return Response.json({ value: "temporary" });
    }
    if (host === endpoint) {
      if (config.reject === key) return new Response(null, { status: 409 });
      const headers = { ...options.headers, "Content-Length": String(Buffer.byteLength(options.body)) };
      return serveRuntime(new Request(url, { ...options, headers }), bucket, async token => token === "temporary");
    }
    assert.equal(host, origin);
    assert(!options.headers?.Authorization);
    const entry = records.get(key);
    if (!entry) return new Response(null, { status: 404 });
    const headers = { "cache-control": entry.httpMetadata.cacheControl, "content-type": entry.httpMetadata.contentType,
      "access-control-allow-origin": "*" };
    if (options.headers?.Range) {
      assert.equal(options.headers.Range, "bytes=0-3");
      headers["content-range"] = "bytes 0-3/" + entry.size;
      return new Response(entry.data.subarray(0, 4), { status: config.badRange ? 200 : 206, headers });
    }
    return new Response(config.corrupt === key ? Buffer.alloc(entry.size) : entry.data, { headers });
  }
  // Execute the actual no-checkout workflow client with an in-memory R2 and CDN.
  const path = join(dir, "client.mjs");
  const env = {
    RUNNER_TEMP: dir, GITHUB_SHA: identity.sha, GITHUB_RUN_ID: identity.run, GITHUB_RUN_ATTEMPT: identity.attempt,
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://issuer.test/token", MANIFEST: plan.manifestSha256,
    GITHUB_STEP_SUMMARY: join(dir, "summary"),
  };
  writeFileSync(path, "const process = {env:" + JSON.stringify(env) + "};\n" + client);
  let count = 0;
  async function publish() {
    const original = global.fetch;
    try {
      global.fetch = request;
      await import(pathToFileURL(path).href + "?run=" + count++);
    } finally { global.fetch = original; }
  }
  return { dir, root, proof, plan, bucket, records, writes, manifest, config, request, publish, write };
}

test("new runtime publishes only absent bytes and supports receipt reuse and retention", async t => {
  const f = await fixture(t);
  const { plan, root, request, writes, manifest } = f;
  assert(await runtimeNeedsPublication(root, undefined, request));
  await assert.rejects(publicationByDigest(plan.manifestSha256, { request }));
  await f.publish();
  assert.deepEqual(writes, [...plan.assets.map(a => a.key), manifest]);
  assert.equal(await runtimeNeedsPublication(root, undefined, request), false);
  assert.deepEqual(await publicationByDigest(plan.manifestSha256, { request }), plan);
  const inventory = await collectRuntimeInventory({ references: { dpl_current: plan.manifestSha256 }, request });
  assert.deepEqual(inventory.deployments[0].manifest, plan);
  await f.publish();
  assert.equal(writes.length, 4, "retry must never overwrite");
  f.config.corrupt = manifest;
  await assert.rejects(runtimeNeedsPublication(root, undefined, request));
  await assert.rejects(runtimeNeedsPublication(root, undefined, async () => new Response(null, { status: 403 })));
});

test("partial upload, wrong bytes and range failures leave no receipt and recover on retry", async t => {
  const f = await fixture(t);
  const { assets } = f.plan;
  f.config.reject = assets[1].key;
  await assert.rejects(f.publish(), /409/);
  assert.deepEqual(f.writes, [assets[0].key]);
  delete f.config.reject;
  f.config.corrupt = assets[0].key;
  await assert.rejects(f.publish(), /strictly equal/);
  assert.equal(f.writes.length, 1);
  delete f.config.corrupt;
  f.config.badRange = true;
  await assert.rejects(f.publish(), /206/);
  assert(!f.records.has(f.manifest));
  delete f.config.badRange;
  await f.publish();
  assert.deepEqual(f.writes, [...assets.map(a => a.key), f.manifest]);
});

test("stale CI proof or modified input cannot authorize a different runtime", async t => {
  const f = await fixture(t);
  await validateProof(f.root, identity, f.proof);
  for (const change of [{ run: "1" }, { attempt: "3" }, { sha: "c".repeat(40) }]) {
    await assert.rejects(validateProof(f.root, { ...identity, ...change }, f.proof));
  }
  f.write("doc/scummvm-source.zip", "tamper");
  await assert.rejects(f.publish());
  assert.equal(f.writes.length, 0);
});

test("runtime Worker refuses unrelated keys, oversized files, malformed receipts and unauthorized writes", async t => {
  const f = await fixture(t);
  const upload = (key, size, type, method = "PUT", auth = true) => serveRuntime(new Request(endpoint + "/" + key, {
    method, body: "{}", headers: { "Content-Type": type, "Content-Length": size, Authorization: "Bearer mock" },
  }), f.bucket, async () => auth);
  const wasm = f.plan.assets[0].key;
  for (const key of ["artwork/x", "site-assets/file", "runtime/test.zip", wasm + "?other"]) {
    assert.equal((await upload(key, 2, "application/wasm")).status, 404);
  }
  assert.equal((await upload(wasm, 2, "application/wasm", "DELETE")).status, 405);
  assert.equal((await upload(wasm, 2, "application/wasm", "PUT", false)).status, 401);
  assert.equal((await upload(wasm, 80 * 1024 * 1024, "application/wasm")).status, 413);
  assert.equal((await upload(wasm, 2, "application/zip")).status, 415);
  assert.equal((await upload(f.manifest, 2, "application/json")).status, 422);
  assert.equal(f.records.size, 0);
});
