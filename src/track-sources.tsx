import { useContext, useEffect, useState } from "react";
import { complain, send, type Song } from "./api";
import { CheckRelease, useReleaseCopy } from "./check-release";
import { Icon } from "./icons";
import { ListingReview } from "./beatport-listing-review";
import { canSuggestListing } from "./beatport-listings";
import type { StoreChoice } from "./beatport-choice";
import { OpenTrackTags } from "./track-tag-editor";
import { taggable } from "./track-tags";
import {
  allowsResearch,
  catalogueQuery,
  localSourceHints,
  sharedCredits,
  sourceLabels,
  type SharedCredit,
} from "./track-provenance";

const sites = {
  Beatport: "https://www.beatport.com/search",
  Discogs: "https://www.discogs.com/search/",
  SoundCloud: "https://soundcloud.com/search/sounds",
};

function CatalogueSearch({ query }: { query: string }) {
  if (!query) return null;
  function search(site: keyof typeof sites) {
    if ("__TAURI_INTERNALS__" in window) {
      void send("selecta", { op: "catalogue", site, query }).catch(complain);
      return;
    }
    const url = new URL(sites[site]);
    url.searchParams.set("q", query);
    window.open(url.href, "_blank", "noopener,noreferrer");
  }
  return (
    <div className="sourceRow">
      <span>
        Search for <strong>{query}</strong>
      </span>
      {(["Beatport", "Discogs", "SoundCloud"] as const).map((site) => (
        <button
          type="button"
          className="bare"
          key={site}
          onClick={() => search(site)}
        >
          <Icon name="outbound" size={13} /> {site}
        </button>
      ))}
    </div>
  );
}

function SourceRow({
  song,
  name,
  detail,
}: {
  song: Song;
  name: string;
  detail: string;
}) {
  const edit = useContext(OpenTrackTags);
  const assigned = song.tags?.some(
    (t) => t.name.trim().toLowerCase() === name.toLowerCase(),
  );
  return (
    <div className="sourceRow">
      <strong>{name}</strong>
      <span>{detail}</span>
      {assigned ? (
        <small>Tagged</small>
      ) : (
        edit &&
        taggable(song) && (
          <button
            type="button"
            className="bare"
            onClick={() => edit([song], name)}
            aria-label={"Tag as " + name}
          >
            <Icon name="tag" size={13} /> Add tag…
          </button>
        )
      )}
    </div>
  );
}

type Copy = NonNullable<ReturnType<typeof useReleaseCopy>>;
function SharedSources({ song, copy }: { song: Song; copy: Copy }) {
  const { file, member, read } = copy;
  const [results, set] = useState<SharedCredit[] | null>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    set(undefined);
    const req = read
      ? read(file)
      : send<unknown>("selecta", { op: "sources", fileId: file, member });
    void req.then(sharedCredits).then(
      (rows) => {
        if (current) set(rows);
      },
      () => {
        if (current) set(null);
      },
    );
    return () => {
      current = false;
    };
  }, [file, member, read, attempt]);
  return (
    <>
      <div className="sourceRow">
        <strong>Sources from Selecta</strong>
        {results === undefined ? (
          <span role="status">Checking…</span>
        ) : results === null ? (
          <button type="button" onClick={() => retry(attempt + 1)}>
            Try again
          </button>
        ) : (
          !results.length && <span>No sources shared for this recording</span>
        )}
        <CheckRelease song={song} />
      </div>
      {results?.map((row) => (
        <SourceRow
          key={row.kind + ":" + row.url}
          song={song}
          name={sourceLabels[row.kind]}
          detail={
            row.url.replace(/^https:\/\/(?:www\.)?/, "") +
            " · " +
            (row.count === 1 ? "1 credit" : row.count + " credits") +
            (row.mine ? " · Yours" : "")
          }
        />
      ))}
    </>
  );
}

export function TrackSources({
  song,
  artist,
  title,
  link,
  setLink,
}: {
  song: Song;
  artist: string;
  title: string;
  link: StoreChoice;
  setLink: (value: StoreChoice) => void;
}) {
  const copy = useReleaseCopy(song);
  const [open, show] = useState(false);
  const [hints] = useState(() => localSourceHints(song));
  const query = allowsResearch(song) ? catalogueQuery(artist, title) : "";
  const canLink = canSuggestListing(song);
  if (!canLink && !query && !copy && !hints.length) return null;
  return (
    <details
      className="trackSources"
      data-id="track-sources"
      onToggle={(e) => show(e.currentTarget.open)}
    >
      <summary>
        Track sources
        {canLink &&
          (link || (link === undefined && !!song.beatportListings?.length)) && (
            <small>
              {link ? " · Beatport link" : " · Beatport suggestion"}
            </small>
          )}
        {hints.length > 0 && (
          <small>{" · " + hints.map((h) => h.label).join(", ")}</small>
        )}
      </summary>
      {open && (
        <>
          {canLink && (
            <ListingReview
              key={JSON.stringify([artist, title])}
              song={song}
              artist={artist}
              title={title}
              query={query}
              choice={link}
              choose={setLink}
            />
          )}
          {hints.map((h) => (
            <SourceRow
              key={h.label}
              name={h.label}
              song={song}
              detail={"Suggested by " + h.from.toLowerCase()}
            />
          ))}
          {copy && (
            <SharedSources
              key={JSON.stringify([copy.file, copy.member])}
              song={song}
              copy={copy}
            />
          )}
          <CatalogueSearch query={query} />
        </>
      )}
    </details>
  );
}
