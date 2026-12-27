import Link from "next/link";
import { Fragment } from "react";
import { getVersionedSiteAssetPath } from "./asset-paths";
import { getGalleryArtworkUrl } from "./shared-catalog-data";
import Icon from "./home-shell/shell-icon";
import SourceLibrary from "./home-shell/deferred-source-library";
import SettingsPanel from "./home-shell/settings-panel";
import DirectionalNavigation from "./home-shell/directional-navigation";
import DashboardNav from "./home-shell/dashboard-nav";
import GalleryOrientation from "./home-shell/GalleryOrientation";
import { getGamesOrigin, SCUMMVM_OFFICIAL_SITE_URL } from "../lib/site-config.mjs";
import { artworkDelivery, artworkStorage } from "../lib/artwork-storage.mjs";
import { homeArtworkDelivery } from "./home-shell/initial-artwork.mjs";
import assetConfig from "../lib/scummvm-shell-assets";

const repositoryUrl = "https://github.com/tsilva/scummweb";

export default function HomeShell({
  catalog,
  catalogUrl,
  featuredGame,
  pageMode = "game",
  scummvmVersion,
  sourceInfoDate,
  children,
}) {
  const isHomePage = pageMode === "home";
  const logoSrc = getVersionedSiteAssetPath("/logo-nav.png");
  const BrandLink = isHomePage ? "a" : Link;
  const LibraryLink = pageMode === "compatibility" ? Link : "a";
  const libraryHeading = "Game Library";
  const Shell = pageMode === "compatibility" ? Fragment : GalleryOrientation;
  const galleryUrl = isHomePage && artworkStorage.published
    ? getGalleryArtworkUrl() ?? getVersionedSiteAssetPath("/gallery-artwork.json") : null;
  const artworkGames = featuredGame ? [...catalog, featuredGame] : catalog;
  const artwork = children == null ? galleryUrl
    ? homeArtworkDelivery(artworkGames, featuredGame)
    : artworkDelivery(artworkGames) : null;

  return (
    <Shell>
      <DirectionalNavigation initialFocus={pageMode === "compatibility" ? undefined : "play"} />
      {artworkStorage.published && <link rel="preconnect" href={artworkStorage.origin} />}
      <DashboardNav overlaysHero={pageMode !== "compatibility"}>
        <div className="nav-cluster nav-cluster-left">
          <div className="nav-brand-group">
            <BrandLink prefetch={isHomePage ? undefined : false} className="nav-brand" href="/" aria-label="ScummWEB home">
              <img
                alt=""
                aria-hidden="true"
                className="nav-brand-logo"
                decoding="async"
                fetchPriority="low"
                height="54"
                loading="eager"
                src={logoSrc}
                srcSet={`${getVersionedSiteAssetPath("/brand/logo/logo-nav-142.png")} 1x, ${logoSrc} 2x`}
                width="273"
              />
              <p className="nav-brand-tagline">Classic adventures in your browser</p>
            </BrandLink>
          </div>

          <div className="nav-links" aria-label="Main">
            <LibraryLink prefetch={pageMode === "compatibility" ? false : undefined} className="nav-library-link" href={pageMode === "compatibility" ? "/#library" : "#library"}>Library</LibraryLink>
            <Link href="/compatibility" prefetch={false} aria-current={pageMode === "compatibility" ? "page" : undefined}>Compatibility</Link>
            <a href={SCUMMVM_OFFICIAL_SITE_URL} rel="noreferrer" target="_blank">
              ScummVM
            </a>
          </div>
        </div>

        <div className="nav-actions">
          <a
            aria-label="View scummweb on GitHub"
            className="nav-icon-link nav-github-link"
            href={repositoryUrl}
            rel="noreferrer"
            target="_blank"
          >
            <Icon name="github" />
          </a>
          <SettingsPanel catalog={catalogUrl ? undefined : catalog} catalogUrl={catalogUrl}
            officialUrl={getGamesOrigin()} scummvmVersion={scummvmVersion} sourceInfoDate={sourceInfoDate} />
        </div>
      </DashboardNav>

      <main className="page-shell">
        {children ?? <SourceLibrary
          artwork={galleryUrl ? { ...artwork, galleryUrl } : artwork}
          catalog={catalog}
          catalogUrl={catalogUrl}
          featuredGame={featuredGame}
          isHomePage={isHomePage}
          libraryHeading={libraryHeading}
          officialUrl={getGamesOrigin()}
        />}
      </main>

      <footer className="site-footer">
        <div className="footer-copy">
          <strong>ScummWEB</strong>
          <p>
            ScummWEB is an independent browser frontend for ScummVM. It is not affiliated with, endorsed by, or sponsored by the ScummVM project.
          </p>
          <p>
            Bundle built {sourceInfoDate}. ScummVM version {scummvmVersion}.{" "}
            <a href={assetConfig.sourceOfferPage}>ScummVM source and licenses</a>
          </p>
          <p className="footer-github">
            <a href={repositoryUrl} rel="noreferrer" target="_blank">ScummWEB on GitHub</a>
          </p>
          <p><Link href="/privacy" prefetch={false}>Privacy policy</Link></p>
        </div>
      </footer>

    </Shell>
  );
}
