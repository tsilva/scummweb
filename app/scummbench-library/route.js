import { createHash } from "node:crypto";

export const dynamic = "force-static";

// Static document with no app shell, analytics, credentials or user data.
// Only the exact ScummBench parent can receive the opt-in catalog projection.
const script = `
const key = "scummweb.scummbench.catalog.v1";
function publish() {
  let ids = null;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) ids = saved.filter(id => typeof id === "string" && /^[a-z0-9-]{1,120}$/.test(id));
  } catch {}
  parent.postMessage({ type: "scummweb:library-v1", ids }, "https://scummbench.tsilva.eu");
}
if (parent !== window) {
  addEventListener("storage", event => { if (!event.key || event.key === key) publish(); });
  addEventListener("pageshow", publish);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) publish(); });
  publish();
}`;

export function GET() {
  const hash = createHash("sha256").update(script).digest("base64");
  return new Response(`<!doctype html><meta charset="utf-8"><title>ScummWEB library</title><script>${script}</script>`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${hash}'; base-uri 'none'; frame-ancestors https://scummbench.tsilva.eu`,
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  });
}
