import { createHash } from "node:crypto";
import { artworkDelivery } from "../lib/artwork-storage.mjs";
import { getPresentedCatalog } from "./game-page-data.js";

let sharedCatalog;

export function getSharedCatalogData() {
  if (!sharedCatalog) {
    const catalog = getPresentedCatalog();
    const body = JSON.stringify({ catalog, artwork: artworkDelivery(catalog) });
    const hash = createHash("sha256").update(body).digest("hex");
    sharedCatalog = { body, filename: `${hash}.json` };
  }
  return sharedCatalog;
}
