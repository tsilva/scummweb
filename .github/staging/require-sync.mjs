import { setTimeout as sleep } from "node:timers/promises";

// GitHub needs applies to an entire job. Let setup overlap the isolated
// sync, then require its success here and again via needs before promotion.
export function syncReady(response, env) {
  const { jobs, total_count: total } = response;
  if (!Array.isArray(jobs) || jobs.length !== total) throw new Error("Incomplete delivery job list");
  const matches = jobs.filter((job) => job.name === "publish / sync / sync / deliver");
  if (!matches.length) return false;
  const [job] = matches;
  if (matches.length !== 1 || job.workflow_name !== "Production delivery" ||
      String(job.run_id) !== env.GITHUB_RUN_ID || String(job.run_attempt) !== env.GITHUB_RUN_ATTEMPT ||
      job.head_sha !== env.GITHUB_SHA || job.head_branch !== "main") {
    throw new Error("Ambiguous or mismatched runtime sync");
  }
  if (job.status !== "completed" && job.conclusion === null) return false;
  if (job.status !== "completed" || job.conclusion !== "success") throw new Error("Runtime sync did not succeed");
  return true;
}

export async function requireSync(env, request = fetch, pause = sleep) {
  const { GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GH_TOKEN: token } = env;
  if (!token || env.GITHUB_REPOSITORY !== "tsilva/scummweb" || !/^[1-9]\d*$/.test(run) ||
      !/^[1-9]\d*$/.test(attempt) || !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA)) {
    throw new Error("Invalid delivery identity");
  }
  const url = `https://api.github.com/repos/tsilva/scummweb/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100`;
  for (let poll = 0; poll < 48; poll++) {
    const response = await request(url, {
      headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (response?.ok) {
      if (syncReady(await response.json(), env)) return;
    } else {
      await response?.body?.cancel();
      if (response && response.status < 500 && response.status !== 429) throw new Error("Cannot verify runtime sync");
    }
    await pause(5000);
  }
  throw new Error("Missing runtime sync for this attempt. Rerun the entire delivery workflow.");
}

if (typeof import.meta.main !== "boolean") throw new Error("Missing Node entry point support");
if (import.meta.main) {
  await requireSync(process.env);
  console.log("Verified runtime sync for this commit and delivery attempt.");
}
