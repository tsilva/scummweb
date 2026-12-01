import { createHash } from "node:crypto";
import { artworkDelivery } from "../lib/artwork-storage.mjs";
import { getGameLibrary } from "./game-library.js";
import { getPresentedCatalog } from "./game-page-data.js";

let sharedCatalog;

export function getSharedCatalogData() {
  if (!sharedCatalog) {
    const catalog = getPresentedCatalog();
    const body = JSON.stringify({
      catalog, artwork: artworkDelivery(catalog), playerCatalog: getGameLibrary().games,
    });
    const hash = createHash("sha256").update(body).digest("hex");
    sharedCatalog = { body, filename: `${hash}.json` };
  }
  return sharedCatalog;
}

export function getSharedCatalogUrl() {
  return `/catalog/${getSharedCatalogData().filename}`;
}
