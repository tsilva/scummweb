import assert from "node:assert/strict";
import test from "node:test";
import { getGameLibrary, getRecognizedGameLibrary } from "../app/game-library.js";
import { getGameStaticParams, getHomeShellData, getPresentedGameBySlug } from "../app/game-page-data.js";

test("static routes resolve every bundled and import-only game with its original presentation", () => {
  const recognized = getRecognizedGameLibrary();
  const toParams = ({ slug }) => ({ gameSlug: slug });
  assert.deepEqual(getGameStaticParams(), recognized.map(toParams));
  assert.deepEqual(getGameStaticParams({ playableOnly: true }), getGameLibrary().games.map(toParams));
  for (const game of recognized) {
    assert.deepEqual(getPresentedGameBySlug(game.slug), game);
  }
  const importOnly = recognized.find(({ importRequired }) => importRequired);
  const playable = recognized.find(({ importRequired }) => !importRequired);
  for (const game of [importOnly, playable]) {
    assert.deepEqual(getHomeShellData({ featuredGameSlug: game.slug }).featuredGame, game);
  }
  assert.equal(getPresentedGameBySlug("missing-game"), null);
  assert.equal(getHomeShellData({ featuredGameSlug: "missing-game" }), null);
});
