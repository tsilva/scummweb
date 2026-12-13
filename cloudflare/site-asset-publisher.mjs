const issuer = "https://token.actions.githubusercontent.com";
const audience = "https://scummweb-site-asset-publisher.eng-tiago-silva.workers.dev";
const immutable = "public, max-age=31536000, immutable";
const limit = 16 * 1024 * 1024;
const pathPattern = /^\/site-assets\/([a-f0-9]{64})\/([A-Za-z0-9._/-]+)$/;

function decode(value) {
  const standard = value.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(standard.padEnd(Math.ceil(standard.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
}
const parse = (value) => JSON.parse(new TextDecoder().decode(decode(value)));

export async function authorized(token, request = (url, options) => globalThis.fetch(url, options),
  now = Math.floor(Date.now() / 1000),
  report = (checks) => console.warn("scummweb-oidc-check", checks)) {
  const deny = (checks) => {
    report(checks);
    return false;
  };
  let step = "read token";
  try {
    if (token.length > 12000 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false;
    const [header, payload, signature] = token.split(".");
    const { alg, kid } = parse(header);
    const claims = parse(payload);
    if (alg !== "RS256" || typeof kid !== "string" || claims.iss !== issuer ||
        claims.repository_id !== "1194484994" || claims.repository_owner_id !== "26742") return false;
    const checks = {
      audience: claims.aud === audience,
      repository: claims.repository === "tsilva/scummweb",
      branch: claims.ref === "refs/heads/main",
      environment: claims.environment === "Production",
      runner: claims.runner_environment === "github-hosted",
      event: ["workflow_run", "workflow_dispatch"].includes(claims.event_name),
      caller: claims.workflow_ref === "tsilva/scummweb/.github/workflows/production-delivery.yml@refs/heads/main",
      sha: /^[a-f0-9]{40}$/.test(claims.sha) && claims.job_workflow_sha === claims.sha,
      workflow: claims.job_workflow_ref === "tsilva/scummweb/.github/workflows/public-asset-publish.yml@refs/heads/main",
      lifetime: Number.isInteger(claims.exp) && Number.isInteger(claims.iat) && Number.isInteger(claims.nbf) &&
        claims.exp > now && claims.iat <= now + 30 && claims.nbf <= now + 30 && claims.exp - claims.iat <= 900,
    };
    const failed = Object.keys(checks).filter((check) => !checks[check]);
    if (failed.length) return deny(failed.join(","));
    step = "fetch issuer keys";
    const response = await request(`${issuer}/.well-known/jwks`, {
      redirect: "manual", signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return deny("JWKS unavailable");
    step = "read issuer keys";
    const { keys } = await response.json();
    const jwk = keys.find((key) => key.kid === kid && key.kty === "RSA" && key.alg === "RS256");
    if (!jwk) return deny("issuer key unavailable");
    step = "import signing key";
    const key = await crypto.subtle.importKey("jwk", {
      kty: jwk.kty, alg: jwk.alg, n: jwk.n, e: jwk.e,
    }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    step = "verify signature";
    const verified = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decode(signature),
      new TextEncoder().encode(`${header}.${payload}`));
    return verified || deny("signature");
  } catch {
    return deny(step);
  }
}

const respond = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
const hex = (bytes) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

export async function serve(request, bucket, authorize = authorized) {
  const url = new URL(request.url);
  const path = pathPattern.exec(url.pathname);
  if (!path || url.search || path[2].split("/").some((part) => !part || part === "." || part === "..")) {
    return respond(404);
  }
  if (request.method !== "PUT") return respond(405);
  const bearer = request.headers.get("Authorization");
  if (!bearer?.startsWith("Bearer ") || !await authorize(bearer.slice(7))) return respond(401);
  const contentType = request.headers.get("Content-Type");
  if (!/^(?:text\/(?:plain|css|javascript)|application\/(?:json|manifest\+json|octet-stream|zip|wasm)|image\/(?:png|webp|avif|gif|jpeg|svg\+xml|x-icon)|font\/(?:woff2?|ttf))(?:; charset=utf-8)?$/.test(contentType ?? "")) {
    return respond(415);
  }
  const rawLength = request.headers.get("Content-Length");
  const size = Number(rawLength);
  if (!/^\d+$/.test(rawLength ?? "") || !Number.isSafeInteger(size) || size > limit) return respond(413);
  const bytes = await request.arrayBuffer();
  const sha256 = path[1];
  if (bytes.byteLength !== size || hex(await crypto.subtle.digest("SHA-256", bytes)) !== sha256) return respond(422);

  const key = url.pathname.slice(1);
  const object = await bucket.put(key, bytes, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    sha256,
    httpMetadata: { contentType, cacheControl: immutable },
  });
  const stored = await bucket.head(key);
  if (!stored || stored.size !== size || stored.httpMetadata?.contentType !== contentType ||
      stored.httpMetadata?.cacheControl !== immutable || !stored.checksums?.sha256 ||
      hex(stored.checksums.sha256) !== sha256) return respond(409);
  return respond(object ? 201 : 204);
}

export default {
  fetch(request, env) {
    return serve(request, env.SITE_ASSETS);
  },
};
