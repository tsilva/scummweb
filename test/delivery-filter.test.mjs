import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";

const workflow = file => parse(readFileSync(".github/workflows/" + file + ".yml", "utf8")).jobs;
const { changes, publish, secrets } = workflow("production-delivery");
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

test("only scheduled and manual audits use the pinned daily workflow", () => {
  const { on, jobs, permissions } = parse(readFileSync(".github/workflows/lighthouse-ci.yml", "utf8"));
  assert.deepEqual(Object.keys(on).sort(), ["schedule", "workflow_dispatch"]);
  assert.deepEqual(on.schedule, [{ cron: "17 4 * * *" }]);
  assert.deepEqual(permissions, { contents: "read", actions: "read" });
  assert.match(jobs.audit.uses, /^tsilva\/\.github\/\.github\/workflows\/daily-lighthouse\.yml@[a-f0-9]{40}$/);
  assert.equal(jobs.audit.with.url, "https://scummweb.tsilva.eu/");
  assert.equal(jobs.audit.uses.split("@")[1], workflow("prebuilt-delivery")["verify-pages"].steps[0].uses.split("@")[1]);
});

test("only a successful promotion can purge the two canonical URLs before browser verification", () => {
  const { promote, promotion, receipts, verify: identity, "refresh-pages": refresh, "verify-pages": verify } = workflow("prebuilt-delivery");
  assert.equal(refresh.needs, "promote");
  assert.match(refresh.if, /needs[.]promote[.]result == 'success'/);
  assert.equal(refresh.uses, "tsilva/scummweb/.github/workflows/refresh-pages.yml@6591838baa50923b1142d13740e2623d8372c998");
  assert.deepEqual(refresh.permissions, { "id-token": "write" });
  assert.equal(refresh.with, undefined);
  assert.equal(refresh.secrets, undefined);
  const { purge } = workflow("refresh-pages");
  assert.equal(purge.steps.length, 1);
  assert.equal(purge.steps[0].uses, undefined);
  const files = JSON.parse(purge.steps[0].run.match(/const files = (.+);/)[1]);
  assert.deepEqual(files, ["https://scummweb.tsilva.eu/", "https://scummweb.tsilva.eu/compatibility"]);
  assert.doesNotMatch(purge.steps[0].run, /purge_everything/);
  assert.match(identity.outputs["page-version"], /steps[.]record[.]outputs[.]version/);
  assert.match(promote.outputs["page-version"], /needs[.]verify[.]outputs[.]page-version/);
  assert.deepEqual(promote.needs, ["promotion", "receipts", "verify"]);
  assert.match(promote.if, /needs[.]promotion[.]result == 'success'/);
  assert.match(promote.if, /needs[.]receipts[.]result == 'success'/);
  assert.deepEqual(promotion.needs, ["stage", "receipts", "verified-stage", "verify"]);
  assert.equal(promotion.with.operation, "promote");
  assert.match(promotion.if, /needs[.]receipts[.]result == 'success'/);
  assert.deepEqual(verify.needs, [...receipts.needs.slice(0, 3), "verify", ...receipts.needs.slice(3), "refresh-pages"]);
  const purgeGate = "needs.refresh-pages.result == 'success' && ";
  assert.ok(verify.if.includes(purgeGate));
  const identityGate = "needs.verify.result == 'success' && ";
  assert.ok(verify.if.includes(identityGate));
  assert.equal(verify.if.replace(purgeGate, "").replace(identityGate, ""), receipts.if);
  assert.deepEqual(verify.permissions, { contents: "read", actions: "read" });
  assert.equal(verify.steps.length, 1);
  const probe = verify.steps[0];
  assert.match(probe.uses, /^tsilva\/\.github\/\.github\/actions\/release-audit\/verify@[a-f0-9]{40}$/);
  assert.deepEqual(probe.with.pages.trim().split("\n"), files);
  assert.equal(probe.with["wait-for-purge"], "true");
  assert.equal(probe.with.deployment, undefined);
  assert.match(probe.with["asset-prefix"], /SCUMMWEB_R2_NEXT/);
});

test("the release status reader can identify promotion and purge without privileged access", () => {
  const { promote, "refresh-pages": refresh, "verify-pages": verifier } = workflow("prebuilt-delivery");
  const { purge } = workflow("refresh-pages");
  // The pinned verifier matches these exact GitHub job names within the run.
  const parent = publish.name ?? "publish";
  assert.equal([parent, promote.name ?? "promote"].join(" / "), "publish / promote");
  assert.equal([parent, refresh.name ?? "refresh-pages", purge.name ?? "purge"].join(" / "),
    "publish / refresh-pages / purge");
  assert.equal(publish.permissions.actions, "read");
  assert.equal(verifier.environment, undefined);
  assert.equal(verifier.permissions["id-token"], undefined);
  assert.doesNotMatch(JSON.stringify(verifier), /secrets\.|secrets\[/i);
  assert.ok(verifier["timeout-minutes"] >= 16);
});
