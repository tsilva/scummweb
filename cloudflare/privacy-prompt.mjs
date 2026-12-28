// Standalone Cloudflare module. The Vercel fallback imports the same decision.
const promptCountries = new Set([
  "AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GR", "HR", "HU",
  "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK",
  "IS", "LI", "NO", "GB",
]);

export function privacyPrompt(value) {
  const country = typeof value === "string" ? value.trim().toUpperCase() : "";
  const countryKnown = /^[A-Z]{2}$/.test(country) && country !== "XX" && country !== "ZZ";
  return Response.json({ showPrompt: !countryKnown || promptCountries.has(country), countryKnown }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export default {
  fetch(request) {
    const url = new URL(request.url);
    if (url.origin !== "https://scummweb.tsilva.eu" || url.pathname !== "/api/privacy-prompt") {
      return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    if (request.method !== "GET" || url.search || request.headers.has("upgrade")) return fetch(request);
    // Never use a caller-provided country header or persist a visitor's region.
    return privacyPrompt(request.cf?.country);
  },
};
