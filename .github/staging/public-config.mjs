import { setTimeout as sleep } from "node:timers/promises";
import { appendFile, mkdir, writeFile } from "node:fs/promises";

function requireValid(condition, message) {
  if (!condition) throw new Error(message);
}

export async function readBuildConfig(env, request = fetch) {
  const { VERCEL_PROJECT_ID: project, VERCEL_ORG_ID: team, VERCEL_TOKEN: token } = env;
  requireValid(project && team && token, "Missing Vercel configuration");
  async function get(path) {
    const url = `https://api.vercel.com${path}?teamId=${encodeURIComponent(team)}`;
    for (let attempt = 0; ; attempt++) {
      const response = await request(url, {
        headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(20000),
      }).catch(() => null);
      if (response?.ok) {
        // Avoid including fragments of a provider response in parser errors.
        return response.json().catch(() => { throw new Error("Invalid Vercel configuration response"); });
      }
      const status = response?.status;
      await response?.body?.cancel();
      if (attempt === 2 || (status && status !== 429 && status < 500)) {
        throw new Error(`Vercel configuration request failed (${status ?? "network"})`);
      }
      await sleep(500 * (attempt + 1));
    }
  }

  const [settings, { envs }] = await Promise.all([
    get(`/v9/projects/${project}`),
    get(`/v10/projects/${project}/env`),
  ]);
  const { id, accountId, name, framework, rootDirectory, nodeVersion, buildCommand,
    installCommand, outputDirectory, directoryListing, analyticsId } = settings;
  requireValid(id === project && accountId === team && name === "scummweb" &&
    framework === "nextjs" && rootDirectory == null && nodeVersion === "24.x", "Unexpected Vercel project");

  function binding(key) {
    const matches = envs.filter((entry) => entry.key === key && entry.gitBranch == null &&
      Array.isArray(entry.target) && entry.target.includes("production"));
    requireValid(matches.length === 1 && typeof matches[0].id === "string" &&
      /^[a-zA-Z0-9_-]+$/.test(matches[0].id), `Missing or ambiguous Production binding for ${key}`);
    return matches[0];
  }
  const sentry = binding("NEXT_PUBLIC_SENTRY_DSN");
  const dropbox = binding("NEXT_PUBLIC_DROPBOX_APP_KEY");
  requireValid(sentry.type === "encrypted" && sentry.target.length === 1, "Invalid Sentry binding");
  requireValid((dropbox.type === "encrypted" && dropbox.visibility === "config") ||
    (dropbox.type === "plain" && (dropbox.visibility == null || dropbox.visibility === "config")),
    "Invalid Dropbox binding");

  const [dsn, app] = await Promise.all([sentry, dropbox].map(({ id }) =>
    get(`/v1/projects/${project}/env/${id}`)));
  requireValid(dsn.key === sentry.key && typeof dsn.value === "string" &&
    /^https:\/\/[a-f0-9]+@[^/\s]+\.sentry\.io\/[0-9]+$/.test(dsn.value), "Invalid Sentry DSN");
  requireValid(app.key === dropbox.key && app.type === dropbox.type && app.visibility !== "secret" &&
    typeof app.value === "string" && /^[a-zA-Z0-9_-]{8,128}$/.test(app.value), "Invalid Dropbox app key");

  return {
    project: { projectId: id, orgId: accountId, projectName: name,
      settings: { framework, nodeVersion, buildCommand, installCommand, outputDirectory,
        rootDirectory, directoryListing, analyticsId } },
    publicEnv: `${sentry.key}=${dsn.value}\n${dropbox.key}=${app.value}\n`,
  };
}

if (import.meta.main) {
  const { project, publicEnv } = await readBuildConfig(process.env);
  await mkdir(".vercel", { recursive: true });
  await writeFile(".vercel/project.json", JSON.stringify(project) + "\n");
  await appendFile(process.env.GITHUB_ENV, publicEnv);
}
