import { memo, useMemo, useState } from "react";
import {
  clock,
  complain,
  cssSide,
  issue,
  letter,
  type Review,
  type Song,
} from "./api";
import { Sleeve } from "./cover";
import { detectDoubles } from "./set-analysis";
import { selectedEntries, setEntries } from "./set-entries";
import { saveSet, type SetDraft } from "./set-history";
import { useSetting } from "./settings-store";
import { localStorage } from "./window-storage";
import "./review-tracks.css";

type Props = {
  meta: Pick<Review, "name" | "passages" | "notes">;
  songs: Map<string, Song>;
  range: SetDraft;
  onSave: (next: SetDraft) => void;
  trackChanges: boolean;
  player: string | ((at: number) => void);
};

export const ReviewTracks = memo(function ReviewTracks({
  meta,
  songs,
  range,
  onSave,
  trackChanges,
  player,
}: Props) {
  const minimum = useSetting("record.minimumBars");
  const entries = useMemo(
    () => setEntries(meta.passages, range),
    [meta.passages, range],
  );
  const initial = useMemo(
    () =>
      new Set(
        selectedEntries(entries, minimum, range.verified).map(
          (row) => row.indices[0],
        ),
      ),
    [entries, minimum, range.verified],
  );
  const [draft, set] = useState<typeof initial>();
  const [showAll, expand] = useState(false);
  const included = draft ?? initial;
  const verified = !!range.verified && range.mode === "Performance" && !draft;
  const hidden = entries.length - initial.size;
  const visible = showAll
    ? entries
    : entries.filter(
        (row) => initial.has(row.indices[0]) || included.has(row.indices[0]),
      );
  function confirm() {
    const verified = entries
      .filter((row) => included.has(row.indices[0]))
      .flatMap((row) => row.indices);
    try {
      const next = saveSet(
        meta.name,
        {
          ...range,
          mode: "Performance",
          automatic: false,
          minimumBars: minimum,
          verified,
        },
        detectDoubles(meta.passages, range, range.minimum),
        localStorage,
        meta.passages,
      );
      set(undefined);
      expand(false);
      onSave(next);
    } catch (e) {
      complain(e);
    }
  }
  return (
    <section className="reviewTracks" aria-label="Set tracklist">
      <header>
        <h3>
          Set tracklist <small>{included.size}</small>
        </h3>
        {verified && <b>Confirmed</b>}
        {hidden > 0 && (
          <button
            className="bare"
            aria-expanded={showAll}
            onClick={() => expand((v) => !v)}
          >
            {showAll ? "Hide omitted" : "Show " + hidden + " omitted"}
          </button>
        )}
      </header>
      {!entries.length ? (
        <p>No tracks reached Master in this range.</p>
      ) : (
        <>
          {!visible.length && (
            <p>All entries were shorter than the minimum time on Master.</p>
          )}
          <ol>
            {visible.map((row) => {
              const track =
                songs.get(row.id) ??
                meta.notes?.tracks.find((t) => t.id === row.id);
              const title = track?.title || "Unknown track";
              return (
                <li
                  key={row.indices[0]}
                  data-omitted={!included.has(row.indices[0])}
                >
                  <input
                    type="checkbox"
                    aria-label={"Include " + title}
                    checked={included.has(row.indices[0])}
                    onChange={(e) => {
                      const next = new Set(included);
                      if (e.target.checked) next.add(row.indices[0]);
                      else next.delete(row.indices[0]);
                      set(next);
                    }}
                  />
                  <button
                    className={"bare " + cssSide(row.side)}
                    aria-label={
                      "Jump to " + title + " at " + clock(row.start, true)
                    }
                    onClick={() =>
                      typeof player === "string"
                        ? void issue("seek", { at: row.start, key: player })
                        : player(row.start)
                    }
                  >
                    <Sleeve id={row.id} skip={!songs.has(row.id)} />
                    <span>
                      <strong data-hint-clip dir="auto">
                        {title}
                      </strong>
                      <span data-hint-clip dir="auto">
                        {track?.artist || "Unknown artist"}
                      </span>
                    </span>
                    <span>
                      <time>{clock(row.start - range.start)}</time>
                      <small>Deck {letter(row.side)}</small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <footer>
            {trackChanges ? (
              <small>Apply or cancel the trim first.</small>
            ) : (
              <small>
                {verified
                  ? "Saved in History"
                  : minimum === 0
                    ? "Any time on Master"
                    : minimum +
                      " " +
                      (minimum === 1 ? "bar" : "bars") +
                      " on Master"}
              </small>
            )}
            {draft && (
              <button className="bare" onClick={() => set(undefined)}>
                Reset
              </button>
            )}
            {!verified && (
              <button
                data-id="verify-set"
                className="primary"
                onClick={confirm}
                disabled={!included.size || trackChanges}
              >
                {range.mode === "Performance"
                  ? "Confirm tracklist"
                  : "Save as set"}
              </button>
            )}
          </footer>
        </>
      )}
    </section>
  );
});
