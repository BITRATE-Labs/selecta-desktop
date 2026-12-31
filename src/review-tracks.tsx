import { creditOf } from "./display-credits";
import { memo, useCallback, useMemo, useState } from "react";
import { Empty } from "./empty";
import {
  complain,
  cssSide,
  issue,
  letter,
  type Review,
  type RoomCard,
  type Song,
} from "./api";
import { recordingClock as clock } from "./mix-labels";
import { Sleeve } from "./cover";
import { detectDoubles } from "./set-analysis";
import { selectedEntries, setEntries } from "./set-entries";
import { saveSet, type SetDraft } from "./set-history";
import type { RangeChoice } from "./review-range";
import { useSetting } from "./settings-store";
import { localStorage } from "./window-storage";
import "./review-tracks.css";

type Props = {
  meta: Pick<Review, "name" | "passages" | "notes">;
  songs: Map<string, Song>;
  range: SetDraft;
  choice?: RangeChoice;
  onSave: (next: SetDraft) => void;
  trackChanges: boolean;
  player: string | ((at: number) => void);
};

type Entry = ReturnType<typeof setEntries>[number];

export function useRecordedTracks(notes: Review["notes"]) {
  const tracks = notes?.tracks;
  return useMemo(() => {
    const byId = new Map<string, RoomCard>();
    for (const t of tracks ?? []) {
      if (!byId.has(t.id)) byId.set(t.id, t);
    }
    return byId;
  }, [tracks]);
}

function TracklistHeading({
  count,
  unique,
  verified,
  hidden,
  showAll,
  toggle,
  choice,
  pending,
}: {
  count: number;
  unique: number;
  verified: boolean;
  hidden: number;
  showAll: boolean;
  toggle: () => void;
  choice?: RangeChoice;
  pending: boolean;
}) {
  const saved = choice?.saved;
  return (
    <div className="tracklistHeading">
      <h3>
        Set tracklist{" "}
        <small>
          {count} {count === 1 ? "entry" : "entries"}
          {unique !== count &&
            " · " + unique + (unique === 1 ? " track" : " tracks")}
        </small>
      </h3>
      {verified && <b>Confirmed</b>}
      {hidden > 0 && (
        <button
          className="bare"
          data-id="omitted-entries"
          aria-expanded={showAll}
          onClick={toggle}
        >
          {showAll ? "Hide omitted" : "Show " + hidden + " omitted"}
        </button>
      )}
      {choice && saved && (
        <div className="tracklistScope">
          <div className="joined" role="group" aria-label="Tracklist range">
            <button
              aria-pressed={!choice.full}
              disabled={pending}
              data-id="saved-range"
              onClick={() => choice.choose(false)}
            >
              Saved range ·{" "}
              {clock(
                saved.end - saved.start,
                saved.end - saved.start < 48000 * 60,
              )}
            </button>
            <button
              aria-pressed={choice.full}
              disabled={pending}
              data-id="full-range"
              onClick={() => choice.choose(true)}
            >
              Full recording · {clock(saved.frames)}
            </button>
          </div>
          <small>
            {choice.full ? "Preview" : "From " + clock(saved.start, true)}
          </small>
        </div>
      )}
    </div>
  );
}

const TrackRow = memo(function TrackRow({
  row,
  songs,
  recorded,
  checked,
  toggle,
  player,
  start,
}: {
  row: Entry;
  songs: Props["songs"];
  recorded: Map<string, RoomCard>;
  checked: boolean;
  toggle: (index: number, checked: boolean) => void;
  player: Props["player"];
  start: number;
}) {
  const file = songs.get(row.id);
  const track = file ? creditOf(file) : recorded.get(row.id);
  const title = track?.title || "Unknown track";
  return (
    <li data-omitted={!checked}>
      <input
        type="checkbox"
        aria-label={"Include " + title}
        checked={checked}
        onChange={(e) => toggle(row.indices[0], e.target.checked)}
      />
      <button
        className={"bare " + cssSide(row.side)}
        aria-label={"Jump to " + title + " at " + clock(row.start, true)}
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
          <time>{clock(row.start - start)}</time>
          <small>Deck {letter(row.side)}</small>
        </span>
      </button>
    </li>
  );
});

function tracklistStatus(
  trackChanges: boolean,
  verified: boolean,
  minimum: number,
) {
  if (trackChanges) return "Apply or cancel the trim first.";
  if (verified) return "Saved in History";
  if (minimum === 0) return "Any time on Master";
  return minimum + " " + (minimum === 1 ? "bar" : "bars") + " on Master";
}

function TracklistActions({
  trackChanges,
  verified,
  minimum,
  reset,
  confirm,
  empty,
  choice,
  range,
}: Pick<Props, "trackChanges" | "choice" | "range"> & {
  verified: boolean;
  minimum: number;
  reset?: () => void;
  confirm: () => void;
  empty: boolean;
}) {
  return (
    <div className="tracklistActions">
      <small>{tracklistStatus(trackChanges, verified, minimum)}</small>
      {reset && (
        <button className="bare" onClick={reset}>
          Reset
        </button>
      )}
      {!verified && (
        <button
          data-id="verify-set"
          className="primary"
          onClick={confirm}
          disabled={empty || trackChanges}
        >
          {choice?.full
            ? "Save full tracklist"
            : range.set === true
              ? "Confirm tracklist"
              : "Save as set"}
        </button>
      )}
    </div>
  );
}

export const ReviewTracks = memo(function ReviewTracks({
  meta,
  songs,
  range,
  choice,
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
  const verified = !!range.verified && range.set === true && !draft;
  const hidden = entries.length - initial.size;
  const pending = !!draft || trackChanges;
  const unique = new Set(
    entries.filter((row) => included.has(row.indices[0])).map((row) => row.id),
  ).size;
  const visible = showAll
    ? entries
    : entries.filter(
        (row) => initial.has(row.indices[0]) || included.has(row.indices[0]),
      );
  const recorded = useRecordedTracks(meta.notes);
  const toggle = useCallback(
    (index: number, checked: boolean) => {
      set((draft) => {
        const next = new Set(draft ?? initial);
        if (checked) next.add(index);
        else next.delete(index);
        return next;
      });
    },
    [initial],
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
          set: true,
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
      <TracklistHeading
        count={included.size}
        unique={unique}
        verified={verified}
        hidden={hidden}
        showAll={showAll}
        toggle={() => expand((v) => !v)}
        choice={choice}
        pending={pending}
      />
      {!entries.length ? (
        <Empty icon="song" name="No tracks on Master in this range" />
      ) : (
        <>
          {!visible.length && (
            <Empty
              small
              icon="song"
              name={
                range.verified
                  ? "No tracks selected"
                  : "All tracks shorter than the minimum"
              }
            />
          )}
          <ol>
            {visible.map((row) => (
              <TrackRow
                key={row.indices[0]}
                row={row}
                songs={songs}
                recorded={recorded}
                checked={included.has(row.indices[0])}
                toggle={toggle}
                player={player}
                start={range.start}
              />
            ))}
          </ol>
          <TracklistActions
            trackChanges={trackChanges}
            verified={verified}
            minimum={minimum}
            reset={draft ? () => set(undefined) : undefined}
            confirm={confirm}
            empty={!included.size}
            choice={choice}
            range={range}
          />
        </>
      )}
    </section>
  );
});
