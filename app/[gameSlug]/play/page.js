import { notFound } from "next/navigation";
import { getGamesOrigin } from "../../../lib/site-config.mjs";
import { artworkDelivery } from "../../../lib/artwork-storage.mjs";
import { buildVersionedAssetPath } from "../../asset-paths";
import { catalogZipUrl } from "../../game-bucket.mjs";
import { getGameRouteMetadata, getGameStaticParams, getPresentedGameBySlug } from "../../game-page-data";
import GameRouteFrame from "../../game-route-frame";
import GamePlayFrame from "../../game-play-frame";
import GameStorageGate from "../../game-player/GameStorageGate";
import { ArtworkDelivery } from "../../home-shell/artwork-delivery";
import { buildGameExitHref } from "../../home-shell/hero-selection.mjs";
import { getSharedCatalogUrl } from "../../shared-catalog-data";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return getGameStaticParams();
}

export async function generateMetadata({ params }) {
  return getGameRouteMetadata((await params).gameSlug, { play: true });
}

export default async function GamePlayRoutePage({ params }) {
  const { gameSlug } = await params;
  const game = getPresentedGameBySlug(gameSlug);

  if (!game) {
    notFound();
  }

  const launchHref = buildVersionedAssetPath("/scummvm.html", {
    searchParams: { exitTo: buildGameExitHref(game), localGame: "1", catalogGame: game.gameId, engine: game.engineId },
    hash: game.target,
  });
  const artwork = artworkDelivery([game]);

  return (
    <main className="game-route-page">
      <ArtworkDelivery value={artwork}>
        <GameStorageGate returnHref={game.href}>
          <GamePlayFrame key={game.slug} game={game} catalogUrl={getSharedCatalogUrl()} artwork={artwork}
            officialUrl={getGamesOrigin()}>
            {!game.importRequired && <GameRouteFrame
              key={game.slug}
              game={game}
              catalogArchiveUrl={catalogZipUrl(getGamesOrigin(), game.gameId)}
              skipIntro={game.skipIntro}
              src={launchHref}
              target={game.target}
              title={`${game.displayTitle} playable ScummVM frame`}
            />}
          </GamePlayFrame>
        </GameStorageGate>
      </ArtworkDelivery>
    </main>
  );
}
