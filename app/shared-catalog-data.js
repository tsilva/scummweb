import { createHash } from "node:crypto";
import compatibility from "../data/game-compatibility.json" with { type: "json" };
import { artworkDelivery } from "../lib/artwork-storage.mjs";
import { publicReleaseAsset } from "../lib/public-release-assets.mjs";
import { buildCompatibilityPageEntries } from "../lib/game-compatibility.mjs";
import { getGameLibrary, getRecognizedGameLibrary } from "./game-library.js";
import { getPresentedCatalog } from "./game-page-data.js";

let sharedCatalogPayload;
let sharedCatalog;
let catalogSnapshot;
let galleryArtwork;
let compatibilitySnapshot;
let compatibilityEntries;

const digest = (body) => createHash("sha256").update(body).digest("hex");
const immutableCatalog = ["1", "all"].includes(process.env.SCUMMWEB_IMMUTABLE_CATALOG);

function snapshot(path, value) {
  const body = JSON.stringify(value);
  const sha256 = digest(body);
  return { body, sha256, ...publicReleaseAsset(path, sha256) };
}

export function getGalleryArtworkSnapshot() {
  return galleryArtwork ??= snapshot("/gallery-artwork.json", artworkDelivery(
    getPresentedCatalog().map(({ screenshots }) => ({ screenshots })),
  ));
}

function getSharedCatalogPayload() {
  if (!sharedCatalogPayload) {
    const catalog = getPresentedCatalog();
    sharedCatalogPayload = {
      catalog, artwork: artworkDelivery(catalog), playerCatalog: getGameLibrary().games,
    };
  }
  return sharedCatalogPayload;
}

export function getSharedCatalogData() {
  if (!sharedCatalog) {
    const body = JSON.stringify(getSharedCatalogPayload());
    sharedCatalog = { body, filename: `${digest(body)}.json` };
  }
  return sharedCatalog;
}

export function getSharedCatalogSnapshot() {
  if (!catalogSnapshot) {
    const payload = getSharedCatalogPayload();
    catalogSnapshot = snapshot("/catalog.json", {
      ...payload,
      artwork: { ...payload.artwork, galleryUrl: getGalleryArtworkSnapshot().url },
    });
  }
  return catalogSnapshot;
}

export function getGalleryArtworkUrl() {
  return immutableCatalog ? getGalleryArtworkSnapshot().url : null;
}

export function getSharedCatalogUrl() {
  return immutableCatalog
    ? getSharedCatalogSnapshot().url
    : `/catalog/${getSharedCatalogData().filename}`;
}

export function getImmutableSharedCatalogUrl() {
  return immutableCatalog ? getSharedCatalogSnapshot().url : undefined;
}

export function getCompatibilityEntries() {
  return compatibilityEntries ??= buildCompatibilityPageEntries(compatibility.entries, getRecognizedGameLibrary());
}

export function getCompatibilitySnapshot() {
  return compatibilitySnapshot ??= snapshot("/compatibility.json", { entries: getCompatibilityEntries() });
}

export function getCompatibilitySnapshotUrl() {
  return immutableCatalog ? getCompatibilitySnapshot().url : undefined;
}
