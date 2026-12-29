// The deployment tool supplies only verified public URLs. Never form a target
// from caller input or forward cookies to the asset host.
export function legacyWorker(entries, origin = fetch) {
  const targets = new Map(entries);
  return {
    fetch(request) {
      const location = targets.get(request.url);
      if (!location || !["GET", "HEAD"].includes(request.method) ||
          ["authorization", "cookie", "range", "upgrade", "rsc", "next-router-prefetch",
            "next-router-state-tree", "x-prerender-revalidate", "x-vercel-protection-bypass",
            "cf-access-jwt-assertion"].some(name => request.headers.has(name))) {
        return origin(request);
      }
      return new Response(null, {
        status: 307,
        headers: { Location: location, "Cache-Control": "no-cache", "X-Scummweb-Legacy": "edge" },
      });
    },
  };
}
