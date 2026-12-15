import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";

const script = resolve(".github/staging/submit-prebuilt.sh");
const runtime = "a".repeat(64);
const manifest = "b".repeat(64);
const url = "https://scummweb-test-tsilvas-projects.vercel.app";

function fixture(t, options = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "scummweb-stage-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, ".vercel/output/static"), { recursive: true });
  writeFileSync(join(cwd, ".vercel/output/static/runtime-storage.json"), JSON.stringify({ manifestSha256: runtime }));
  writeFileSync(join(cwd, "vercel"), `#!/bin/bash
set -eu
printf '%s\\n' "$@" >> args
for ((i=0; i<100; i++)); do
  if [[ -f uploads ]]; then break; fi
  sleep 0.05
done
test -f uploads
echo '{"status":"ok","deployment":{"id":"dpl_123","url":"${options.url ?? url}"},"other":"omit"}'
exit ${options.status ?? 0}
`, { mode: 0o700 });
  const env = {
    PATH: cwd + ":" + process.env.PATH, RUNNER_TEMP: cwd, GITHUB_SHA: "c".repeat(40),
    GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "2", PUBLIC_MANIFEST: options.catalog === false ? "" : manifest,
    GITHUB_STEP_SUMMARY: join(cwd, "summary"),
  };
  function run(phase, extra) {
    execFileSync("bash", [script, phase], { cwd, env: { ...env, ...extra, GITHUB_OUTPUT: join(cwd, phase) },
      timeout: 20000, stdio: "pipe" });
  }
  run("start", { VERCEL_TOKEN: "fixture" });
  const read = (file) => readFileSync(join(cwd, file), "utf8");
  const directory = read("start").trim().slice("directory=".length);
  function collect(extra) {
    writeFileSync(join(cwd, "uploads"), "");
    run("collect", { SUBMISSION_DIR: directory, PROMOTE: "true", SENTRY_ARTIFACT: "11", PUBLIC_ARTIFACT: "12", ...extra });
    return read("collect");
  }
  return { cwd, read, directory, collect };
}

test("Vercel submission overlaps uploads and emits only a validated unaliased deployment", async (t) => {
  const { cwd, read, directory, collect } = fixture(t);
  const deadline = Date.now() + 10000;
  while (!existsSync(join(cwd, "args")) && Date.now() < deadline) await sleep(25);
  assert.ok(existsSync(join(cwd, "args")));
  assert.ok(!existsSync(join(directory, "ready")));
  assert.equal(collect(), `url=${url}\nid=dpl_123\nruntime=${runtime}\n`);
  const args = read("args").trim().split("\n");
  assert.equal(args.filter((arg) => arg === "deploy").length, 1);
  for (const flag of ["--prebuilt", "--prod", "--skip-domain", "--no-wait", "--archive=tgz",
    "scummwebPublicManifest=" + manifest, "scummwebRuntimeManifest=" + runtime,
    "scummwebBuildCommit=" + "c".repeat(40), "prebuiltRun=123", "prebuiltRunAttempt=2"]) {
    assert.ok(args.includes(flag), flag);
  }
  assert.doesNotMatch(readFileSync(join(directory, "ready"), "utf8"), /omit/);
});

test("submission failures and unexpected deployment hosts stop the handoff", (t) => {
  for (const options of [{ status: 1 }, { url: "https://other.vercel.app" }]) {
    const { collect, cwd } = fixture(t, options);
    assert.throws(() => collect(), options.status ? /CLI exit 1/ : /invalid deployment response/);
    assert.ok(!existsSync(join(cwd, "collect")));
  }
});

test("production requires both expected artifact receipts", (t) => {
  for (const receipts of [{ SENTRY_ARTIFACT: "" }, { PUBLIC_ARTIFACT: "bad" }]) {
    const { collect, cwd } = fixture(t);
    assert.throws(() => collect(receipts), /Missing required GitHub artifact/);
    assert.ok(!existsSync(join(cwd, "collect")));
  }
});

test("standalone staging without the immutable catalog requires no upload receipts", (t) => {
  const { collect, read } = fixture(t, { catalog: false });
  assert.equal(collect({ PROMOTE: "false", PUBLIC_ARTIFACT: "", SENTRY_ARTIFACT: "" }),
    `url=${url}\nid=dpl_123\nruntime=${runtime}\n`);
  assert.doesNotMatch(read("args"), /scummwebPublicManifest/);
});
