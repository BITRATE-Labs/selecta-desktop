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
import {
  onePerTrack,
  selectedEntries,
  setEntries,
  trackKey,
} from "./set-entries";
import { saveSet, type SetDraft } from "./set-history";
import type { RangeChoice } from "./review-range";
import { setSetting, useSetting } from "./settings-store";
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
type Row = { first: Entry; plays: Entry[] };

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
  repeats,
  again,
  choice,
  pending,
}: {
  count: number;
  unique: number;
  verified: boolean;
  hidden: number;
  showAll: boolean;
  toggle: () => void;
  /** Plays beyond the first of a track. */
  repeats: number;
  again: boolean;
  choice?: RangeChoice;
  pending: boolean;
}) {
  const saved = choice?.saved;
  return (
    <div className="tracklistHeading">
      <h3>
        Set tracklist{" "}
        <small>
          {unique !== count && count + " plays · "}
          {unique + (unique === 1 ? " track" : " tracks")}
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
      {repeats > 0 && (
        <button
          className="bare"
          data-id="repeated-tracks"
          aria-expanded={again}
          onClick={() => setSetting("record.repeats", !again)}
        >
          {again
            ? "Hide repeats"
            : "Show " + repeats + (repeats === 1 ? " repeat" : " repeats")}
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
  row: shown,
  songs,
  recorded,
  checked,
  toggle,
  player,
  start,
}: {
  row: Row;
  songs: Props["songs"];
  recorded: Map<string, RoomCard>;
  checked: boolean;
  toggle: (row: Row, checked: boolean) => void;
  player: Props["player"];
  start: number;
}) {
  const row = shown.first;
  const file = songs.get(row.id);
  const track = file ? creditOf(file) : recorded.get(row.id);
  const title = track?.title || "Unknown track";
  return (
    <li data-omitted={!checked}>
      <input
        type="checkbox"
        aria-label={"Include " + title}
        checked={checked}
        onChange={(e) => toggle(shown, e.target.checked)}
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
  const pending = !!draft || trackChanges;
  const again = useSetting("record.repeats");
  const recorded = useRecordedTracks(meta.notes);
  const tracks = useMemo(
    () =>
      onePerTrack(
        entries,
        (id) => {
          const file = songs.get(id);
          return trackKey(id, file ? creditOf(file) : recorded.get(id));
        },
        (row) => initial.has(row.indices[0]),
      ),
    [entries, songs, recorded, initial],
  );
  const rows = useMemo(
    () =>
      again ? entries.map((row) => ({ first: row, plays: [row] })) : tracks,
    [again, entries, tracks],
  );
  const has = (set: Set<number>, row: Row) =>
    row.plays.some((play) => set.has(play.indices[0]));
  const hidden = rows.filter((row) => !has(initial, row)).length;
  const unique = tracks.filter((row) => has(included, row)).length;
  const repeats =
    initial.size - tracks.filter((row) => has(initial, row)).length;
  const visible = showAll
    ? rows
    : rows.filter((row) => has(initial, row) || has(included, row));
  const toggle = useCallback(
    ({ first, plays }: Row, checked: boolean) => {
      set((draft) => {
        const next = new Set(draft ?? initial);
        for (const { indices } of plays)
          if (!checked) next.delete(indices[0]);
          else if (indices === first.indices || initial.has(indices[0]))
            next.add(indices[0]);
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
        count={again ? included.size : unique}
        unique={unique}
        verified={verified}
        hidden={hidden}
        showAll={showAll}
        toggle={() => expand((v) => !v)}
        repeats={repeats}
        again={again}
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
                key={row.first.indices[0]}
                row={row}
                songs={songs}
                recorded={recorded}
                checked={has(included, row)}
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
