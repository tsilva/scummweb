import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
const landing = "https://scummweb.tsilva.eu/beneath-a-steel-sky";

export async function verifyPlayerCache(runId, request = fetch, pause = sleep) {
  assert.match(runId, /^[1-9]\d*$/, "Supply the numeric Production delivery run ID");
  for (const url of [landing, landing + "/play"]) {
    await verifyPage(url, runId, request, pause);
  }
}

async function verifyPage(url, runId, request, pause) {
  const probe = (headers = {}, suffix = "") => request(url + suffix, {
    redirect: "error", headers, signal: AbortSignal.timeout(10000),
  });
  let hit = false;
  for (let i = 0; i < 5; i++) {
    if (i) await pause(1500);
    const response = await probe();
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/html/i);
    assert.match(response.headers.get("cache-control"), /\bmax-age=0, must-revalidate\b/);
    assert(!response.headers.has("set-cookie"));
    const version = (await response.text()).match(/<html\b[^>]*\bdata-dpl-id="([^"]+)"/i)?.[1];
    if (response.headers.get("cf-cache-status") === "HIT" &&
        version?.startsWith("gha-" + runId + "-") && /^gha-[1-9]\d*-[1-9]\d*$/.test(version)) {
      hit = true;
      break;
    }
  }
  assert(hit, "No Cloudflare HIT for the promoted page " + url);
  for (const [headers, suffix] of [[{}, "?cache-check=1"], [{cookie:"probe=1"}],
    [{rsc:"1"}], [{"user-agent":"Instagram 312.0.0"}]]) {
    const response = await probe(headers, suffix);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cf-cache-status"), /^(DYNAMIC|BYPASS)$/);
    if (headers.rsc) assert.match(response.headers.get("content-type"), /^text\/x-component/i);
    if (headers["user-agent"]) assert.match(response.headers.get("cache-control"), /private, no-store/);
    await response.body.cancel();
  }
}

if (import.meta.main) {
  await verifyPlayerCache(process.argv[2] ?? "");
  console.log("Verified landing and player HTML, release identity and private bypasses.");
}
