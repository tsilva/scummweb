import { buildHomeMetadata } from "../lib/seo.mjs";
import { getHomeShellData } from "./game-page-data";
import HomeShell from "./home-shell";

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
  const catalog = shellData.catalog.map(({ sources, aliases, ...game }) => game);
  const featuredGame = catalog.find((game) => game.target === shellData.featuredGame.target);

  return <HomeShell {...shellData} catalog={catalog} featuredGame={featuredGame} pageMode="home" />;
}
