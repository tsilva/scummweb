const { withSentryConfig } = require("@sentry/nextjs/config");
const artworkStorage = require("./data/artwork-storage.json");
const socialCards = require("./data/social-cards.json");
const runtimeAssets = require("./scummvm-shell/runtime-assets.json");
const assetConfig = require("./lib/scummvm-shell-assets.js");
const prebuiltDeploymentId = process.env.SCUMMWEB_DEPLOYMENT_ID;
const handoffSourceMaps = process.env.SENTRY_MAP_HANDOFF === "true";

function getScummvmAssetVersion() {
  const rawVersion =
    process.env.SCUMMVM_ASSET_VERSION ||
    process.env.VERCEL_DEPLOYMENT_ID ||
    process.env.VERCEL_URL ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    runtimeAssets.version;

  return rawVersion.replace(/[^a-zA-Z0-9._-]+/g, "-");
}

function getDistDir() {
  if (process.env.SCUMMWEB_DIST_DIR) {
    return process.env.SCUMMWEB_DIST_DIR;
  }

  if (process.env.NODE_ENV !== "development") {
    return ".next";
  }

  // Keep dev servers isolated so another local build or dev session cannot delete
  // the active server's runtime chunks.
  return `.next-dev-${process.pid}`;
}

function getSentryEnabledDefault() {
  return process.env.VERCEL_ENV === "production" ? "true" : "false";
}

function getSentryEnvironment() {
  return (
    process.env.SENTRY_ENVIRONMENT ||
    process.env.VERCEL_ENV ||
    process.env.NODE_ENV ||
    "development"
  );
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(prebuiltDeploymentId ? { deploymentId: prebuiltDeploymentId } : {}),
  ...(prebuiltDeploymentId && process.env.SCUMMWEB_R2_NEXT === "1" &&
    process.env.SCUMMWEB_IMMUTABLE_CATALOG === "all" ? {
    assetPrefix: "https://games.scummweb.tsilva.eu/site-assets/next",
    crossOrigin: "anonymous",
  } : {}),
  distDir: getDistDir(),
  ...(handoffSourceMaps ? {
    productionBrowserSourceMaps: true,
    compiler: {
      runAfterProductionCompile({ distDir }) {
        const { execFileSync } = require("node:child_process");
        const { isAbsolute, resolve } = require("node:path");
        const cli = process.env.SENTRY_HANDOFF_CLI;
        if (!cli || !isAbsolute(cli)) {
          throw new Error("Missing the verified Sentry CLI for the source-map handoff.");
        }
        // Turbopack omits Debug IDs in some server entrypoints. Add them
        // before Vercel copies the JavaScript into the deployment.
        execFileSync(cli, ["sourcemaps", "inject", "."], {
          cwd: resolve(distDir, "server"),
          env: { HOME: process.env.RUNNER_TEMP },
          stdio: "inherit",
        });
      },
    },
  } : {}),
  turbopack: {
    ...(handoffSourceMaps ? { debugIds: true } : {}),
    rules: {
      "**/lib/artwork-data.mjs": {
        condition: "browser",
        loaders: [{ loader: require.resolve("./scripts/artwork-browser-loader.js"), options: { defer: true } }],
        as: "*.js",
      },
      "**/lib/artwork-full-data.mjs": {
        condition: "browser",
        loaders: [require.resolve("./scripts/artwork-browser-loader.js")],
        as: "*.js",
      },
    },
  },
  redirects() {
    return [
      {
        source: "/games/queen",
        destination: "/flight-of-the-amazon-queen",
        permanent: true,
      },
    ];
  },
  rewrites() {
    return [
      {
        source: "/opengraph-image",
        destination: "/brand/web-seo/og-image-1200x630.jpg",
      },
      ...Object.entries(socialCards.cards).flatMap(([slug, card]) => [
        { source: `/${slug}/social-card.png`, destination: `/social-cards/${card.file}` },
        { source: `/${slug}/opengraph-image`, destination: `/social-cards/${card.file}` },
      ]),
    ];
  },
  headers() {
    const appVersion = getScummvmAssetVersion().replaceAll(".", "\\.");
    const sourceOfferHeader = {
      key: "Link",
      value: `<${assetConfig.sourceOfferPage}>; rel="describedby", </doc/COPYING>; rel="license"`,
    };
    return [
      {
        source: "/robots.txt",
        headers: [{ key: "Cloudflare-CDN-Cache-Control", value: "public, max-age=86400" }],
      },
      ...(artworkStorage.published ? [{
        source: "/",
        headers: [{ key: "Link", value: `<${artworkStorage.origin}>; rel=preconnect` }],
      }] : []),
      ...assetConfig.versionedAssetMatchers.filter((source) =>
        !runtimeAssets.files[source] && source !== "/data/:path*" && source !== "/scummvm.html"
      ).map((source) => ({
        source,
        has: [{ type: "query", key: "v", value: appVersion }],
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      })),
      ...Object.entries(runtimeAssets.files).filter(([source]) => source !== "/scummvm.html").map(([source, version]) => ({
        source,
        has: [{ type: "query", key: "v", value: version }],
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      })),
      {
        source: "/social-cards/:file",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/scummvm.html",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }, sourceOfferHeader],
      },
      {
        source: "/cloud.html",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }, { key: "Cache-Control", value: "no-cache" }, sourceOfferHeader],
      },
      ...["/scummvm.js", "/scummvm.wasm"].map((source) => ({ source, headers: [sourceOfferHeader] })),
      {
        source: "/data/plugins/:engine.so",
        headers: [{ key: "Content-Type", value: "application/wasm" }, sourceOfferHeader],
      },
    ];
  },
  env: {
    SCUMMWEB_IMMUTABLE_CATALOG: process.env.SCUMMWEB_IMMUTABLE_CATALOG || "",
    SCUMMWEB_PUBLIC_FILE_HASHES: process.env.SCUMMWEB_IMMUTABLE_CATALOG === "all"
      ? require("node:fs").readFileSync(".vercel/public-file-hashes.json", "utf8") : "",
    NEXT_PUBLIC_SENTRY_ENABLED_DEFAULT: getSentryEnabledDefault(),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: getSentryEnvironment(),
    NEXT_PUBLIC_SCUMMVM_ASSET_VERSION: getScummvmAssetVersion(),
  },
};

const isHostedBuild = process.env.VERCEL === "1" && Boolean(
  process.env.VERCEL_DEPLOYMENT_ID || prebuiltDeploymentId,
);

module.exports = withSentryConfig(nextConfig, {
  // The trusted workflow uploads the exact build's maps after staging.
  sourcemaps: { disable: true },
  useRunAfterProductionCompileHook: false,
  org: process.env.SENTRY_ORG || "tsilva",
  project: process.env.SENTRY_PROJECT || "scummweb",

  // Only print logs for uploading source maps in CI
  silent: !process.env.CI,

  // The installed SDK still generates a Vercel tunnel handler if this is omitted.
  // Send consented browser events directly to the configured Sentry DSN.
  tunnelRoute: false,

  webpack: {
    disableSentryConfig: !isHostedBuild,
    // Enables automatic instrumentation of Vercel Cron Monitors. (Does not yet work with App Router route handlers.)
    // See the following for more information:
    // https://docs.sentry.io/product/crons/
    // https://vercel.com/docs/cron-jobs
    automaticVercelMonitors: true,

    // Tree-shaking options for reducing bundle size
    treeshake: {
      // Automatically tree-shake Sentry logger statements to reduce bundle size
      removeDebugLogging: true,
    },
  },
});
