import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { libraryItems } from "../app/home-shell/library-items.mjs";
import { orderHeroGroups } from "../app/home-shell/hero-order.mjs";
import { defaultLibraryQuery, libraryCategories, libraryFacet, libraryGenre, queryLibrary } from "../app/home-shell/library-query.mjs";
import { getImportedGamePresentation } from "../app/game-presentation.js";
import { isDemoGame } from "../app/game-versions.mjs";
import { getBundledGameLibrary } from "../lib/catalog.mjs";
import { getRecognizedGames } from "../app/recognized-games.mjs";

const catalog = [
  { target: "z", displayTitle: "Zulu", genre: "Mystery", year: "1994", studio: "Studio B" },
  { target: "a", displayTitle: "Alpha", genre: "Comedy", year: "1992", studio: "Studio A" },
];
const local = { source: { id: "a", name: "Beta.zip" }, title: "Beta", game: { genre: "Mystery", year: "1994", studio: "Studio A" }, action: {} };
const remote = { source: { id: "link", url: "https://example.com/game.zip" }, title: "Unidentified", game: { year: "Archive" } };
const items = libraryItems(catalog, [local, remote]);
const titles = (query = {}) => queryLibrary(items, { ...defaultLibraryQuery, ...query }).map(({ title }) => title);

test("saved Christmas Cards stay out of the library, including renamed archives", () => {
  const signatures = [
    [["LOGDIR", 372, 3889777941], ["VOL.0", 179887, 2654463609]],
    [["RESOURCE.MAP", 426, 760234491], ["RESOURCE.001", 129739, 2244372950]],
    [["RESOURCE.MAP", 600, 3274741109], ["RESOURCE.001", 272629, 2244616784]],
    [["RESOURCE.MAP", 318, 1973929855], ["RESOURCE.000", 203396, 128637253]],
  ];
  const retired = signatures.map((files, index) => ({
    source: { id: `retired-${index}`, name: `Renamed ${index}.zip`,
      archiveFiles: files.map(([name, ...signature]) => [`Disc/Game/${name}`, ...signature]) },
    archiveFiles: [], game: {},
  }));
  retired.push({ source: { id: "legacy-card", name: "Christmas Card 1986 (AGI).zip" }, game: {} });
  const other = { ...local, archiveFiles: signatures[1].map(([name, size, crc]) => [name, size, crc + 1]) };
  assert.deepEqual(libraryItems(catalog, [...retired, other, remote]), libraryItems(catalog, [other, remote]));
});

test("Featured keeps full games first and shares the bundled demo order with the slideshow", async () => {
  const { games } = JSON.parse(await readFile(new URL("../scummvm-shell/games.json", import.meta.url), "utf8"));
  const catalog = libraryItems(getRecognizedGames(getBundledGameLibrary({ games }).games), [
    { source: { id: "full" }, title: "A Local Game", game: { displayTitle: "A Local Game" } },
    { source: { id: "demo" }, title: "A Local Demo", game: { extra: "DOS Demo" } },
  ]);
  const featured = queryLibrary(catalog, defaultLibraryQuery);
  assert.deepEqual(orderHeroGroups(catalog).map(({ key }) => key), featured.map(({ key }) => key),
    "the slideshow follows the catalogue Featured order, including imports and demos");
  const alphabetical = queryLibrary(catalog, { ...defaultLibraryQuery, sort: "name-asc" });
  const first = ["sky", "queen", "lure", "dreamweb-cd", "sword25"];
  const isDemo = ({ game }) => isDemoGame(game);

  assert.deepEqual(featured.slice(0, first.length).map(({ game }) => game.target), first);
  const fullGames = featured.filter((item) => !isDemo(item));
  assert.deepEqual(fullGames.slice(first.length).map(({ key }) => key), [
    ...alphabetical.filter((item) => !isDemo(item) && item.game.target !== "hires1" && !first.includes(item.game.target)),
    catalog.find(({ game }) => game.target === "hires1"),
  ].map(({ key }) => key));
  assert.deepEqual(featured.slice(0, fullGames.length), fullGames);

  const demos = featured.slice(fullGames.length);
  const bundled = demos.filter(({ game, source }) => !game.importRequired && !source);
  const targets = bundled.map(({ game }) => game.target);
  assert.deepEqual(targets.slice(0, 10), [
    "monkey-demo", "comi-demo", "monkey4-demo", "grim-demo", "myst-demo",
    "sword1-demo", "sword2-demo", "samnmax-demo", "atlantis-demo", "ft-demo",
  ]);
  assert.ok(targets.indexOf("neverhood-demo") < targets.indexOf("pajama-demo"));
  assert.equal(alphabetical.find(isDemo).source.id, "demo", "name sorting still uses title order");
  assert.deepEqual(demos.slice(bundled.length).map(({ key }) => key), alphabetical
    .filter((item) => isDemo(item) && (item.source || item.game.importRequired)).map(({ key }) => key));

  for (const series of [
    ["simon1-demo", "simon2"],
    ["gob1-demo", "gob2-demo", "gob3-demo"],
    ["hugo1-demo", "hugo2-demo", "hugo3-demo"],
    ["pajama-demo", "pajama2-demo", "pajama3-demo"],
    ["puttputt-demo", "puttmoon-demo", "puttzoo-demo", "putttime-demo", "puttrace-demo"],
    ["freddi-demo", "freddi2-demo", "freddi3-demo", "freddi4-demo"],
    ["spyfox-demo", "spyozon-demo"],
    ["arthur-demo", "arthurbday-demo"],
    ["thinkerk-demo", "thinker1-demo"],
  ]) {
    assert.ok(targets.includes(series[0]), `${series[0]} is a bundled demo`);
    assert.deepEqual(targets.slice(targets.indexOf(series[0]), targets.indexOf(series[0]) + series.length), series);
  }
});

test("catalog and imported Space Quest installments sort together in both directions", () => {
  const series = libraryItems([
    { target: "sq6", displayTitle: "Space Quest 6: Roger Wilco in the Spinal Frontier", year: "1995" },
    { target: "sq2", displayTitle: "Space Quest II: Chapter II - Vohaul's Revenge", year: "1995" },
    { target: "sq1", displayTitle: "Space Quest: The Sarien Encounter", year: "1995" },
  ], [{
    source: { id: "sq3" }, title: "Space Quest III: The Pirates of Pestulon", game: { year: "1995" },
  }]);
  const ordered = ["sq1", "sq2", "sq3", "sq6"];
  const ids = (sort) => queryLibrary(series, { ...defaultLibraryQuery, sort }).map((item) => item.source?.id || item.game.target);
  assert.deepEqual(ids("featured"), ordered);
  assert.deepEqual(ids("name-asc"), ordered);
  assert.deepEqual(ids("name-desc"), ordered.toReversed());
  assert.deepEqual(ids("year-desc"), ordered, "equal years use series order");
  assert.equal(series[0].game.target, "sq6", "sorting preserves the source order");
});

test("the real catalog keeps numbered and irregularly named series in sequence", () => {
  const games = getRecognizedGames([]);
  const items = libraryItems(games, []);
  const sorted = queryLibrary(items, { ...defaultLibraryQuery, sort: "name-asc" });
  const featured = queryLibrary(items, defaultLibraryQuery);
  const series = [
    ["agi:sq1", "sci:sq1sci", "agi:sq2", "sci:sq3", "sci:sq4", "sci:sq5", "sci:sq6"],
    ["sci:kq1sci", "agi:kq2", "agi:kq3", "sci:kq4sci", "sci:kq5", "sci:kq6", "sci:kq7"],
    ["agi:pq1", "sci:pq1sci", "sci:pq2", "sci:pq3", "sci:pq4"],
    ["sci:lsl1sci", "sci:lsl2", "sci:lsl3", "sci:lsl5", "sci:lsl6hires", "sci:lsl7"],
    ["sword1:sword1", "sword2:sword2", "sword25:sword25"],
    ["scumm:monkey", "scumm:monkey2", "scumm:comi", "grim:monkey4"],
    ["kyra:kyra1", "kyra:kyra2", "kyra:kyra3"],
    ["gob:gob1", "gob:gob2", "gob:gob3"],
    ["sci:gk1", "sci:gk2"],
    ["hugo:hugo1", "hugo:hugo2", "hugo:hugo3"],
    ["sci:qfg1", "sci:qfg1vga", "sci:qfg2", "sci:qfg3"],
    ["sci:laurabow", "sci:laurabow2"],
    ["agi:mh1", "agi:mh2"],
    ["scumm:freddi", "scumm:freddi2", "scumm:freddi3", "scumm:freddi4", "scumm:freddicove"],
    ["scumm:pajama", "scumm:pajama2", "scumm:pajama3"],
    ["scumm:spyfox", "scumm:spyfox2", "scumm:spyozon"],
  ];
  for (const families of series) {
    const expected = families.filter((id) => games.some((game) => game.familyId === id));
    assert.equal(expected.length, families.length, "fixtures must exist in the catalog");
    assert.deepEqual(sorted.filter(({ game }) => families.includes(game.familyId)).map(({ game }) => game.familyId), expected);
    assert.deepEqual(games.filter((game) => families.includes(game.familyId)).map((game) => game.familyId), expected);
    // Broken Sword 2.5 is intentionally pinned before the first two games.
    const featuredOrder = families.includes("sword25:sword25") ? [families.at(-1), ...families.slice(0, -1)] : families;
    assert.deepEqual(featured.filter(({ game }) => families.includes(game.familyId)).map(({ game }) => game.familyId), featuredOrder);
  }
  const first = games.find((game) => game.familyId === "agi:sq1");
  assert.equal(first.displayTitle, "Space Quest: The Sarien Encounter");
  assert.equal(first.slug, "space-quest-the-sarien-encounter");
});

test("name sorting interleaves catalog and imported games while preserving actions", () => {
  assert.deepEqual(titles(), ["Alpha", "Beta", "Unidentified", "Zulu"]);
  assert.deepEqual(titles({ sort: "name-desc" }), ["Zulu", "Unidentified", "Beta", "Alpha"]);
  assert.equal(queryLibrary(items, defaultLibraryQuery)[1].action, local.action);
  assert.equal(new Set(items.map(({ key }) => key)).size, 4);
  assert.equal(items[0].title, "Zulu", "sorting must not reorder the input");
});

test("release year sorting keeps unknown dates last in both directions and breaks ties by title", () => {
  assert.deepEqual(titles({ sort: "year-desc" }), ["Beta", "Zulu", "Alpha", "Unidentified"]);
  assert.deepEqual(titles({ sort: "year-asc" }), ["Alpha", "Beta", "Zulu", "Unidentified"]);
});

test("equal title sort keys use ascending source keys in either direction", () => {
  const roman = { title: "Adventure II", key: "source:10", game: { year: "1995" } };
  const arabic = { title: "Adventure 2", key: "source:2", game: { year: "1995" } };
  const other = { title: "Adventure 3", key: "source:1", game: { year: "1995" } };
  const items = [roman, other, arabic];
  for (const sort of ["name-asc", "year-desc"]) {
    assert.deepEqual(queryLibrary(items, { sort }), [arabic, roman, other]);
  }
  assert.deepEqual(queryLibrary(items, { sort: "name-desc" }), [other, arabic, roman]);
  assert.deepEqual(items, [roman, other, arabic]);
});

test("genre filtering covers catalog and imported games and supports unknown genres", () => {
  assert.deepEqual(titles({ genre: "Mystery" }), ["Beta", "Zulu"]);
  assert.deepEqual(titles({ genre: "Unknown" }), ["Unidentified"]);
  assert.deepEqual(titles({ genre: "Comedy" }), ["Alpha"]);
  assert.deepEqual(titles({ genre: "Horror" }), []);
});

test("facets include unique values from the whole library and make missing metadata selectable", () => {
  assert.deepEqual(libraryFacet(items, "year"), ["1992", "1994", "Unknown"]);
  assert.deepEqual(libraryFacet(items, "genre"), ["Comedy", "Mystery & thriller", "Unknown"]);
  assert.deepEqual(queryLibrary([], defaultLibraryQuery), []);
});

test("genre and studio sorting use names to break ties", () => {
  const known = items.filter(({ source }) => !source?.url);
  assert.deepEqual(queryLibrary(known, { ...defaultLibraryQuery, sort: "genre-asc" }).map(({ title }) => title), ["Alpha", "Beta", "Zulu"]);
  assert.deepEqual(queryLibrary(known, { ...defaultLibraryQuery, sort: "studio-asc" }).map(({ title }) => title), ["Alpha", "Beta", "Zulu"]);
});

test("genre categories merge catalog and import capitalization and whitespace variants", () => {
  const catalogGame = { target: "sky", displayTitle: "Beneath a Steel Sky", genre: "Cyberpunk Adventure" };
  const importedGame = { genre: "  cyberpunk   adventure  " };
  const merged = libraryItems([catalogGame], [{
    source: { id: "sky-copy" }, title: "Steel Sky copy", game: importedGame,
  }]);
  assert.deepEqual(libraryFacet(merged, "genre"), ["Science fiction"]);
  for (const genre of ["Science fiction", "Cyberpunk adventure", "CYBERPUNK ADVENTURE"]) {
    assert.equal(queryLibrary(merged, { ...defaultLibraryQuery, genre }).length, 2);
  }
  assert.equal(catalogGame.genre, "Cyberpunk Adventure");
  assert.equal(importedGame.genre, "  cyberpunk   adventure  ");
});

test("related subgenres filter and sort as a single broad category", () => {
  const variants = [
    ["Zulu", "Comic Adventure"],
    ["Alpha", "Comedy adventure"],
    ["Beta", "Comedy Caper Adventure"],
    ["Epsilon", "Horror comedy adventure"],
    ["Delta", "Comedy Horror Adventure"],
  ].map(([displayTitle, genre], index) => ({ target: String(index), displayTitle, genre }));
  const combined = libraryItems(variants, []);
  assert.deepEqual(libraryFacet(combined, "genre"), [
    "Comedy", "Horror",
  ]);
  assert.deepEqual(queryLibrary(combined, { ...defaultLibraryQuery, genre: "Comic Adventure" })
    .map(({ title }) => title), ["Alpha", "Beta", "Zulu"]);
  assert.deepEqual(queryLibrary(combined, { ...defaultLibraryQuery, genre: "Comedy horror adventure" })
    .map(({ title }) => title), ["Delta", "Epsilon"]);
  assert.deepEqual(queryLibrary(combined, { ...defaultLibraryQuery, sort: "genre-asc" })
    .map(({ title }) => title), ["Alpha", "Beta", "Zulu", "Delta", "Epsilon"]);
  assert.equal(libraryGenre({ genre: "Children's storybook adventure" }), "Family & education");
  assert.equal(libraryGenre({ genre: "  " }), "Unknown");
  assert.equal(libraryGenre({}), "Unknown");
});

test("broad categories preserve meaningful distinctions and classify hybrid genres consistently", () => {
  const examples = {
    "Action & arcade": ["Action adventure", "Arcade action"],
    Adventure: ["Archaeological adventure", "Historical adventure", "Jungle adventure", "Swashbuckling adventure", "Point-and-click adventure", "ScummVM Adventure"],
    Animation: ["Holiday animation"],
    "Cards & board games": ["Card games", "Board games", "Casino games", "Solitaire"],
    Comedy: ["Adult comedy adventure", "Cartoon comedy adventure", "Pirate comedy adventure", "Western comedy adventure"],
    "Family & education": ["Children's arcade action", "Children's fantasy adventure", "Educational time-travel adventure", "Environmental adventure", "Interactive storybook", "Preschool activities", "Junior adventure", "Interactive field trip", "Activity collection", "Creative activities", "Interactive poetry"],
    Fantasy: ["Arthurian adventure", "Fantasy comedy", "Fantasy puzzle adventure", "Musical fantasy adventure"],
    Horror: ["Psychological horror adventure", "Interactive movie horror", "Horror puzzle adventure"],
    "Mystery & thriller": ["Conspiracy Adventure", "Crime thriller adventure", "Detective adventure", "Noir Thriller", "Police procedural adventure", "Supernatural mystery adventure"],
    Puzzle: ["Claymation puzzle adventure", "Exploration puzzle adventure", "Surreal puzzle adventure", "Puzzle collection"],
    "Role-playing": ["Dungeon-crawling role-playing game", "Fantasy role-playing game", "Horror role-playing adventure"],
    "Science fiction": ["Cyberpunk Adventure", "Science-fiction comedy", "Science-fiction mystery", "Science-fiction puzzle adventure", "Time-travel comedy adventure", "Space adventure"],
    Simulation: ["Life simulation board game", "Espionage adventure and simulation"],
    Sports: ["Baseball", "Basketball", "American football"],
  };
  for (const [category, labels] of Object.entries(examples)) {
    assert.equal(libraryGenre({ genre: category }), category, "category labels must filter their own games");
    for (const genre of labels) assert.equal(libraryGenre({ genre }), category, genre);
  }
});

test("the full artwork catalog has explicit categories and every game remains filterable", async () => {
  const artwork = JSON.parse(await readFile(new URL("../app/retro-game-artwork.json", import.meta.url), "utf8"));
  const games = Object.entries(artwork).map(([target, game]) => ({ ...game, target, displayTitle: game.title }));
  const all = libraryItems(games, []);
  const categories = libraryFacet(all, "genre");
  const populatedCategories = new Set(games.map((game) => game.category));
  assert.deepEqual(categories, libraryCategories.filter((category) => populatedCategories.has(category)));
  for (const game of games) assert.ok(libraryCategories.includes(game.category), game.target);
  const filtered = categories.flatMap((genre) => queryLibrary(all, { ...defaultLibraryQuery, genre }));
  assert.equal(filtered.length, all.length);
  assert.equal(new Set(filtered.map(({ key }) => key)).size, all.length);
});

test("explicit categories override ambiguous genres and drive filtering and sorting", () => {
  const game = { target: "child", displayTitle: "Junior game", genre: "Point-and-click adventure", category: "Family & education" };
  const combined = libraryItems([game, catalog[1]], []);
  assert.equal(libraryGenre(game), "Family & education");
  assert.equal(game.genre, "Point-and-click adventure");
  assert.deepEqual(queryLibrary(combined, { ...defaultLibraryQuery, genre: "Family & education" }).map(({ title }) => title), ["Junior game"]);
  assert.deepEqual(queryLibrary(combined, { ...defaultLibraryQuery, sort: "genre-asc" }).map(({ title }) => title), ["Alpha", "Junior game"]);
  assert.equal(libraryGenre({ genre: "Mystery", category: "unrecognized" }), "Mystery & thriller");
});

test("reviewed classifications survive catalog presentation and archive import", async () => {
  const artwork = JSON.parse(await readFile(new URL("../app/retro-game-artwork.json", import.meta.url), "utf8"));
  const games = getRecognizedGames([]);
  for (const [id, record] of Object.entries(artwork)) {
    const game = games.find(({ familyId }) => familyId === id);
    const imported = getImportedGamePresentation(`${record.aliases[0]}.zip`);
    assert.equal(game.category, record.category, id);
    assert.equal(imported.category, record.category, id);
  }
  for (const family of ["agi:xmascard", "sci:christmas1988", "sci:christmas1990", "sci:christmas1992"]) {
    assert.ok(games.every(({ familyId }) => familyId !== family), family);
  }
  const cases = {
    Sports: ["scumm:baseball", "scumm:baseball2001", "scumm:baseball2003", "scumm:basketball", "scumm:football", "scumm:football2002"],
    "Cards & board games": ["sci:hoyle1", "sci:hoyle2", "sci:hoyle3", "sci:cnick-kq", "sci:cnick-lsl", "sci:cnick-laurabow", "sci:cnick-longbow"],
    "Family & education": ["scumm:blues123time", "scumm:bluesabctime", "scumm:arttime", "scumm:bluesbirthday", "scumm:readtime", "scumm:airport", "scumm:farm", "scumm:jungle", "scumm:fbear", "scumm:fbpack", "scumm:pajama", "scumm:pajama2", "scumm:pajama3", "scumm:pjgames", "scumm:activity", "scumm:puttrace", "scumm:puttmoon", "scumm:puttcircus", "scumm:puttputt", "scumm:puttzoo", "scumm:putttime", "scumm:funpack", "scumm:puttsfunshop", "scumm:freddi4", "scumm:spyfox", "scumm:spyfox2", "scumm:spyozon", "mohawk:newkid"],
    "Science fiction": ["gob:inca2"],
    "Mystery & thriller": ["grim:grim"],
    Comedy: ["grim:monkey4"],
  };
  for (const [category, families] of Object.entries(cases)) {
    const filtered = queryLibrary(libraryItems(games, []), { ...defaultLibraryQuery, genre: category });
    for (const id of families) assert.ok(filtered.some(({ game }) => game.familyId === id), `${id} missing from ${category}`);
  }
  for (const [name, genre] of [["Grim Fandango", "Noir comedy adventure"], ["Escape from Monkey Island", "Pirate comedy adventure"]]) {
    assert.equal(getImportedGamePresentation(`${name}.zip`).genre, genre);
  }
});
