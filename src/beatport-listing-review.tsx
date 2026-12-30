import { useState } from "react";
import type { Song } from "./api";
import {
  callBP,
  openStore,
  type Activity,
  type Page,
  type SourceTrack,
} from "./beatport";
import {
  listingIndex,
  parseListing,
  type Listing,
  validStoreId,
} from "./beatport-listings";
import type { StoreChoice } from "./beatport-choice";
import { Icon } from "./icons";

function StoreLink({ id }: { id: string }) {
  return (
    <button type="button" className="bare" onClick={() => openStore(id)}>
      <Icon name="outbound" size={13} /> Beatport #{id}
    </button>
  );
}

type Review = {
  song: Song;
  artist: string;
  title: string;
  query: string;
  choice: StoreChoice;
  choose: (id: StoreChoice) => void;
};
export function ListingReview({
  song,
  artist,
  title,
  query,
  choice,
  choose,
}: Review) {
  const [enter, show] = useState(false);
  const [text, set] = useState("");
  const [matches, found] = useState<Listing[]>();
  const [status, report] = useState("");
  const [busy, wait] = useState(false);
  const pasted = parseListing(text);
  const options =
    matches ??
    (artist === song.artist && title === song.title
      ? song.beatportListings
      : undefined) ??
    [];
  async function search() {
    wait(true);
    try {
      const state = await callBP<Activity>("status");
      if (!state.account.signed) {
        report(
          "Sign in to Beatport to check matches here, or paste a track link.",
        );
        return;
      }
      const page = await callBP<Page<SourceTrack>>("search", {
        q: query,
        page: 1,
      });
      const results = listingIndex(page.rows)({ ...song, artist, title });
      found(results);
      report(
        results.length
          ? ""
          : "No matching version in the first results. You can paste a link.",
      );
    } catch {
      report("Couldn’t check Beatport. Try again or paste a track link.");
    } finally {
      wait(false);
    }
  }
  function select(value: StoreChoice) {
    choose(value);
    if (value !== undefined) found(undefined);
    show(false);
    set("");
    report("");
  }
  const lookup =
    query &&
    "__TAURI_INTERNALS__" in window &&
    new TextEncoder().encode(query).length <= 240;
  return (
    <div className="listingReview" data-id="beatport-links">
      <div className="sourceRow">
        <strong>Beatport listing</strong>
        {validStoreId(choice) ? (
          <>
            <StoreLink id={choice} />
            <button type="button" className="bare" onClick={() => select(null)}>
              Remove link
            </button>
          </>
        ) : (
          <>
            {choice === null ? (
              <button
                type="button"
                className="bare"
                onClick={() => select(undefined)}
              >
                Show suggestions
              </button>
            ) : (
              options.length > 0 && (
                <span>
                  {options.length === 1 ? "Suggested" : "Choose a release"}
                </span>
              )
            )}
            {lookup && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void search()}
                data-hint={"Search Beatport for " + query}
              >
                {busy ? "Checking…" : "Find matches"}
              </button>
            )}
          </>
        )}
        <button
          className="bare"
          type="button"
          aria-expanded={enter}
          onClick={() => show(!enter)}
        >
          Paste link
        </button>
      </div>
      {(choice === undefined || (choice === null && matches)) &&
        options.slice(0, 8).map((row) => (
          <div className="sourceRow" key={row.id}>
            <StoreLink id={row.id} />
            <span>
              {[row.label, row.date, row.via].filter(Boolean).join(" · ")}
            </span>
            <button type="button" onClick={() => select(row.id)}>
              Use link
            </button>
            {options.length === 1 && (
              <button
                type="button"
                className="bare"
                onClick={() => select(null)}
              >
                Dismiss
              </button>
            )}
          </div>
        ))}
      {enter && (
        <div className="sourceRow">
          <input
            inputMode="url"
            aria-label="Beatport track link"
            placeholder="Paste a Beatport track URL"
            value={text}
            maxLength={1024}
            onChange={(e) => set(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (pasted) select(pasted);
              }
            }}
          />
          {pasted && <StoreLink id={pasted} />}
          {text && !pasted && <small>Use a Beatport track page.</small>}
          <button
            disabled={!pasted}
            type="button"
            onClick={() => select(pasted)}
          >
            Use link
          </button>
        </div>
      )}
      {status && <small role="status">{status}</small>}
    </div>
  );
}
