import assert from "node:assert/strict";
import test from "node:test";
import { readBuildConfig } from "../.github/staging/public-config.mjs";

const env = { VERCEL_PROJECT_ID: "project", VERCEL_ORG_ID: "team", VERCEL_TOKEN: "fixture" };

function fixture() {
  const project = { id: "project", accountId: "team", name: "scummweb", framework: "nextjs",
    rootDirectory: null, nodeVersion: "24.x", privateData: "omit" };
  const sentry = { id: "dsn", key: "NEXT_PUBLIC_SENTRY_DSN", type: "encrypted", target: ["production"] };
  const dropbox = { ...sentry, id: "app", key: "NEXT_PUBLIC_DROPBOX_APP_KEY", visibility: "config" };
  const bindings = [sentry, dropbox, { ...sentry, id: "other", key: "UNRELATED" }];
  const values = {
    "/v9/projects/project": project,
    "/v10/projects/project/env": { envs: bindings },
    "/v1/projects/project/env/dsn": { ...sentry, value: "https://abc@o1.ingest.sentry.io/123" },
    "/v1/projects/project/env/app": { ...dropbox, value: "public_app" },
  };
  const calls = [];
  async function request(url, options) {
    const { origin, pathname, search } = new URL(url);
    calls.push({ origin, pathname, search, options });
    return Response.json(values[pathname]);
  }
  return { request, calls, project, bindings, values };
}

test("staging reads project and bindings together, then only the two public values together", async () => {
  const { request, calls } = fixture();
  const waves = [];
  const result = await readBuildConfig(env, async (...args) => {
    const reply = request(...args);
    await Promise.resolve();
    waves.push(calls.length);
    return reply;
  });
  assert.deepEqual(waves, [2, 2, 4, 4]);
  for (const { origin, search, options } of calls) {
    assert.equal(origin, "https://api.vercel.com");
    assert.equal(search, "?teamId=team");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer fixture");
  }
  assert.equal(result.project.projectId, "project");
  assert.doesNotMatch(JSON.stringify(result), /omit|fixture|UNRELATED/);
  assert.equal(result.publicEnv, "NEXT_PUBLIC_SENTRY_DSN=https://abc@o1.ingest.sentry.io/123\nNEXT_PUBLIC_DROPBOX_APP_KEY=public_app\n");
});

test("staging rejects project or binding drift before fetching any values", async () => {
  for (const change of [
    ({ project }) => { project.accountId = "other"; },
    ({ bindings }) => { bindings[0].target.push("preview"); },
    ({ bindings }) => { bindings[1].visibility = "secret"; },
    ({ bindings }) => { bindings.push(bindings[0]); },
    ({ bindings }) => { bindings[1].id = "../wrong"; },
  ]) {
    const data = fixture();
    change(data);
    await assert.rejects(readBuildConfig(env, data.request), /project|binding/);
    assert.equal(data.calls.length, 2);
  }
});

test("staging rejects changed values and does not expose a failed response", async () => {
  const { values, request } = fixture();
  values["/v1/projects/project/env/app"].value = "public_app\nUNEXPECTED=yes";
  await assert.rejects(readBuildConfig(env, request), /Invalid Dropbox app key/);
  await assert.rejects(readBuildConfig(env, async () => new Response("private", { status: 403 })),
    { message: "Vercel configuration request failed (403)" });
});

test("staging refuses a Dropbox value reclassified as secret after the metadata check", async () => {
  const { values, request } = fixture();
  values["/v1/projects/project/env/app"].visibility = "secret";
  await assert.rejects(readBuildConfig(env, request), /Invalid Dropbox app key/);
});
