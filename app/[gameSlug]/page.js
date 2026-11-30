import { notFound } from "next/navigation";
import { getGameRouteMetadata, getGameStaticParams, getHomeShellData } from "../game-page-data";
import { getGameFamilyKey } from "../game-versions.mjs";
import HomeShell from "../home-shell";
import { getSharedCatalogData } from "../shared-catalog-data";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return getGameStaticParams();
}

export async function generateMetadata({ params }) {
  return getGameRouteMetadata((await params).gameSlug);
}

export default async function GameLandingPage({ params }) {
  const { gameSlug } = await params;
  const shellData = getHomeShellData({
    featuredGameSlug: gameSlug,
  });

  if (!shellData) {
    notFound();
  }

  const family = getGameFamilyKey(shellData.featuredGame);
  const catalog = family ? shellData.catalog.filter((game) => getGameFamilyKey(game) === family) : [];
  return <HomeShell {...shellData} catalog={catalog} catalogUrl={`/catalog/${getSharedCatalogData().filename}`} />;
}
