import assert from "node:assert/strict";
import test from "node:test";
import robots from "../app/robots.js";
import { GET } from "../app/api/privacy-prompt/route.js";
import worker from "../cloudflare/privacy-prompt.mjs";

const endpoint = "https://scummweb.tsilva.eu/api/privacy-prompt";

test("the edge trusts only provider geography, preserves the fallback and never shares responses", async () => {
  for (const country of ["PT", "GB", "NO", "US", "JP", "XX", "ZZ", "T1", null, undefined]) {
    const req = new Request(endpoint, { headers: { "cf-ipcountry": country === "US" ? "PT" : "US" } });
    if (country !== undefined) req.cf = { country };
    const response = await worker.fetch(req);
    const fallback = GET(new Request(endpoint, { headers: country ? { "cf-ipcountry": country } : {} }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.deepEqual(await response.json(), await fallback.json());
  }
});

test("the Worker serves only the exact production endpoint", async () => {
  for (const uri of [endpoint + "/", endpoint.replace("https:", "http:"), endpoint.replace("scummweb", "other")]) {
    assert.equal((await worker.fetch(new Request(uri))).status, 404);
  }
});

test("only the two identified indexers skip duplicate entry points", () => {
  const { rules } = robots();
  assert.deepEqual(rules.map(rule => rule.userAgent), ["meta-webindexer", "ClaudeBot", "*"]);
  assert.deepEqual(rules.at(-1), { userAgent: "*", allow: "/" });
  for (const rule of rules.slice(0, 2)) {
    assert.equal(rule.allow, "/");
    assert.ok(rule.disallow.includes("/*/play$"));
    assert.ok(rule.disallow.includes("/beneath-a-steel-sky/manifest.json$"));
    assert.ok(!rule.disallow.includes("/manifest.json$"));
    assert.ok(!rule.disallow.includes("/"));
  }
});
