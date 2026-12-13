import { buildHomeMetadata } from "../lib/seo.mjs";
import { getHomeShellData } from "./game-page-data";
import { catalogGameEntries, groupGameVersions } from "./game-versions.mjs";
import HomeShell from "./home-shell";
import { defaultLibraryQuery, queryLibrary } from "./home-shell/library-query.mjs";
import { getImmutableSharedCatalogUrl } from "./shared-catalog-data";

export const dynamic = "force-static";

export function generateMetadata() {
  return buildHomeMetadata();
}

export default function HomePage() {
  const shellData = getHomeShellData();

  if (!shellData) {
    throw new Error("Unable to resolve homepage shell data");
  }

  // Artwork credits and import aliases are kept in the source catalog.
  let catalog = shellData.catalog.map(({ sources, aliases, ...game }) => game);
  const featuredGame = catalog.find((game) => game.target === shellData.featuredGame.target);
  const catalogUrl = getImmutableSharedCatalogUrl();
  if (catalogUrl) {
    const groups = queryLibrary(groupGameVersions(catalogGameEntries(catalog)), defaultLibraryQuery);
    const targets = new Set(groups.slice(0, 12).flatMap(({ versions }) => versions.map(({ game }) => game.target)));
    targets.add(featuredGame.target);
    catalog = catalog.filter(({ target }) => targets.has(target));
  }

  return <HomeShell {...shellData} catalog={catalog} catalogUrl={catalogUrl} featuredGame={featuredGame} pageMode="home" />;
}
