import { DEFAULT_GAMES_ORIGIN } from "./site-config.mjs";

export const immutableCacheControl = "public, max-age=31536000, immutable";
let siteFileHashes;

export function publicReleaseAsset(path, sha256) {
  if (!/^\/[a-z\d][a-z\d._/-]*$/i.test(path) ||
      path.split("/").slice(1).some((part) => !part || part === "." || part === "..") ||
      !/^[a-f\d]{64}$/.test(sha256)) {
    throw new Error(`Invalid public release asset: ${path}`);
  }
  const key = `site-assets/${sha256}${path}`;
  return { key, url: `${DEFAULT_GAMES_ORIGIN}/${key}?v=${sha256}` };
}

export function getPublicReleaseUrl(path) {
  siteFileHashes ??= JSON.parse(process.env.SCUMMWEB_PUBLIC_FILE_HASHES || "{}");
  const hash = Object.hasOwn(siteFileHashes, path) && siteFileHashes[path];
  return hash ? publicReleaseAsset(path, hash).url : undefined;
}
