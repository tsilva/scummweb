"use client";

import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { compatibilityStatusLabels, filterCompatibilityEntries, getCompatibilitySummary } from "../../lib/game-compatibility.mjs";
import { loadSharedCatalog } from "../home-shell/shared-catalog.mjs";
import "../styles/compatibility.css";

export default function CompatibilityView({ entries: initialEntries, entriesUrl, summary = getCompatibilitySummary(initialEntries),
  recordedOn, upstreamReference }) {
  const results = useRef(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [attempt, setAttempt] = useState(0);
  const [download, setDownload] = useState(null);
  const allEntries = download?.url === entriesUrl ? download?.entries : null;
  const preview = Boolean(entriesUrl && !allEntries);
  const failed = preview && download?.url === entriesUrl && download.failed;
  const loading = preview && attempt > 0 && !failed;
  const entries = filterCompatibilityEntries(allEntries ?? initialEntries, { query, status });
  const filters = [
    ["all", "All entries", summary.total],
    ["startup-verified", "Startup verified", summary.verified],
    ["startup-warning", "With warnings", summary.warnings],
    ["startup-failed", "Startup failed", summary.failed],
    ["not-tested", "Not yet tested", summary.untested],
  ];
  const recordedDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(recordedOn));

  useEffect(() => {
    if (!entriesUrl || !attempt) return;
    let active = true;
    void loadSharedCatalog(entriesUrl).then(
      ({ entries }) => { if (active) setDownload({ url: entriesUrl, entries }); },
      () => { if (active) setDownload({ url: entriesUrl, failed: true }); },
    );
    return () => { active = false; };
  }, [entriesUrl, attempt]);

  function loadEntries() {
    if (!preview || loading) return;
    setDownload(null);
    setAttempt((previous) => previous + 1);
  }

  function resetScroll() {
    if (results.current) results.current.scrollTop = 0;
  }

  return (
    <div className="compatibility-panel compatibility-page-panel">
      <div className="compatibility-heading">
        <div>
          <p className="compatibility-kicker">Know before you play</p>
          <h1 id="compatibility-page-title">Game compatibility</h1>
        </div>
      </div>
      <p id="compatibility-page-description" className="compatibility-description">
        Startup verified means an edition reached a startup screen, menu, original game prompt, or first scene.
        Warnings and failures describe ScummVM or ScummWEB limitations. Problems caused by missing or mismatched game files are excluded.
        Full-game play and every feature have not been verified.
      </p>
      <p className="compatibility-updated">
        {summary.checked} editions checked · {summary.checkedGames} games · Updated <time dateTime={recordedOn}>{recordedDate}</time>
      </p>
      <label className="compatibility-search">
        <Search className="icon" aria-hidden="true" />
        <span className="compatibility-search-label">Search game compatibility</span>
        <input type="search" value={query} placeholder="Search games, engines, or editions…"
          onFocus={loadEntries} onChange={(event) => { setQuery(event.target.value); resetScroll(); loadEntries(); }} />
      </label>
      <div className="compatibility-filters" role="group" aria-label="Compatibility status">
        {filters.map(([value, label, count]) => (
          <button key={value} type="button" aria-pressed={status === value}
            onClick={() => { setStatus(value); resetScroll(); loadEntries(); }}>
            {label} <span>{count}</span>
          </button>
        ))}
      </div>
      <p className="compatibility-count" role="status">{loading ? "Loading all entries…" : failed
        ? "Could not load all entries." : `${entries.length} ${entries.length === 1 ? "entry" : "entries"} shown`}</p>
      <div className="compatibility-results" ref={results} aria-busy={loading}
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          if (!failed && scrollHeight - scrollTop - clientHeight < 360) loadEntries();
        }}>
        {entries.length ? (
          <ul aria-label="Game compatibility results">
            {entries.map((entry) => (
              <li key={`${entry.gameId}:${entry.title}:${entry.edition ?? ""}`}>
                <div className="compatibility-game">
                  <strong>{entry.href ? <a href={entry.href}>{entry.title}</a> : entry.title}</strong>
                  {entry.edition ? <span className="compatibility-edition">{entry.edition.replace(/\.zip$/i, "")}</span> : null}
                  <span className="compatibility-game-ids">{entry.gameId}</span>
                  {entry.observation ? <p className="compatibility-observation">{entry.observation}</p> : null}
                  {entry.history?.length > 1 ? (
                    <details className="compatibility-history">
                      <summary>Earlier checks</summary>
                      <ul>{entry.history.slice(0, -1).map((check, index) => (
                        <li key={`${check.recordedOn}:${index}`}>
                          <time dateTime={check.recordedOn}>{check.recordedOn}</time>
                          {" · "}{compatibilityStatusLabels[check.status]}: {check.observation}
                        </li>
                      ))}</ul>
                    </details>
                  ) : null}
                </div>
                <div className="compatibility-game-status">
                  <span className={`compatibility-badge ${entry.status}`}>
                    {compatibilityStatusLabels[entry.status]}
                  </span>
                  {entry.upstreamRating ? <small>ScummVM: {entry.upstreamRating}</small> : null}
                </div>
              </li>
            ))}
          </ul>
        ) : !preview && <p className="compatibility-empty">No games match. Try another search or status.</p>}
        {preview && <button type="button" className="secondary-button" disabled={loading} onClick={loadEntries}>
          {failed ? "Try again" : "Load all compatibility entries"}
        </button>}
        {preview && <noscript><a href="/sitemap.xml">See all game pages</a></noscript>}
      </div>
      <p className="compatibility-reference">
        Where available, untested games show ratings from the <a href={upstreamReference.url} target="_blank" rel="noreferrer">ScummVM {upstreamReference.version} chart</a>.
        {" "}{upstreamReference.scope}
      </p>
    </div>
  );
}
