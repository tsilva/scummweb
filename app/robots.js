import { getSiteUrl } from "../lib/site-config.mjs";

export default function robots() {
  const discoveryOnly = { allow: "/", disallow: ["/?*", "/*/play$", "/*/play?", "/scummvm.html", "/index.html"] };
  return {
    rules: [
      { userAgent: "meta-webindexer", ...discoveryOnly },
      { userAgent: "ClaudeBot", ...discoveryOnly },
      { userAgent: "*", allow: "/" },
    ],
    sitemap: `${getSiteUrl()}/sitemap.xml`,
  };
}
