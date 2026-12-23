import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { parse } from "yaml";

const workflow = file => parse(readFileSync(".github/workflows/" + file + ".yml", "utf8")).jobs;
const { stage: caller } = workflow("prebuilt-delivery");
const stage = parse(readFileSync(".github/actions/prepare-prebuilt/action.yml", "utf8")).runs;
const { build } = workflow("ci");

test("sparse build checkouts keep runtime inputs and run the verified restore before preparing assets", () => {
  for (const job of [stage, build]) {
    const checkout = job === stage ? caller.with : job.steps[0].with;
    if (job === build) assert.equal(checkout["sparse-checkout-cone-mode"], false);
    assert.deepEqual(checkout["sparse-checkout"].trim().split("\n"),
      ["/*", "!/scummvm-shell/data/", "!/scummvm-shell/scummvm.js"]);
    const restore = job.steps.findIndex(s => s.uses === "./.github/actions/prepare-scummvm");
    assert.ok(restore > 0 && restore < job.steps.findIndex(s => s.run?.includes(job === stage ? "start-base" : "pnpm run prepare")));
  }
});

for (const phase of ["", "-base"]) for (const status of [0, 7]) {
  test("staging waits for " + (phase || "install") + " and propagates exit " + status, t => {
    const cwd = mkdtempSync(join(tmpdir(), "scummweb-deps-"));
    t.after(() => rmSync(cwd, { force: true, recursive: true }));
    const script = resolve(".github/staging/dependencies.sh");
    const env = { PATH: cwd + ":" + process.env.PATH, GITHUB_OUTPUT: join(cwd, "state"), RUNNER_TEMP: cwd };
    writeFileSync(join(cwd, "corepack"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    writeFileSync(join(cwd, "pnpm"), `#!/bin/bash
[[ "$*" == "${phase ? "run prepare:base" : "install --frozen-lockfile --ignore-scripts"}" ]] || exit 9
for ((i=0;i<100;i++)); do
  if [[ -e ready ]]; then exit ${status}; fi
  sleep 0.05
done
exit 8
`, { mode: 0o700 });
    const run = command => execFileSync("bash", [script, command + phase], { cwd, env, timeout: 10000, stdio: "pipe" });
    run("start");
    env.DEPENDENCY_DIR = readFileSync(env.GITHUB_OUTPUT, "utf8").trim().slice("directory=".length);
    assert.ok(!existsSync(join(env.DEPENDENCY_DIR, "status")));
    writeFileSync(join(cwd, "ready"), "");
    if (status) assert.throws(() => run("collect"), error => error.stdout.toString().includes("exit 7"));
    else assert.match(run("collect").toString(), /Verified /);
  });
}

test("runtime restore overlaps pnpm but asset preparation requires the install", () => {
  const start = stage.steps.findIndex(s => s.id === "dependencies");
  const runtime = stage.steps.findIndex(s => s.uses === "./.github/actions/prepare-scummvm");
  const join = stage.steps.findIndex(s => s.run === "bash .github/staging/dependencies.sh collect");
  const prepare = stage.steps.findIndex(s => s.id === "base");
  assert.ok(start >= 0 && start < runtime && runtime < join && join < prepare);
});
