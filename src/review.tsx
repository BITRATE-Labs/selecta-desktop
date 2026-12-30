import { localStorage } from "./window-storage.ts";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useReplayScrub } from "./replay-scrub";
import { masterFallback, replayTransport } from "./replay-transport";
import { laneCount } from "./deck-coverage";
import {
  type Snapshot,
  type Listen,
  sides,
  type Review,
  type Moment,
  type Song,
  send,
  issue,
  complain,
  roleName,
} from "./api";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import { SetEditor } from "./set-editor";
import { saveSet, type SetDraft } from "./set-history";
import { useReviewRange } from "./review-range";
import { detectDoubles, mainSet } from "./set-analysis";
import { Tracklist } from "./tracklist";
import { ReviewTracks, useRecordedTracks } from "./review-tracks";
import { ReviewChart } from "./review-chart";
import { ReviewInspectors } from "./review-inspectors";
import { SoundCloudSet } from "./soundcloud-set";
import { displayTitle, RecordingTitle } from "./recording-title";
import { ClipEditor } from "./clip-editor";
import { recordingClock as clock } from "./mix-labels";
import { type Layout } from "./layout";
const ReviewTitle = memo(RecordingTitle);
type Seek = (at: number) => void;

function ReplayControls({
  r,
  scrub,
  complete,
  range,
  running,
}: {
  r: Listen;
  scrub: ReturnType<typeof useReplayScrub>;
  complete: boolean;
  range: SetDraft;
  running: boolean;
}) {
  const { listen, time } = scrub;
  const { displayed } = r.inspect;
  const transport = replayTransport(r, range, running);
  return (
    <>
      <button
        ref={listen}
        disabled={!complete}
        onClick={() => issue("listen", { key: r.key })}
        aria-keyshortcuts="Space"
        data-hint={transport.action + " · Space"}
        data-id="listen"
      >
        <Icon name={r.playing ? "pause" : "play"} size={13} fill />
        {transport.action}
      </button>
      <div className="readouts">
        <strong>
          <span ref={time} data-id="replay-clock" /> /{" "}
          {clock(range.frames, true)}
        </strong>
        <small className="scrubHint">Hold 1s to preview</small>
        {transport.notice ? (
          <small
            role={transport.error ? "alert" : "status"}
            className={transport.error ? "bad" : undefined}
          >
            {transport.notice}
          </small>
        ) : (
          <small>
            {displayed
              ? "Controls shown at " + clock(displayed.at, true)
              : "Showing audio values"}
          </small>
        )}
      </div>
    </>
  );
}

function recordingDescription(meta: Review, cursor: number) {
  if (meta.timeline_error)
    return (
      <small role="alert" className="bad">
        {meta.timeline_error}
      </small>
    );
  if (meta.timeline_loading)
    return <small role="status">Loading timeline…</small>;
  const leaders = meta.notes?.leaders;
  const leader = leaders?.findLast(([at]) => at <= cursor)?.[1] ?? "system";
  return (
    <small>
      Offline review
      {meta.info.actor !== "solo" && (
        <> · Saved by {roleName(meta.info.actor, meta.notes)}</>
      )}
      {leaders?.length ? <> · Leader · {roleName(leader, meta.notes)}</> : null}
    </small>
  );
}

function useReviewTrim(meta: Review, key: string) {
  const { range, select: rangeChoice, saveRange } = useReviewRange(meta);
  const total = meta.info.frames;
  const [trim, setTrim] = useState<{ start: number; end: number }>();
  const trimmed = range.start !== 0 || range.end !== total;
  useEffect(() => {
    if (!total) return;
    void issue("review_range", {
      key,
      start: range.start,
      end: range.end,
      focus:
        trimmed &&
        (meta.favorite == null ||
          meta.favorite < range.start ||
          meta.favorite >= range.end),
    });
  }, [key, range.start, range.end, total, trimmed, meta.favorite]);
  function applyTrim() {
    if (!trim) return;
    const next = { ...range, ...trim, verified: undefined, automatic: false };
    try {
      saveSet(
        meta.name,
        next,
        detectDoubles(meta.passages, next, next.minimum),
        localStorage,
        meta.passages,
      );
      saveRange(next);
      setTrim(undefined);
    } catch (e) {
      complain(e);
    }
  }
  return { range, rangeChoice, saveRange, trim, setTrim, applyTrim, trimmed };
}

function TrimControls({
  meta,
  cursor,
  goto,
  slider,
  trim,
  setTrim,
  applyTrim,
}: {
  meta: Review;
  cursor: number;
  goto: Seek;
  slider: ReturnType<typeof useReplayScrub>["slider"];
} & Pick<ReturnType<typeof useReviewTrim>, "trim" | "setTrim" | "applyTrim">) {
  if (!trim) return null;
  const total = meta.info.frames;
  return (
    <div className="reviewTrim">
      <strong>Set · {clock(trim.end - trim.start, true)}</strong>
      <button onClick={() => goto(trim.start)}>
        In {clock(trim.start, true)}
      </button>
      <button
        disabled={cursor >= trim.end}
        onClick={() =>
          setTrim({
            ...trim,
            start: slider.current?.valueAsNumber ?? cursor,
          })
        }
      >
        Set start here
      </button>
      <button
        onClick={() => goto(Math.max(trim.start, trim.end - 5 * 48000))}
        data-hint="Jump to the last five seconds"
      >
        Out {clock(trim.end, true)}
      </button>
      <button
        disabled={cursor <= trim.start}
        onClick={() =>
          setTrim({
            ...trim,
            end: slider.current?.valueAsNumber ?? cursor,
          })
        }
      >
        Set end here
      </button>
      <button
        disabled={!meta.passages.length}
        data-hint="Longest stretch of mixing"
        onClick={() => setTrim(mainSet(meta.passages, total))}
      >
        Main set
      </button>
      <button onClick={() => setTrim({ start: 0, end: total })}>
        Full recording
      </button>
      <button onClick={() => setTrim(undefined)}>Cancel</button>
      <button
        className="primary"
        disabled={trim.start >= trim.end}
        onClick={applyTrim}
      >
        Save trim
      </button>
    </div>
  );
}

function useReviewNotes(key: string, initial: Moment[]) {
  const [points, mark] = useState(initial);
  const [draft, writing] = useState<{ at: number; note: string } | null>(null);
  const [saving, savingNow] = useState(false);
  const favorites = useMemo(
    () => new Set(points.filter((m) => m.favorite).map((m) => m.at)),
    [points],
  );
  const editNote = useCallback(
    (at: number) =>
      writing({ at, note: points.find((m) => m.at === at)?.note ?? "" }),
    [points],
  );
  const update = useCallback(
    async (
      at: number,
      patch: { note: string } | { favorite: boolean } | { flagged: boolean },
    ) => {
      savingNow(true);
      try {
        const updated = await send<Moment[]>("moment", {
          key,
          at,
          ...patch,
        });
        mark(updated);
        if ("flagged" in patch) {
          complain(patch.flagged ? "Flag added" : "Flag removed");
        } else if ("note" in patch) {
          writing(null);
          complain(patch.note.trim() ? "Note saved" : "Note removed");
        } else
          complain(
            patch.favorite
              ? "Favorite marked at " + clock(at, true)
              : "Favorite removed",
          );
      } catch (e) {
        complain(e);
      } finally {
        savingNow(false);
      }
    },
    [key],
  );
  return { draft, writing, saving, editNote, update, points, favorites };
}

const NoteEditor = memo(function NoteEditor({
  draft,
  writing,
  saving,
  editNote,
  update,
  points,
  goto,
}: ReturnType<typeof useReviewNotes> & { goto: Seek }) {
  if (!draft) return null;
  return (
    <Pop
      title="Notes and favorites"
      close={() => writing(null)}
      dismissal="explicit"
    >
      <form
        className="takeNotes"
        onSubmit={(e) => {
          e.preventDefault();
          void update(draft.at, { note: draft.note });
        }}
      >
        <label htmlFor="momentText">
          Note at <strong>{clock(draft.at, true)}</strong>
        </label>
        <input
          id="momentText"
          type="text"
          data-id="noteText"
          autoFocus
          placeholder="Note"
          maxLength={400}
          value={draft.note}
          onChange={(e) => writing({ ...draft, note: e.target.value })}
        />
        <div className="noteActions">
          <span className="grow" />
          {!!points.find((m) => m.at === draft.at)?.note && (
            <button
              type="button"
              disabled={saving}
              onClick={() => update(draft.at, { note: "" })}
            >
              Remove note
            </button>
          )}
          <button
            type="submit"
            className="on"
            disabled={!draft.note.trim() || saving}
            data-id="saveNote"
          >
            Save note
          </button>
        </div>
      </form>
      <div className="noteList">
        {points.map((point, i) => (
          <div key={point.at}>
            <button
              type="button"
              className="noteJump"
              data-id={"moment" + i}
              data-flagged={point.flagged || undefined}
              onClick={() => {
                goto(point.at);
                writing(null);
              }}
            >
              <Icon
                name={
                  point.flagged
                    ? "checkpoint"
                    : point.favorite
                      ? "star"
                      : "note"
                }
                fill={point.flagged || point.favorite}
                size={15}
              />
              <b>{clock(point.at, true)}</b>
              <span>
                {point.note ||
                  (point.flagged ? "Flagged during set" : "Favorite")}
              </span>
            </button>
            {point.flagged && (
              <button
                type="button"
                disabled={saving}
                data-id={"unflag-" + point.at}
                onClick={() => update(point.at, { flagged: false })}
              >
                Remove flag
              </button>
            )}
            <button
              type="button"
              onClick={() => editNote(point.at)}
              data-id={"noteEdit" + i}
            >
              {point.note ? "Edit" : "Add note"}
            </button>
          </div>
        ))}
      </div>
    </Pop>
  );
});

function ExportButton({ loading }: { loading?: boolean }) {
  const [busy, set] = useState(false);
  async function exportCSV() {
    set(true);
    try {
      const path = await send<string>("export");
      complain("Timeline, actions and entries saved in Exports · " + path);
    } catch (e) {
      complain(e);
    } finally {
      set(false);
    }
  }
  return (
    <button disabled={busy || loading} onClick={exportCSV}>
      <Icon name="export" size={15} />
      {busy ? "Writing…" : "Export CSV"}
    </button>
  );
}

type ReviewProps = {
  s: Snapshot;
  meta: Review;
  songs: Map<string, Song>;
};

function ReviewHeader({
  s,
  meta,
  songs,
  scrub,
  expanded,
  expand,
  selection,
  notes,
}: ReviewProps & {
  scrub: ReturnType<typeof useReplayScrub>;
  expanded: boolean;
  expand: (expanded: boolean) => void;
  selection: ReturnType<typeof useReviewTrim>;
  notes: ReturnType<typeof useReviewNotes>;
}) {
  const r = s.review!;
  const { range, rangeChoice, saveRange, trim, setTrim, trimmed } = selection;
  const { favorites, editNote, update, saving } = notes;
  const favorite = favorites.has(r.cursor);
  const favoriteHere = () => update(r.cursor, { favorite: !favorite });
  const [editingSet, editSet] = useState(false);
  const [sharing, share] = useState(false);
  const [publishing, soundcloud] = useState(false);
  const [clipAt, cut] = useState<number>();
  const loading = !meta.info.frames || meta.timeline_loading;
  return (
    <>
      <div className="reviewLine">
        <div>
          <h2>
            <ReviewTitle key={meta.name} take={meta} />
          </h2>
          {recordingDescription(meta, r.cursor)}
        </div>
        <button
          data-id="expand-review"
          aria-pressed={expanded}
          onClick={() => expand(!expanded)}
        >
          {expanded ? "Show decks" : "Expand review"}
        </button>
        <ReplayControls
          r={r}
          scrub={scrub}
          complete={meta.complete}
          range={range}
          running={s.audio.running}
        />
        <button onClick={favoriteHere} data-id="favorite" disabled={saving}>
          <Icon name="star" size={15} fill={favorite} />
          {favorite ? "Unmark" : "Favorite here"}
        </button>
        <button data-id="notes" onClick={() => editNote(r.cursor)}>
          <Icon name="note" size={15} /> Notes
        </button>
        <button
          disabled={loading}
          aria-pressed={!!trim}
          className={trim ? "on" : ""}
          onClick={() =>
            setTrim(trim ? undefined : { start: range.start, end: range.end })
          }
        >
          Trim
        </button>
        <button
          data-id="edit-set"
          disabled={loading}
          onClick={() => editSet(true)}
        >
          Edit set
        </button>
        <button
          data-id="tracklist"
          disabled={!meta.passages.length}
          onClick={() => share(true)}
        >
          <Icon name="playlist" size={16} /> Share tracklist
        </button>
        <button
          data-id="clip-review"
          disabled={!meta.info.wav && !meta.complete}
          onClick={() => cut(r.cursor)}
        >
          <Icon name="cut" size={16} />
          Clip
        </button>
        {"__TAURI_INTERNALS__" in window && (
          <button
            data-agent-secret=""
            data-id="soundcloud-review"
            disabled={loading}
            onClick={() => soundcloud(true)}
          >
            SoundCloud
          </button>
        )}
        <ExportButton loading={meta.timeline_loading} />
      </div>
      {publishing && (
        <SoundCloudSet
          take={meta}
          title={displayTitle(meta)}
          range={trim ?? rangeChoice?.saved ?? range}
          close={() => soundcloud(false)}
        />
      )}
      {clipAt !== undefined && (
        <ClipEditor
          s={s}
          name={meta.name}
          at={clipAt}
          close={() => cut(undefined)}
        />
      )}
      {editingSet && (
        <SetEditor
          audio={s.audio}
          meta={meta}
          songs={songs}
          initial={{ ...range, ...trim }}
          close={() => editSet(false)}
          saved={(next, tracklist) => {
            setTrim(undefined);
            saveRange(next);
            editSet(false);
            share(tracklist);
          }}
        />
      )}
      {sharing && (
        <Tracklist
          range={trimmed ? range : undefined}
          verified={range.verified}
          key={meta.name}
          meta={meta}
          songs={songs}
          close={() => share(false)}
        />
      )}
    </>
  );
}

export function Timeline({
  s,
  meta,
  songs,
  layout,
}: ReviewProps & { layout: Layout }) {
  const r = s.review!;
  const [expanded, expand] = useState(false);
  const selection = useReviewTrim(meta, r.key);
  const { range, rangeChoice, saveRange, trim, setTrim, applyTrim } = selection;
  const notes = useReviewNotes(meta.name, meta.moments);
  const total = meta.info.frames;
  const fallback = masterFallback(meta);
  const scrub = useReplayScrub(r, total);
  const { line, slider, chart } = scrub;
  const recorded = useRecordedTracks(meta.notes);
  const name = useCallback(
    (id: string) =>
      songs.get(id)?.title ?? recorded.get(id)?.title ?? "Missing edit",
    [songs, recorded],
  );
  const goto = useCallback(
    (at: number) => issue("seek", { at, key: r.key }),
    [r.key],
  );
  const lanes = useMemo(
    () =>
      sides.slice(
        0,
        laneCount(
          4,
          meta.passages.map((p) => p.side),
        ),
      ),
    [meta.passages],
  );
  return (
    <section
      className="timeline"
      data-expanded={expanded}
      data-pending={meta.timeline_loading}
    >
      <ReviewHeader
        s={s}
        meta={meta}
        songs={songs}
        scrub={scrub}
        expanded={expanded}
        expand={expand}
        notes={notes}
        selection={selection}
      />
      <NoteEditor {...notes} goto={goto} />
      {fallback && <small className="recordedMaster">{fallback}</small>}
      {!meta.complete && (
        <p className="bad">
          {meta.missing_parts
            ? "Some Studio stems are missing. Prepare those tracks again to hear the mix."
            : "Original tracks are missing. Re-import them to hear the mix."}
        </p>
      )}
      <TrimControls
        meta={meta}
        cursor={r.cursor}
        goto={goto}
        slider={slider}
        trim={trim}
        setTrim={setTrim}
        applyTrim={applyTrim}
      />
      <ReviewChart
        meta={meta}
        lanes={lanes}
        name={name}
        points={notes.points}
        visible={trim ?? range}
        goto={goto}
        line={line}
        chart={chart}
        slider={slider}
      />
      <div className="reviewDetails">
        {!meta.timeline_loading && !meta.timeline_error && (
          <ReviewTracks
            key={[meta.name, range.start, range.end, range.mode].join("/")}
            meta={meta}
            songs={songs}
            range={range}
            choice={rangeChoice}
            player={r.key}
            onSave={saveRange}
            trackChanges={!!trim}
          />
        )}
        <ReviewInspectors
          r={r}
          meta={meta}
          layout={layout}
          lanes={lanes}
          name={name}
          goto={goto}
        />
      </div>
    </section>
  );
}
