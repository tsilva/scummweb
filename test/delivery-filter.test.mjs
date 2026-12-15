import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";

const workflow = file => parse(readFileSync(".github/workflows/" + file + ".yml", "utf8")).jobs;
const { changes, publish, secrets } = workflow("production-delivery");
const { audit } = workflow("lighthouse-ci");
const base = "a".repeat(40);
const skipped = "b".repeat(40);
const head = "c".repeat(40);


function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "scummweb-delivery-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const json = (file, value) => writeFileSync(join(root, file), JSON.stringify(value));
  json("skip", { total_count: 1, jobs: [{ name: changes.name, conclusion: "success",
    run_id: 2, run_attempt: 1, head_sha: skipped, steps: [
      { name: "Record intentional delivery skip", conclusion: "success" },
    ] }] });
  json("release", { total_count: 1, jobs: [{ name: "publish / promote", conclusion: "success",
    run_id: 1, run_attempt: 2, head_sha: base }] });
  writeFileSync(join(root, "gh"), `#!/bin/bash
case "$2" in
  */runs/2/attempts/1/jobs*) cat skip ;;
  */runs/1/attempts/2/jobs*) cat release ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  const execute = (script, extra) => {
    const output = join(root, "output");
    writeFileSync(output, "");
    execFileSync("bash", ["-eo", "pipefail", "-c", script], { cwd: root, stdio: "pipe", env: {
      PATH: root + ":" + process.env.PATH, GITHUB_REPOSITORY: "tsilva/scummweb",
      GITHUB_EVENT_NAME: "workflow_run", GITHUB_RUN_NUMBER: "3", GITHUB_SHA: head,
      RUNNER_TEMP: root, GITHUB_OUTPUT: output, ...extra,
    } });
    return Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").filter(Boolean).map(s => s.split("=")));
  };
  return {
    json,
    classify: (RUN, ATTEMPT, SHA) => execute(audit.steps[0].run, { RUN, ATTEMPT, SHA }).state,
  };
}

test("ScummWEB classifies delivery-sensitive files and passes only confirmed history", () => {
  const diff = changes.steps.find(step => step.id === "diff");
  const matches = (file, pattern) => execFileSync("jq", ["-nr", "--arg", "file", file,
    "--arg", "pattern", diff.with[pattern], "$file | test($pattern)"], { encoding: "utf8" }).trim() === "true";
  for (const file of ["scripts/verify-public-release-assets.mjs", "app/shared-catalog-data.js", "web-shell/a",
    "data/runtime-publications/digest.json", "lib/site-config.mjs"]) assert.ok(matches(file, "full-check-pattern"));
  assert.ok(matches("agent-backbone/test/one.test.js", "extra-test-pattern"));
  assert.ok(matches("scripts/test/one.test.mjs", "extra-test-pattern"));
  assert.ok(!matches("scripts/test/helpers/data.test.mjs", "extra-test-pattern"));
  assert.match(publish.with["previous-release"], /needs\.changes\.outputs\.base/);
  assert.match(publish.with["storage-only"], /SCUMMWEB_FULL_CDN_CHECK/);
  for (const job of [publish, secrets]) assert.match(job.if, /needs\.changes\.outputs\.skip_delivery != 'true'/);
});

test("only explicit skips bypass Lighthouse and missing job evidence fails closed", t => {
  const { classify, json } = fixture(t);
  assert.equal(classify("2", "1", skipped), "skipped");
  assert.equal(classify("1", "2", base), "promoted");
  assert.throws(() => classify("2", "1", head));
  json("skip", { total_count: 1, jobs: [] });
  assert.throws(() => classify("2", "1", skipped));
  for (const step of audit.steps.slice(1)) assert.match(step.if, /delivery.outputs.state != 'skipped'/);
});

test("early publication without promotion cannot trigger a live audit for this release", t => {
  const { classify, json } = fixture(t);
  const jobs = ["publish / handoff", "publish / upload / upload", "publish / publish-assets / publish"]
    .map(name => ({ name, conclusion: "success", run_id: 2, run_attempt: 1, head_sha: skipped }));
  json("skip", { total_count: jobs.length, jobs });
  assert.throws(() => classify("2", "1", skipped));
});
