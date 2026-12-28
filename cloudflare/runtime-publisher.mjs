import { verifyActionsToken } from "./site-asset-publisher.mjs";

const audience = "https://scummweb-runtime-publisher.eng-tiago-silva.workers.dev";
const origin = "https://games.scummweb.tsilva.eu";
const immutable = "public, max-age=31536000, immutable";
const objectKey = /^runtime\/([a-f0-9]{64})-(?:(?:scummvm|lib[a-z0-9_]+)\.wasm|scummvm-source\.zip)$/;
const manifestKey = /^runtime\/manifests\/([a-f0-9]{64})\.json$/;
const maxBytes = 64 * 1024 * 1024;
const hex = bytes => Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
const hash = async bytes => hex(await crypto.subtle.digest("SHA-256", bytes));
const mime = key => key.endsWith(".zip") ? "application/zip" : "application/wasm";
const reply = status => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

export function authorizeRuntime(token, headers, ...args) {
  return verifyActionsToken(token, {
    audience, caller: "ci.yml", workflow: "runtime-publish.yml", events: ["push"],
    matches: claims => claims.workflow_sha === claims.sha && claims.sha === headers.get("X-Commit") &&
      /^[1-9][0-9]*$/.test(claims.run_id) && claims.run_id === headers.get("X-Run") &&
      /^[1-9][0-9]*$/.test(claims.run_attempt) && claims.run_attempt === headers.get("X-Attempt"),
  }, ...args);
}

function validAsset(item) {
  if (typeof item?.path !== "string" || !/^(?:scummvm\.wasm|data\/plugins\/lib[a-z0-9_]+\.so|doc\/scummvm-source\.zip)$/.test(item.path)) return false;
  const name = item.path.split("/").pop().replace(/\.so$/, ".wasm");
  return typeof item.sha === "string" && /^[a-f0-9]{64}$/.test(item.sha) &&
    item.key === `runtime/${item.sha}-${name}` && Number.isSafeInteger(item.size) && item.size > 0 && item.size <= maxBytes;
}

// Only accept the canonical manifest. The authenticated workflow commits it last,
// following full public verification. It cannot be used to store arbitrary JSON.
async function validManifest(bytes, digest) {
  const encode = value => new TextEncoder().encode(JSON.stringify(value));
  let plan;
  try { plan = JSON.parse(new TextDecoder().decode(bytes)); } catch { return false; }
  if (!Array.isArray(plan?.assets) || plan.assets.length < 3 || plan.assets.length > 256 ||
      !plan.assets.every(validAsset)) return false;
  const assets = plan.assets.map(({ path, sha, key, size }) => ({ path, sha, key, size }));
  const paths = assets.map(item => item.path);
  if (new Set(paths).size !== paths.length || paths[0] !== "scummvm.wasm" ||
      paths.at(-1) !== "doc/scummvm-source.zip" || await hash(encode(assets)) !== digest) return false;
  const canonical = encode({ version: 1, origin, files: assets.length,
    bytes: assets.reduce((n, item) => n + item.size, 0), manifestSha256: digest, assets });
  return bytes.byteLength === canonical.length && await hash(bytes) === await hash(canonical);
}

async function check(request, bucket) {
  const items = await request.json().catch(() => null);
  if (!Array.isArray(items) || !items.length || items.length > 24 || !items.every(validAsset)) return reply(400);
  const missing = [];
  for (const [i, item] of items.entries()) {
    const stored = await bucket.head(item.key);
    if (!stored) missing.push(i);
    // Dashboard-era objects can lack a stored checksum and get their TTL at
    // the CDN. The publisher must GET and hash every reused object as well.
    else if (stored.size !== item.size || stored.httpMetadata?.contentType !== mime(item.key) ||
      (stored.checksums?.sha256 && hex(stored.checksums.sha256) !== item.sha)) return reply(409);
  }
  return Response.json({ missing }, { headers: { "Cache-Control": "no-store" } });
}

export async function serveRuntime(request, bucket, authorize = authorizeRuntime) {
  const url = new URL(request.url);
  const key = url.pathname.slice(1);
  const object = objectKey.exec(key);
  const manifest = manifestKey.exec(key);
  const batch = key === "check";
  if (url.search || (!object && !manifest && !batch)) return reply(404);
  if (request.method !== (batch ? "POST" : "PUT")) return reply(405);
  const header = request.headers.get("Authorization");
  if (!header?.startsWith("Bearer ") || !await authorize(header.slice(7), request.headers)) return reply(401);
  const size = Number(request.headers.get("Content-Length"));
  if (!request.body || !Number.isSafeInteger(size) || size <= 0 ||
      size > (object ? maxBytes : 128 * 1024)) return reply(413);
  const contentType = object ? mime(key) : "application/json";
  if (request.headers.get("Content-Type") !== contentType) return reply(415);
  if (batch) return check(request, bucket);

  // R2 enforces the content digest while streaming large Wasm and ZIP files.
  const body = manifest ? await request.arrayBuffer() : request.body;
  if (manifest && !await validManifest(body, manifest[1])) return reply(422);
  const sha256 = object ? object[1] : await hash(body);
  const created = await bucket.put(key, body, {
    onlyIf: new Headers({ "If-None-Match": "*" }), sha256,
    httpMetadata: { contentType, cacheControl: immutable },
  });
  const stored = await bucket.head(key);
  if (stored?.size !== size || stored.httpMetadata?.contentType !== contentType ||
      stored.httpMetadata?.cacheControl !== immutable || hex(stored.checksums?.sha256) !== sha256) return reply(409);
  return reply(created ? 201 : 204);
}

export default {
  fetch(request, env) { return serveRuntime(request, env.RUNTIME); },
};
