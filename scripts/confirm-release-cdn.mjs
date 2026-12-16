// Operator-side only. Never run this credentialed helper on unreviewed code.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
import { DEFAULT_GAMES_ORIGIN } from "../lib/site-config.mjs";
import { immutableCacheControl, publicReleaseAsset } from "../lib/public-release-assets.mjs";
import { nextAddress, sha256Of, verifyPublicReleaseAsset } from "./public-release-publication.mjs";

const repo = "tsilva/scummweb";
const repositoryId = 1194484994;
const variable = "SCUMMWEB_PUBLIC_VERIFIED_MANIFEST";
const receipt = "public-asset-receipt.yml";
const maxSize = 160 * 1024 * 1024;
const execute = promisify(execFile);
const digestPattern = /^[a-f0-9]{64}$/;

export async function readManifest(artifact, bytes, run) {
  const ref = artifact.workflow_run;
  assert.ok(ref.id === run.id && ref.head_sha === run.head_sha && ref.head_branch === "main" &&
    ref.repository_id === repositoryId && ref.head_repository_id === repositoryId, "Artifact run mismatch");
  assert.ok(!artifact.expired && artifact.size_in_bytes === bytes.length && bytes.length <= maxSize &&
    artifact.digest === "sha256:" + sha256Of(bytes), "GitHub archive digest mismatch");
  const zip = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  try {
    const entries = (await zip.getEntries()).filter(entry => entry.filename === "publication.json");
    assert.ok(entries.length === 1 && entries[0].uncompressedSize <= 1024 * 1024, "Missing or ambiguous manifest");
    const manifest = await entries[0].getData(new Uint8ArrayWriter(), { checkSignature: true });
    const { objects } = JSON.parse(new TextDecoder().decode(manifest));
    validateObjects(objects, `gha-${run.id}-${run.run_attempt}`);
    return { objects, digest: sha256Of(manifest) };
  } finally {
    await zip.close();
  }
}

export function validateObjects(objects, deployment) {
  assert.ok(Array.isArray(objects) && objects.length >= 2 && objects.length <= 1024, "Invalid release plan");
  const keys = new Set();
  for (const asset of objects) {
    const { key, sha256, size, contentType, url } = asset;
    const tail = key.match(/^site-assets\/[a-f0-9]{64}(\/.+)$/)?.[1];
    const expected = tail ? publicReleaseAsset(tail, sha256) : nextAddress(key, sha256, deployment);
    assert.ok(!keys.has(key) && expected.key === key && url === expected.url &&
      (!expected.contentType || expected.contentType === contentType) &&
      typeof contentType === "string" && asset.cacheControl === immutableCacheControl &&
      Number.isSafeInteger(size) && size >= 0 && size <= 16 * 1024 * 1024, "Invalid public object");
    keys.add(key);
  }
}

export async function verifyCdn({ objects, digest }, request = fetch, pause = sleep) {
  // The upload is complete. Retry transient edge propagation failures.
  async function get(url, options, retries = 5) {
    for (let attempt = 0; ; attempt++) {
      const response = await request(url, options);
      if (attempt === retries || ![404, 408, 429, 500, 502, 503, 504].includes(response.status)) return response;
      await response.body?.cancel();
      await pause(Math.min(5000, 1000 * (attempt + 1)));
    }
  }
  assert.match(digest, digestPattern);
  const manifest = await get(`${DEFAULT_GAMES_ORIGIN}/site-assets/${digest}/publication.json?v=${digest}`,
    { redirect: "error", signal: AbortSignal.timeout(120000) }, 18);
  assert.equal(manifest.status, 200);
  assert.equal(sha256Of(new Uint8Array(await manifest.arrayBuffer())), digest, "CDN manifest mismatch");
  const queue = objects.values();
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (const asset of queue) {
      await verifyPublicReleaseAsset(asset, get, { range: asset.key.includes("/data/") });
    }
  }));
}

async function gh(...args) {
  const { stdout } = await execute("gh", args, { timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
  return stdout.trim();
}
const api = async path => JSON.parse(await gh("api", "repos/" + repo + "/" + path));

export function checkRun(run, sha, id, starting = false) {
  assert.ok(run.id === id && run.head_sha === sha && run.head_branch === "main" &&
    run.repository.id === repositoryId && run.head_repository.id === repositoryId &&
    ["workflow_dispatch", "workflow_run"].includes(run.event) &&
    run.path === ".github/workflows/production-delivery.yml" &&
    (run.status === "in_progress" || (starting && ["queued", "waiting", "pending"].includes(run.status))) &&
    Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0,
  "Expected an active ScummWEB main delivery for the approved commit");
}

export function storageReady({ jobs, total_count: total }, run) {
  assert.ok(Array.isArray(jobs) && Number.isSafeInteger(total) && total <= 100);
  if (jobs.length !== total) return false;
  const publishers = jobs.filter(j => j.name === "publish / publish-assets / publish");
  assert.ok(publishers.length <= 1, "Ambiguous publisher");
  const [job] = publishers;
  if (!job) return false;
  assert.ok(job.run_id === run.id && job.run_attempt === run.run_attempt &&
    job.head_sha === run.head_sha && job.head_branch === "main", "Mismatched publisher");
  assert.notEqual(job.status, "completed", "Publisher is no longer waiting");
  if (job.status !== "in_progress") return false;
  const steps = job.steps.filter(s => s.name === "Store immutable ScummWEB assets");
  assert.ok(steps.length <= 1, "Ambiguous storage step");
  if (steps[0]?.status !== "completed") return false;
  assert.equal(steps[0].conclusion, "success", "Storage verification failed");
  return true;
}

const jobsPath = run => `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`;

export async function waitForStorage(run, read = api, pause = sleep) {
  for (let poll = 0; poll < 65; poll++) {
    if (storageReady(await read(jobsPath(run)), run)) return;
    if (poll % 10 === 9) {
      const current = await read("actions/runs/" + run.id);
      checkRun(current, run.head_sha, run.id, true);
      assert.equal(current.run_attempt, run.run_attempt);
    }
    await pause(poll < 20 ? 1000 : 5000);
  }
  throw new Error("Missing verified storage for this attempt");
}

export async function confirm(run, digest, cli = gh, read = api, pause = sleep) {
  assert.match(digest, digestPattern);
  const current = async () => cli("variable", "get", variable, "-R", repo);
  const set = value => cli("variable", "set", variable, "-R", repo, "--body", value);
  const [previous, main, live, jobs] = await Promise.all([
    current(), read("git/ref/heads/main"), read("actions/runs/" + run.id), read(jobsPath(run)),
  ]);
  assert.match(previous, digestPattern);
  assert.equal(main.object.sha, run.head_sha);
  checkRun(live, run.head_sha, run.id);
  assert.equal(live.run_attempt, run.run_attempt);
  assert.ok(storageReady(jobs, run), "Publisher is no longer waiting");
  assert.equal(await current(), previous, "Concurrent receipt update");
  try {
    await set(digest);
    await cli("workflow", "run", receipt, "-R", repo, "--ref", "main",
      "-f", "run_id=" + run.id, "-f", "manifest=" + digest);
    for (let i = 0; i < 24; i++) {
      await pause(5000);
      const { workflow_runs: runs } = await read(`actions/workflows/${receipt}/runs?branch=main&event=workflow_dispatch&per_page=10`);
      const result = runs.find(r => r.head_sha === run.head_sha && r.display_title === `R2 ${run.id} ${digest}`);
      if (result?.status === "completed") {
        assert.equal(result.conclusion, "success", "Independent receipt failed");
        return result.id;
      }
    }
    throw new Error("Independent receipt timed out");
  } finally {
    if (await current() === digest) await set(previous);
    assert.equal(await current(), previous, "Receipt variable changed concurrently. Check manually.");
  }
}

async function watch(id, sha) {
  assert.ok(Number.isSafeInteger(id) && id > 0 && /^[a-f0-9]{40}$/.test(sha));
  const path = "actions/runs/" + id;
  const run = await api(path);
  checkRun(run, sha, id, true);
  const name = `scummweb-public-assets-${sha}-${run.run_attempt}`;
  const started = Date.now();
  for (let i = 0; i < 60; i++) {
    const { artifacts, total_count: total } = await api(path + "/artifacts?per_page=100");
    if (artifacts.length !== total) {
      await sleep(1500);
      continue;
    }
    const matches = artifacts.filter(a => a.name === name || a.name.startsWith(name + "-"));
    if (!matches.length) {
      await sleep(5000);
      continue;
    }
    assert.equal(matches.length, 1);
    const [artifact] = matches;
    assert.ok(Number.isSafeInteger(artifact.id) && artifact.size_in_bytes <= maxSize);
    const { stdout } = await execute("gh", ["api", `repos/${repo}/actions/artifacts/${artifact.id}/zip`],
      { encoding: "buffer", timeout: 240000, maxBuffer: maxSize });
    const manifest = await readManifest(artifact, stdout, run);
    if (artifact.name !== name) {
      assert.ok(["true", "false"].some(mode => artifact.name === name + "-" + manifest.digest + "-" + mode),
        "Artifact name does not bind the verified manifest");
    }
    console.log("Matched GitHub artifact", artifact.id, artifact.size_in_bytes, manifest.digest);
    const downloaded = Date.now();
    await waitForStorage(run);
    const ready = Date.now();
    await verifyCdn(manifest);
    console.log("Artifact ms", downloaded - started, "storage wait ms", ready - downloaded,
      "CDN verification ms", Date.now() - ready);
    console.log("Verified", manifest.objects.length, "public objects");
    console.log("Confirmed receipt", await confirm(run, manifest.digest));
    return;
  }
  throw new Error("Timed out waiting for the publication artifact");
}

if (import.meta.main) {
  const [id, sha] = process.argv.slice(2);
  await watch(Number(id), sha);
}
