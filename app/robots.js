import { getSiteUrl } from "../lib/site-config.mjs";
import { retiredManifests } from "../lib/retired-manifests.mjs";

export default function robots() {
  const discoveryOnly = {
    allow: "/",
    disallow: ["/?*", "/*/play$", "/*/play?", "/scummvm.html", "/index.html",
      ...retiredManifests.map(path => path + "$")],
  };
  return {
    rules: [
      { userAgent: "meta-webindexer", ...discoveryOnly },
      { userAgent: "ClaudeBot", ...discoveryOnly },
      { userAgent: "*", allow: "/" },
    ],
    sitemap: `${getSiteUrl()}/sitemap.xml`,
  };
}
