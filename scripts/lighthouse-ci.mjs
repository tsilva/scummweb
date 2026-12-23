import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import desktop from "lighthouse/core/config/desktop-config.js";
import { computeMedianRun } from "lighthouse/core/lib/median-run.js";

// Preserve the existing CI exclusions. Cloudflare and application scripts run.
export const config = { ...desktop, settings: { ...desktop.settings, blockedUrlPatterns: [
  "https://www.googletagmanager.com/gtag/js*",
  "https://www.googletagmanager.com/gtm.js*",
  "https://*.google-analytics.com/*",
  "https://analytics.google.com/g/collect*",
  "https://stats.g.doubleclick.net/g/collect*",
] } };

export function auditUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash || /\s/.test(value)) {
    throw new Error("Use a public HTTPS URL without credentials, query or fragment.");
  }
  return url.href;
}

function measuredDeployment(report) {
  if (report.runtimeError || report.configSettings.formFactor !== "desktop" ||
      !Number.isFinite(report.categories.performance.score)) throw new Error("Invalid desktop audit.");
  const ids = new Set(report.audits["network-requests"].details.items.flatMap(request => {
    const url = new URL(request.url);
    const local = url.origin === new URL(report.requestedUrl).origin && url.pathname.startsWith("/_next/static/");
    const cdn = url.origin === "https://games.scummweb.tsilva.eu" &&
      url.pathname.startsWith("/site-assets/next/_next/static/");
    if (!(local || cdn) || !/\.(js|css)$/.test(url.pathname)) return [];
    if (request.statusCode !== 200 || !url.searchParams.get("dpl")) {
      throw new Error("Missing or unavailable versioned app asset.");
    }
    return [url.searchParams.get("dpl")];
  }));
  if (ids.size !== 1) throw new Error("Missing or mixed app deployment identifiers.");
  return [...ids][0];
}

// Keep this bound aligned with the homepage Cloudflare HTML rule.
const homepageTtl = 600;
const version = id => /^gha-([1-9]\d*)-([1-9]\d*)$/.exec(id);

export function retryDelay(report, log, expected, run, retries) {
  const actual = measuredDeployment(report);
  if (!expected || actual === expected) return null;
  const from = version(actual);
  const to = version(expected);
  const older = from && to && (BigInt(from[1]) < BigInt(to[1]) ||
    (from[1] === to[1] && BigInt(from[2]) < BigInt(to[2])));
  if (!older || run !== 1 || retries >= 2 || report.requestedUrl !== "https://scummweb.tsilva.eu/") {
    throw new Error("Production changed or does not match the completed deployment.");
  }
  const doc = log?.findLast(event => event.method === "Network.responseReceived" &&
    event.params?.type === "Document" && event.params.response?.url === report.requestedUrl)?.params.response;
  const headers = new Map(Object.entries(doc?.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
  if (doc?.status !== 200 || !["HIT", "STALE", "UPDATING"].includes(headers.get("cf-cache-status"))) {
    throw new Error("Unexpected release without evidence of cached HTML.");
  }
  const age = headers.get("age");
  // A first HIT can lack Age. Recheck once before assuming the full lifetime.
  if (!/^\d+$/.test(age)) return retries === 0 ? 0 : homepageTtl + 5;
  return Math.max(0, homepageTtl - Number(age)) + 5;
}

export function summarize(reports, expectedDeployment = "") {
  if (reports.length !== 3) throw new Error("Exactly three Lighthouse runs are required.");
  const deployments = reports.map(measuredDeployment);
  if (new Set(deployments).size !== 1 || expectedDeployment && deployments[0] !== expectedDeployment) {
    throw new Error("Production changed or does not match the completed deployment.");
  }
  const median = computeMedianRun(reports);
  return { lighthouseVersion: median.lighthouseVersion, deployment: deployments[0],
    samples: reports.map((report, index) => ({ run: index + 1, representative: report === median,
      scores: Object.fromEntries(Object.entries(report.categories).map(([key, category]) => [key, category.score])),
      metrics: report.audits.metrics?.details?.items?.[0] ?? {} })) };
}

// Browser protocol logs can include clearance/session cookies. Scrub before any
// artifact is written, including duplicate token values embedded in trace data.
export function redactAuditData(input, secrets = new Set()) {
  const sensitive = /^(?:cookie|set-cookie|authorization|proxy-authorization)$/i;
  function remember(value, name) {
    if (typeof value !== "string") {
      if (value && typeof value.value === "string") remember(value.value, name);
      return;
    }
    if (value.length >= 8) secrets.add(value);
    const pairs = /^set-cookie$/i.test(name) ? value.split("\n").map(line => line.split(";", 1)[0]) : value.split(";");
    const parts = /cookie/i.test(name) ? pairs.map(part => part.slice(part.indexOf("=") + 1).trim())
      : [value.replace(/^\S+\s+/, "")];
    for (const token of parts) if (token.length >= 8) secrets.add(token);
  }
  function visit(value, key = "") {
    if (sensitive.test(key)) remember(value, key);
    if (!value || typeof value !== "object") return;
    if (sensitive.test(value.name)) remember(value.value, value.name);
    for (const [name, item] of Object.entries(value)) {
      if (/headerstext$/i.test(name) && typeof item === "string") {
        for (const line of item.split(/\r?\n/)) {
          const split = line.indexOf(":");
          if (split > 0 && sensitive.test(line.slice(0, split))) remember(line.slice(split + 1).trim(), line.slice(0, split));
        }
      }
      visit(item, name);
    }
  }
  visit(input);
  return JSON.parse(JSON.stringify(input, (key, value) => {
    if (sensitive.test(key)) return "[redacted]";
    if (value && typeof value === "object" && sensitive.test(value.name)) return { ...value, value: "[redacted]" };
    if (typeof value !== "string") return value;
    if (/headerstext$/i.test(key)) value = value.replace(/^(?:cookie|set-cookie|authorization|proxy-authorization):[^\r\n]*/gmi, "[redacted]");
    for (const secret of secrets) value = value.replaceAll(secret, "[redacted]");
    return value;
  }));
}

export async function runAudit() {
  const require = createRequire(import.meta.url);
  const packageJson = JSON.parse(await fs.readFile(new URL("../package.json", import.meta.url), "utf8"));
  const installed = require("lighthouse/package.json").version;
  if (installed !== packageJson.devDependencies.lighthouse) throw new Error("Lighthouse must match the exact repository pin.");
  const url = auditUrl(process.env.LIGHTHOUSE_URL || "https://scummweb.tsilva.eu/");
  const directory = path.resolve(".internal/evidence/lighthouse-ci");
  await fs.mkdir(directory, { recursive: true });
  const configPath = path.join(directory, "config.json");
  await fs.writeFile(configPath, JSON.stringify(config));
  const lighthouse = (await import("lighthouse")).default;
  const lighthouseRequire = createRequire(require.resolve("lighthouse"));
  const { launch } = await import(pathToFileURL(lighthouseRequire.resolve("chrome-launcher")).href);
  const { saveAssets } = await import("lighthouse/core/lib/asset-saver.js");
  const { ReportGenerator } = await import("lighthouse/report/generator/report-generator.js");
  const reports = [];
  const expected = process.env.LIGHTHOUSE_EXPECTED_DEPLOYMENT || "";
  let retries = 0;
  let waited = false;
  while (reports.length < 3) {
    const run = reports.length + 1;
    let delay;
    const chrome = await launch({ chromeFlags: ["--headless", "--no-sandbox", "--disable-dev-shm-usage"] });
    try {
      const result = await lighthouse(url, { port: chrome.port, logLevel: "error", channel: "cli" }, config);
      if (!result) throw new Error(`Lighthouse run ${run} returned no result.`);
      const safe = redactAuditData({ lhr: result.lhr, artifacts: {
        Trace: result.artifacts.Trace, DevtoolsLog: result.artifacts.DevtoolsLog,
        TraceError: result.artifacts.TraceError, DevtoolsLogError: result.artifacts.DevtoolsLogError,
      } });
      let invalid;
      try {
        delay = retryDelay(safe.lhr, safe.artifacts.DevtoolsLog, expected, run, retries);
        if (delay !== null && waited) throw new Error("Homepage still stale after its cache lifetime.");
      } catch (error) {
        invalid = error;
      }
      const prefix = path.join(directory, invalid ? "failed-" + run :
        delay === null ? "sample-" + run : "stale-opening-" + (retries + 1));
      await fs.writeFile(`${prefix}.report.json`, JSON.stringify(safe.lhr, null, 2) + "\n");
      await fs.writeFile(`${prefix}.report.html`, ReportGenerator.generateReportHtml(safe.lhr));
      await saveAssets(safe.artifacts, safe.lhr.audits, prefix);
      if (invalid) throw invalid;
      if (delay === null) reports.push(safe.lhr);
    } finally {
      await chrome.kill();
    }
    if (delay !== null) {
      retries++;
      waited = delay > 0;
      console.warn("::warning::Cached homepage served an earlier release. Retrying in " + delay + " seconds.");
      await sleep(delay * 1000);
    }
  }
  const result = summarize(reports, expected);
  await fs.writeFile(path.join(directory, "summary.json"), JSON.stringify(result, null, 2) + "\n");
  const lines = [`Lighthouse ${result.lighthouseVersion}; deployment ${result.deployment}.`, "",
    "| Run | Performance | Accessibility | Best practices | SEO | Representative |",
    "| --- | --- | --- | --- | --- | --- |",
    ...result.samples.map(sample => `| ${sample.run} | ${["performance", "accessibility", "best-practices", "seo"].map(key => Math.round(sample.scores[key] * 100)).join(" | ")} | ${sample.representative ? "Yes" : ""} |`),
    "", "All reports and redacted traces are in the Lighthouse artifact.", ""];
  if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));
  console.log(JSON.stringify(result));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await runAudit();
