import {
  findGameByTarget,
  getGameStaticParams as buildStaticParams,
  getScummvmVersionLabel,
  getSourceInfoDate,
} from "../lib/catalog.mjs";
import { getGameLibrary, getRecognizedGameLibrary, getSourceInfo } from "./game-library.js";
import { getGamePresentation } from "./game-presentation.js";
import { buildGameMetadata, buildPlayRouteMetadata } from "../lib/seo.mjs";

let gamesBySlug;
let presentedCatalog;
function presentedGamesBySlug() {
  return gamesBySlug ??= new Map(getRecognizedGameLibrary().map((game) => [game.slug, game]));
}

export function getGameStaticParams({ playableOnly = false } = {}) {
  const games = playableOnly ? getGameLibrary().games : [...presentedGamesBySlug().values()];
  return buildStaticParams(games);
}

export function getPresentedGameBySlug(gameSlug) {
  return presentedGamesBySlug().get(gameSlug) ?? null;
}

export function getGameRouteMetadata(gameSlug, { play = false } = {}) {
  const game = getPresentedGameBySlug(gameSlug);
  if (game) return play ? buildPlayRouteMetadata(game) : buildGameMetadata(game);
  return {
    title: "Game Not Found | ScummWEB",
    ...(play && { robots: { index: false, follow: false } }),
  };
}

export function getPresentedGameByTarget(target) {
  const { games } = getGameLibrary();
  const game = findGameByTarget(games, target);

  if (!game) {
    return null;
  }

  return getGamePresentation(game);
}

export function getPresentedCatalog() {
  return presentedCatalog ??= getGameLibrary().games.map((game) => getGamePresentation(game));
}

export function getHomeShellData({ featuredGameSlug } = {}) {
  const { primaryTarget } = getGameLibrary();
  const sourceInfo = getSourceInfo();
  const catalog = getPresentedCatalog();
  const featuredGame = featuredGameSlug
    ? getPresentedGameBySlug(featuredGameSlug)
    : findGameByTarget(catalog, primaryTarget) || catalog[0];

  if (!featuredGame) {
    return null;
  }

  return {
    catalog,
    featuredGame,
    sourceInfoDate: getSourceInfoDate(sourceInfo),
    scummvmVersion: getScummvmVersionLabel(sourceInfo),
  };
}
