import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { authorized, serve } from "../cloudflare/site-asset-publisher.mjs";
import { describePublicReleaseFile, sha256Of } from "../scripts/public-release-publication.mjs";

const origin = "https://scummweb-site-asset-publisher.eng-tiago-silva.workers.dev";
const oidc = "https://token.actions.githubusercontent.com";
const now = 1760000000;

test("the publisher accepts only signed GitHub Production jobs from the selected workflows", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), alg: "RS256", kid: "example" };
  const data = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = {
    iss: oidc, aud: origin, repository_id: "1194484994", repository_owner_id: "26742",
    repository: "tsilva/scummweb", ref: "refs/heads/main", environment: "Production",
    runner_environment: "github-hosted", event_name: "workflow_run",
    workflow_ref: "tsilva/scummweb/.github/workflows/production-delivery.yml@refs/heads/main",
    job_workflow_ref: "tsilva/scummweb/.github/workflows/public-asset-publish.yml@refs/heads/main",
    job_workflow_sha: "a".repeat(40),
    sha: "a".repeat(40), iat: now - 20, nbf: now - 20, exp: now + 280,
  };
  const token = (updates = {}) => {
    const body = `${data({ alg: "RS256", kid: "example" })}.${data({ ...claims, ...updates })}`;
    return `${body}.${sign("sha256", Buffer.from(body), privateKey).toString("base64url")}`;
  };
  const keys = async (url, options) => {
    assert.equal(url, `${oidc}/.well-known/jwks`);
    assert.equal(options.redirect, "manual");
    return Response.json({ keys: [jwk] });
  };
  const check = (jwt) => authorized(jwt, keys, now, () => {});
  assert.ok(await check(token()));
  assert.equal(await check(token({ ref: "refs/heads/another" })), false);
  assert.equal(await check(token({ aud: "other" })), false);
  assert.equal(await check(token({ repository_id: "12" })), false);
  assert.equal(await check(token({ job_workflow_ref: claims.workflow_ref })), false);
  assert.equal(await check(token({ job_workflow_sha: "b".repeat(40) })), false);
  assert.equal(await check(token({ exp: now })), false);
  assert.equal(await check(token().replace(/\.[^.]+$/, ".invalid")), false);
  assert.equal(await authorized(token(), async () =>
    new Response(null, { status: 302, headers: { Location: "https://example.test/keys" } }), now, () => {}), false);
});

test("the Worker creates content-addressed objects once and rejects changed bytes or metadata", async () => {
  const body = JSON.stringify({ catalog: true });
  const file = describePublicReleaseFile("/catalog.json", body);
  const stored = new Map();
  let created = 0;
  const bucket = {
    put(key, bytes, options) {
      assert.equal(options.onlyIf.get("if-none-match"), "*");
      if (stored.has(key)) return null;
      created += 1;
      const body = Buffer.from(bytes);
      const sha256 = Uint8Array.from(createHash("sha256").update(body).digest()).buffer;
      assert.equal(Buffer.from(sha256).toString("hex"), options.sha256);
      const obj = { body, size: body.length, httpMetadata: options.httpMetadata, checksums: { sha256 } };
      stored.set(key, obj);
      return obj;
    },
    head: (key) => stored.get(key),
  };
  const valid = origin + "/" + file.key;
  const upload = () => serve(new Request(valid, {
    method: "PUT", body, headers: { Authorization: "Bearer trusted", "Content-Type": file.contentType,
      "Content-Length": String(Buffer.byteLength(body)), "X-Asset-SHA256": file.sha256 },
  }), bucket, async (token) => token === "trusted");
  assert.equal((await upload()).status, 201);
  assert.equal((await upload()).status, 204);
  assert.equal(created, 1);
  assert.equal(stored.get(file.key).body.toString(), body);
  assert.equal(stored.get(file.key).httpMetadata.cacheControl, file.cacheControl);
  assert.equal((await serve(new Request(valid, { method: "DELETE" }), bucket)).status, 405);
  assert.equal((await serve(new Request(valid, { method: "PUT" }), bucket)).status, 401);
  assert.equal((await serve(new Request(`${origin}/artwork/other`, { method: "PUT" }), bucket)).status, 404);
  const changed = await serve(new Request(valid, {
    method: "PUT", body: "bad",
    headers: { Authorization: "Bearer trusted", "Content-Type": "application/json", "Content-Length": "3" },
  }), bucket, async () => true);
  assert.equal(changed.status, 422);
  assert.equal(created, 1);
  stored.get(file.key).httpMetadata.contentType = "text/plain";
  assert.equal((await upload()).status, 409);
});

function checkBatch(entries, allow = true, bucket = {}) {
  const body = JSON.stringify(entries);
  return serve(new Request(origin + "/verify", {
    method: "POST", body,
    headers: { Authorization: "Bearer trusted", "Content-Length": String(Buffer.byteLength(body)) },
  }), bucket, async () => allow);
}

test("batch checks authenticate and reject wrong scope, oversized requests and metadata drift", async () => {
  const item = describePublicReleaseFile("/sample.json", "{}");
  assert.equal((await checkBatch([item], false)).status, 401);
  assert.equal((await checkBatch([{ ...item, key: "runtime/x" }])).status, 400);
  assert.equal((await checkBatch([{ ...item, key: item.key + "/../escape" }])).status, 400);
  assert.equal((await checkBatch(Array(33).fill(item))).status, 400);
  assert.equal((await checkBatch([item], true, { head: () => ({ size: 2 }) })).status, 409);
  assert.deepEqual(await (await checkBatch([item], true, { head: () => null })).json(), { checked: 1, missing: [0] });
});

test("a full batch reports missing assets by their original positions across lookup groups", async () => {
  const entries = Array.from({ length: 32 }, (_, i) => describePublicReleaseFile(`/item-${i}.json`, String(i)));
  const missing = [0, 4, 5, 17, 31];
  const stored = new Map();
  for (const [i, { key, size, contentType, cacheControl, sha256 }] of entries.entries()) {
    if (missing.includes(i)) continue;
    stored.set(key, {
      size, httpMetadata: { contentType, cacheControl },
      checksums: { sha256: Uint8Array.from(Buffer.from(sha256, "hex")).buffer },
    });
  }
  const response = await checkBatch(entries, true, { head: (key) => stored.get(key) ?? null });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { checked: entries.length, missing });
});

test("native Next keys require matching MIME and checksum and cannot be overwritten", async () => {
  const key = "site-assets/next/_next/static/chunks/1234abcd.js";
  let stored;
  const bucket = {
    put(_, bytes, { httpMetadata, onlyIf }) {
      assert.equal(onlyIf.get("if-none-match"), "*");
      if (stored) return null;
      stored = { size: bytes.byteLength, httpMetadata,
        checksums: { sha256: Uint8Array.from(Buffer.from(sha256Of(Buffer.from(bytes)), "hex")).buffer } };
      return stored;
    },
    head: () => stored,
  };
  const upload = async (body, sha = sha256Of(body), type = "text/javascript", suffix = "") =>
    (await serve(new Request(origin + "/" + key + suffix, {
      method: "PUT", body, headers: { Authorization: "Bearer trusted", "Content-Type": type,
        "Content-Length": String(body.length), "X-Asset-SHA256": sha },
    }), bucket, async () => true)).status;
  assert.equal(await upload("one", ""), 400);
  assert.equal(await upload("one", sha256Of("one"), "text/css"), 400);
  assert.equal(await upload("one", undefined, undefined, ".map"), 404);
  assert.equal(await upload("one", sha256Of("two")), 422);
  assert.equal(await upload("one"), 201);
  assert.equal(await upload("one"), 204);
  assert.equal(await upload("two"), 409);
});
