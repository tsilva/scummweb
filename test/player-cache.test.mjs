import assert from "node:assert/strict";
import test from "node:test";
import { verifyPlayerCache } from "../scripts/verify-player-cache.mjs";

test("the player cache check requires a current hit and private bypasses", async () => {
  const run = async (version, bypass = "DYNAMIC", status = "HIT") => {
    const warmed = new Set();
    await verifyPlayerCache("42", async (url, { headers, redirect }) => {
      assert.equal(redirect, "error");
      const privateRequest = url.includes("?") || Object.keys(headers).length;
      const seen = warmed.has(url);
      if (!privateRequest) warmed.add(url);
      return new Response('<html data-dpl-id="' + version + '">', { headers: {
        "Content-Type": headers.rsc ? "text/x-component" : "text/html",
        "Cache-Control": headers["user-agent"] ? "private, no-store" : "public, max-age=0, must-revalidate",
        "CF-Cache-Status": privateRequest ? bypass : seen ? status : "MISS",
      } });
    }, async () => {});
    assert.deepEqual([...warmed].map(url => new URL(url).pathname), ["/beneath-a-steel-sky", "/beneath-a-steel-sky/play"]);
  };
  await run("gha-42-1");
  await assert.rejects(run("gha-421-1"), /No Cloudflare HIT/);
  await assert.rejects(run("gha-42-1", "DYNAMIC", "MISS"), /No Cloudflare HIT/);
  await assert.rejects(run("gha-42-1", "HIT"), /DYNAMIC/);
  await assert.rejects(verifyPlayerCache(""), /numeric/);
});
