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
const secondSkip = "d".repeat(40);
const head = "c".repeat(40);
const suite = { filename: "test/a.test.mjs", status: "modified" };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "scummweb-delivery-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const json = (file, value) => writeFileSync(join(root, file), JSON.stringify(value));
  json("runs", { workflow_runs: [
    { id: 2, run_attempt: 1, run_number: 2, head_sha: skipped },
    { id: 1, run_attempt: 2, run_number: 1, head_sha: base },
  ] });
  json("skip", { total_count: 1, jobs: [{ name: changes.name, conclusion: "success",
    run_id: 2, run_attempt: 1, head_sha: skipped, steps: [
      { name: "Record intentional delivery skip", conclusion: "success" },
    ] }] });
  json("release", { total_count: 1, jobs: [{ name: "publish / promote", conclusion: "success",
    run_id: 1, run_attempt: 2, head_sha: base }] });
  writeFileSync(join(root, "gh"), `#!/bin/bash
case "$2" in
  */workflows/production-delivery.yml/runs*) cat runs ;;
  */runs/50/attempts/2/jobs*) cat scan ;;
  */runs/3/attempts/1/jobs*) cat second ;;
  */runs/2/attempts/1/jobs*) cat skip ;;
  */runs/1/attempts/2/jobs*) cat release ;;
  */compare/${base}...${head}) cat diff ;;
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
    compare(files, extra) {
      json("diff", { status: "ahead", merge_base_commit: { sha: base }, files });
      return execute(changes.steps.find(step => step.id === "diff").run, extra);
    },
    classify: (RUN, ATTEMPT, SHA) => execute(audit.steps[0].run, { RUN, ATTEMPT, SHA }).state,
  };
}

test("only a complete test or documentation diff from the last promotion skips automatic delivery", t => {
  const { compare } = fixture(t);
  const docs = { filename: "docs/guide.md", status: "added" };
  assert.deepEqual(compare([suite, docs, { filename: "agent-backbone/test/sample.test.js", status: "removed" },
    { filename: "scripts/test/check.test.mjs", status: "added" }]), { base, skip_delivery: "true" });
  for (const file of [
    { ...suite, filename: "app/page.js" }, { ...suite, filename: "test/helpers/input.mjs" },
    { ...suite, status: "renamed", previous_filename: "lib/production.mjs" },
    { ...suite, status: "renamed" }, { ...suite, filename: "test/a.test.mjs\n" },
  ]) assert.equal(compare([suite, file]).skip_delivery, undefined);
  assert.deepEqual(compare([suite, { ...suite, filename: "package.json" }]), { base });
  assert.deepEqual(compare(Array(300).fill(suite)), {});
  assert.deepEqual(compare([suite], { GITHUB_EVENT_NAME: "workflow_dispatch" }), {});
  for (const job of [publish, secrets]) assert.match(job.if, /needs.changes.outputs.skip_delivery != 'true'/);
});

test("only explicit skips bypass Lighthouse and missing job evidence forces full publication", t => {
  const { classify, compare, json } = fixture(t);
  assert.equal(classify("2", "1", skipped), "skipped");
  assert.equal(classify("1", "2", base), "promoted");
  assert.throws(() => classify("2", "1", head));
  json("skip", { total_count: 1, jobs: [] });
  assert.deepEqual(compare([suite]), {});
  assert.throws(() => classify("2", "1", skipped));
  for (const step of audit.steps.slice(1)) assert.match(step.if, /delivery.outputs.state != 'skipped'/);
});

test("consecutive skips retain the promoted R2 index and cannot hide a delivery change", t => {
  const { compare, json } = fixture(t);
  json("runs", { workflow_runs: [
    { id: 3, run_attempt: 1, run_number: 3, head_sha: secondSkip },
    { id: 2, run_attempt: 1, run_number: 2, head_sha: skipped },
    { id: 1, run_attempt: 2, run_number: 1, head_sha: base },
  ] });
  json("second", { total_count: 1, jobs: [{ name: changes.name, conclusion: "success",
    run_id: 3, run_attempt: 1, head_sha: secondSkip, steps: [
      { name: "Record intentional delivery skip", conclusion: "success" },
    ] }] });
  const next = { GITHUB_RUN_NUMBER: "4" };
  assert.deepEqual(compare([suite], next), { base, skip_delivery: "true" });
  assert.deepEqual(compare([suite, { ...suite, filename: "app/page.js" }], next), { base, storage_only: "true" });
  assert.deepEqual(compare([suite, { ...suite, filename: ".github/staging/asset-handoff.mjs" }], next), { base });
});

test("parallel snapshot evidence must match the CI run, attempt and exact SHA", t => {
  const { compare, json } = fixture(t);
  const event = { CI_RUN: "50", CI_ATTEMPT: "2" };
  const scan = { name: "Production snapshot / Scan committed secrets", run_id: 50, run_attempt: 2,
    head_sha: head, status: "completed", conclusion: "success" };
  json("scan", { jobs: [scan] });
  assert.equal(compare([suite], event).verified, "true");
  for (const change of [{ run_id: 49 }, { run_attempt: 1 }, { head_sha: skipped }, { conclusion: "failure" }]) {
    json("scan", { jobs: [{ ...scan, ...change }] });
    assert.equal(compare([suite], event).verified, undefined);
  }
});

test("early publication without promotion cannot trigger a live audit or supply a release base", t => {
  const { classify, compare, json } = fixture(t);
  const jobs = ["publish / handoff", "publish / upload / upload", "publish / publish-assets / publish"]
    .map(name => ({ name, conclusion: "success", run_id: 2, run_attempt: 1, head_sha: skipped }));
  json("skip", { total_count: jobs.length, jobs });
  assert.throws(() => classify("2", "1", skipped));
  assert.deepEqual(compare([suite]), {});
});
