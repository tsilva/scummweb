import { notFound } from "next/navigation";
import { getGameRouteMetadata, getGameStaticParams, getHomeShellData } from "../game-page-data";
import HomeShell from "../home-shell";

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

  return <HomeShell {...shellData} />;
}
