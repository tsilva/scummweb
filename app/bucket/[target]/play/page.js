import { notFound } from "next/navigation";
import { getGamesOrigin } from "../../../../lib/site-config.mjs";
import { getPresentedGameByTarget } from "../../../game-page-data";
import { getSharedCatalogUrl } from "../../../shared-catalog-data";
import BucketPlayFrame from "./bucket-play-frame";
import GameStorageGate from "../../../game-player/GameStorageGate";

export const dynamic = "force-static";
export const metadata = {
  title: "Play a bucket game | ScummWEB",
  robots: { index: false, follow: false },
};

export function generateStaticParams() {
  return [];
}

export default async function BucketPlayPage({ params }) {
  const { target } = await params;
  const game = getPresentedGameByTarget(target);
  if (!game) notFound();

  return (
    <main className="game-route-page">
      <GameStorageGate returnHref={game.href}>
        <BucketPlayFrame game={game} officialUrl={getGamesOrigin()} catalogUrl={getSharedCatalogUrl()} />
      </GameStorageGate>
    </main>
  );
}
