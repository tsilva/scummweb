import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { authorized, serve } from "../cloudflare/site-asset-publisher.mjs";
import { publishSiteAssets } from "../scripts/publish-site-assets.mjs";
import { describePublicReleaseFile, sha256Of, writeReleaseObject } from "../scripts/public-release-publication.mjs";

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

test("the Actions client only creates verified objects, and retries preserve existing bytes", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "scummweb-assets-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const files = [];
  for (const name of ["catalog.json", "gallery-artwork.json"]) {
    const body = Buffer.from(JSON.stringify({ name }));
    const file = describePublicReleaseFile(`/${name}`, body);
    await writeReleaseObject(directory, file, body);
    files.push(file);
  }
  const manifest = JSON.stringify({ objects: files });
  await writeFile(join(directory, "publication.json"), manifest);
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
  const fakeFetch = async (input, options) => {
    const url = new URL(input);
    if (url.origin === origin) {
      return serve(new Request(url, { ...options, headers: {
        ...options.headers, "Content-Length": String(Buffer.byteLength(options.body)),
      } }), bucket, async (token) => token === "trusted");
    }
    assert.equal(url.origin, "https://games.scummweb.tsilva.eu");
    const obj = stored.get(url.pathname.slice(1));
    return new Response(obj.body, { headers: {
      "Access-Control-Allow-Origin": "https://scummweb.tsilva.eu",
      "Content-Type": obj.httpMetadata.contentType,
      "Cache-Control": obj.httpMetadata.cacheControl,
    } });
  };
  const first = await publishSiteAssets(directory, fakeFetch, async () => "trusted");
  assert.equal(first.uploaded, 2);
  assert.equal(first.publicChecks, 2);
  assert.equal(stored.get(`site-assets/${sha256Of(manifest)}/publication.json`).body.toString(), manifest);
  const repeat = await publishSiteAssets(directory, fakeFetch, async () => "trusted", undefined, files);
  assert.equal(repeat.uploaded, 0);
  assert.equal(repeat.reused, 2);
  assert.equal(created, 3);
  const challenged = (input, options) => new URL(input).origin === origin
    ? fakeFetch(input, options)
    : new Response(null, { status: 403, headers: { "cf-mitigated": "challenge" } });
  await assert.rejects(publishSiteAssets(directory, challenged, async () => "trusted", "a".repeat(64)),
    /Cloudflare challenged verification/);
  await publishSiteAssets(directory, challenged, async () => "trusted", sha256Of(manifest));
  const missing = (input, options) => new URL(input).origin === origin
    ? fakeFetch(input, options)
    : new Response(null, { status: 404 });
  await assert.rejects(publishSiteAssets(directory, missing, async () => "trusted", sha256Of(manifest)),
    /Expected 200, received 404/);
  assert.equal(created, 3);
  stored.delete(files[1].key);
  const repair = await publishSiteAssets(directory, fakeFetch, async () => "trusted", undefined, files);
  assert.equal(repair.uploaded, 1);
  assert.equal(repair.reused, 1);
  const valid = `${origin}/${files[0].key}`;
  assert.equal((await serve(new Request(valid, { method: "DELETE" }), bucket)).status, 405);
  assert.equal((await serve(new Request(valid, { method: "PUT" }), bucket)).status, 401);
  assert.equal((await serve(new Request(`${origin}/artwork/other`, { method: "PUT" }), bucket)).status, 404);
  const changed = await serve(new Request(valid, {
    method: "PUT", body: "bad",
    headers: { Authorization: "Bearer trusted", "Content-Type": "application/json", "Content-Length": "3" },
  }), bucket, async () => true);
  assert.equal(changed.status, 422);
  assert.equal(created, 4);
});

test("batch checks authenticate and reject wrong scope, oversized requests and metadata drift", async () => {
  const item = describePublicReleaseFile("/sample.json", "{}");
  const check = (entries, allow = true, bucket = {}) => {
    const body = JSON.stringify(entries);
    return serve(new Request(origin + "/verify", {
      method: "POST", body,
      headers: { Authorization: "Bearer trusted", "Content-Length": String(Buffer.byteLength(body)) },
    }), bucket, async () => allow);
  };
  assert.equal((await check([item], false)).status, 401);
  assert.equal((await check([{ ...item, key: "runtime/x" }])).status, 400);
  assert.equal((await check([{ ...item, key: item.key + "/../escape" }])).status, 400);
  assert.equal((await check(Array(33).fill(item))).status, 400);
  assert.equal((await check([item], true, { head: () => ({ size: 2 }) })).status, 409);
  assert.deepEqual(await (await check([item], true, { head: () => null })).json(), { checked: 1, missing: [0] });
});
