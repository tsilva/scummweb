// Called only by the client effect. Overlapping mounts in this document
// share the request, never a completed decision or a stored location.
let pending;

export function shouldShowPrompt(request = fetch) {
  if (pending) return pending;
  pending = checkRegion(request).finally(() => { pending = undefined; });
  return pending;
}

async function checkRegion(request) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await request("/api/privacy-prompt", { cache: "no-store", signal: controller.signal });
    const result = response.ok ? await response.json() : null;
    return result?.countryKnown !== true || result.showPrompt !== false;
  } catch {
    return true;
  } finally {
    clearTimeout(timeout);
  }
}
