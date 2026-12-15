import assert from "node:assert/strict";
import test from "node:test";
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import { checkRun, confirm, readManifest, validateObjects, verifyCdn } from "../scripts/confirm-release-cdn.mjs";
import { describePublicReleaseFile, sha256Of } from "../scripts/public-release-publication.mjs";

const repo = { id: 1194484994 };
const run = { id: 23, run_attempt: 1, repository: repo, head_repository: repo, head_sha: "a".repeat(40),
  head_branch: "main", path: ".github/workflows/production-delivery.yml", event: "workflow_run", status: "in_progress" };
const objects = ["one", "two"].map(text => describePublicReleaseFile("/" + text + ".json", text));
const manifest = JSON.stringify({ objects });
const digest = sha256Of(manifest);

test("only the correct main artifact and immutable public URLs can be checked", async () => {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  await zip.add("publication.json", new TextReader(manifest));
  const bytes = await zip.close();
  const artifact = { workflow_run: { ...run, repository_id: repo.id, head_repository_id: repo.id },
    size_in_bytes: bytes.length, digest: "sha256:" + sha256Of(bytes) };
  assert.deepEqual(await readManifest(artifact, bytes, run), { objects, digest });
  await assert.rejects(readManifest({ ...artifact, digest: "wrong" }, bytes, run), /digest/);
  assert.throws(() => checkRun({ ...run, head_branch: "other" }, run.head_sha, run.id));
  assert.throws(() => validateObjects([objects[0], { ...objects[1], url: "https://example.org" }], "gha-23-1"));
  assert.throws(() => validateObjects([objects[0], objects[0]], "gha-23-1"));
});

test("CDN verification checks every file and rejects corrupted bytes", async () => {
  const request = async (url, opts) => {
    assert.equal(opts.redirect, "error");
    if (url.includes("/publication.json")) return new Response(manifest);
    const object = objects.find(o => o.url === url);
    return new Response(url.includes("/one.") ? "one" : "two", { headers: {
      "Content-Type": object.contentType, "Cache-Control": object.cacheControl, "Access-Control-Allow-Origin": "*",
    } });
  };
  await verifyCdn({ objects, digest }, request);
  await assert.rejects(verifyCdn({ objects, digest }, async () => new Response("bad")), /manifest mismatch/);
});

test("only the current attempt can dispatch a receipt, restoring the previous variable on failure", async () => {
  const old = "c".repeat(64);
  let current = old, dispatched = 0;
  const cli = async (...args) => {
    if (args[1] === "get") return current;
    if (args[1] === "set") { current = args.at(-1); return; }
    assert.equal(current, digest);
    assert.deepEqual(args.slice(-4), ["-f", "run_id=23", "-f", "manifest=" + digest]);
    dispatched++;
  };
  const api = async path => {
    if (path.startsWith("git/")) return { object: { sha: run.head_sha } };
    if (path.includes("/jobs")) return { jobs: [{ ...run, run_id: 23, name: "publish / publish-assets / publish" }] };
    if (path.includes("/workflows/")) return { workflow_runs: [{ ...run, status: "completed",
      display_title: "R2 23 " + digest, conclusion: "failure" }] };
    return run;
  };
  await assert.rejects(confirm({ ...run, run_attempt: 2 }, digest, cli, api));
  assert.equal(dispatched, 0);
  await assert.rejects(confirm(run, digest, cli, api, async () => {}), /receipt failed/);
  assert.equal(current, old);
  assert.equal(dispatched, 1);
});
