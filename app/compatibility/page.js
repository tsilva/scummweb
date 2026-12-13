import compatibility from "../../data/game-compatibility.json";
import { filterCompatibilityEntries, getCompatibilitySummary } from "../../lib/game-compatibility.mjs";
import { buildAbsoluteUrl, buildHomeMetadata } from "../../lib/seo.mjs";
import { getHomeShellData } from "../game-page-data";
import HomeShell from "../home-shell";
import { getCompatibilityEntries, getCompatibilitySnapshotUrl, getImmutableSharedCatalogUrl } from "../shared-catalog-data";
import CompatibilityView from "./compatibility-view";

export const dynamic = "force-static";

const title = "Game Compatibility & Supported Games | ScummWEB";
const description = "Browse recognized games, check tested editions and known limitations, and find game pages for browser play with ScummWEB.";
const canonical = buildAbsoluteUrl("/compatibility");
const baseMetadata = buildHomeMetadata();

export const metadata = {
  ...baseMetadata,
  title,
  description,
  alternates: { canonical },
  openGraph: { ...baseMetadata.openGraph, title, description, url: canonical },
  twitter: { ...baseMetadata.twitter, title, description },
};

export default function CompatibilityPage() {
  const entries = getCompatibilityEntries();
  const entriesUrl = getCompatibilitySnapshotUrl();
  const catalogUrl = getImmutableSharedCatalogUrl();
  const { catalog, scummvmVersion, sourceInfoDate } = getHomeShellData();

  return <HomeShell catalog={catalogUrl ? undefined : catalog} catalogUrl={catalogUrl}
    pageMode="compatibility" scummvmVersion={scummvmVersion} sourceInfoDate={sourceInfoDate}>
    <section className="compatibility-page" aria-labelledby="compatibility-page-title">
      <CompatibilityView entries={entriesUrl ? filterCompatibilityEntries(entries).slice(0, 24) : entries}
        entriesUrl={entriesUrl} summary={getCompatibilitySummary(entries)} recordedOn={compatibility.recordedOn}
        upstreamReference={compatibility.upstreamReference} />
    </section>
  </HomeShell>;
}
