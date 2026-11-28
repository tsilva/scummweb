import gameLibraryData from "../scummvm-shell/games.json" with { type: "json" };
import sourceInfoData from "../scummvm-shell/source-info.json" with { type: "json" };
import { getBundledGameLibrary } from "../lib/catalog.mjs";
import { normalizeSkipIntroConfig } from "./skip-intro-config.mjs";
import { getRecognizedGames } from "./recognized-games.mjs";

export {
  buildVersionedAssetPath as buildVersionedSiteAssetPath,
  getVersionedSiteAssetPath,
  scummvmAssetVersion,
} from "./asset-paths.js";

export function getGameLibrary() {
  return getBundledGameLibrary(gameLibraryData, {
    emptyLibraryMessage: "No installed game metadata found in scummvm-shell/games.json",
    normalizeSkipIntro: normalizeSkipIntroConfig,
  });
}

export function getRecognizedGameLibrary() {
  return getRecognizedGames(getGameLibrary().games);
}

export function getSourceInfo() {
  return sourceInfoData;
}
