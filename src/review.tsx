import { localStorage } from "./window-storage.ts";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { firstAfter } from "./transport-view";
import { useReplayScrub } from "./replay-scrub";
import { masterFallback, replayTransport } from "./replay-transport";
import { fxDestination, laneCount } from "./deck-coverage";
import {
  type Snapshot,
  type Listen,
  type Side,
  sides,
  cssSide,
  channelLevel,
  type Review,
  type Moment,
  type Event,
  type Song,
  db,
  letter,
  send,
  issue,
  complain,
  roleName,
  effects,
  fxNames,
} from "./api";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import { SetEditor } from "./set-editor";
import { saveSet, type SetDraft } from "./set-history";
import { useReviewRange } from "./review-range";
import { detectDoubles, mainSet } from "./set-analysis";
import { Tracklist } from "./tracklist";
import { ReviewTracks } from "./review-tracks";
import { SoundCloudSet } from "./soundcloud-set";
import { displayTitle, RecordingTitle } from "./recording-title";
import { ClipEditor } from "./clip-editor";
import {
  beatNames,
  lengths,
  partNames,
  recordingClock as clock,
} from "./mix-labels";
import { padEffects, keyboardNotes } from "./music";
import { type Layout } from "./layout";
const partGain = (op: string) =>
  op === "high"
    ? "Vocal"
    : op === "mid"
      ? "Inst"
      : op === "low"
        ? "Drums"
        : null;
const partMove = (e: Event) =>
  !!e.change.partner ||
  ["parts", "part_eq", "fx_parts"].includes(e.change.op) ||
  !!(e.partEq && partGain(e.change.op));
const bassMove = (e: Event) => e.change.op === "low" && !e.partEq;
const performanceOps = new Set([
  "beat_on",
  "beat_select",
  "beat_target",
  "beat_time",
  "beat_depth",
  "select_fx",
  "color",
  "sample",
  "sample_level",
  "pad_fx",
  "keyboard",
  "transpose",
  "beat_jump",
  "loop",
  "cue_loop",
  "resize_loop",
]);
function describeMove(e: Event, notes: Review["notes"], partEq = e.partEq) {
  const { op: k, value, side } = e.change;
  const prefix = roleName(e.who, notes) + " · ";
  const paired = e.change.partner && !["split", "copy_deck"].includes(k);
  const deck =
    prefix +
    (paired ? letter(side & ~2) + " + " + letter(side | 2) : letter(side)) +
    " ";
  const signed = (n: number) => (n > 0 ? "+" : "") + n;
  const slot = Math.abs(value) - 1;
  const action = value > 0 ? "" : "release ";
  const gain = partEq && partGain(k);
  if (gain) return deck + gain + " level " + value.toFixed(2);
  switch (k) {
    case "parts":
      return deck + "parts · " + partNames(value);
    case "part_eq":
      return deck + (value ? "Part EQ" : "Band EQ");
    case "fx_parts":
      return prefix + "Deck FX · " + partNames(value);
    case "split":
      return (
        deck +
        "moved " +
        partNames(value) +
        " → " +
        letter(e.change.destination ?? side ^ 2)
      );
    case "copy_deck":
      return (
        deck +
        "copied → " +
        letter(e.change.destination ?? side ^ 1) +
        " · paused"
      );
    case "beat_on":
      return prefix + "Beat FX " + (value ? "on" : "off");
    case "beat_select":
      return prefix + "Beat FX · " + beatNames[value];
    case "beat_target":
      return prefix + "Beat FX → " + fxDestination(value, sides.length);
    case "beat_time":
      return prefix + "Beat FX · " + lengths[value] + " beat";
    case "beat_depth":
      return prefix + "Beat FX depth " + value.toFixed(2);
    case "sample_level":
      return prefix + "Sampler level " + value.toFixed(2);
    case "sample":
      if (e.change.cut)
        return (
          prefix +
          "Play pad " +
          value +
          " · " +
          clock(e.change.cut.start, true) +
          " to " +
          clock(e.change.cut.end, true)
        );
      return (
        prefix +
        (slot < 0
          ? "Stop samples"
          : value > 0
            ? "Pad " + (slot + 1) + " · No sample"
            : "Stop pad " + (slot + 1))
      );
    case "pad_fx":
      return (
        deck +
        (slot < 0
          ? "end pad FX"
          : action +
            padEffects[Math.floor(slot / 16) * 8 + (slot % 8)] +
            (slot & 8 ? " ×4" : ""))
      );
    case "transpose":
      return deck + "key " + signed(value);
    case "keyboard":
      return (
        deck +
        (slot < 0
          ? "end keyboard"
          : action + "key " + signed(keyboardNotes[slot]))
      );
    case "wheel":
      return deck + "jog " + signed(Math.round(value / 48)) + " ms";
    case "slip":
    case "reverse":
    case "touch":
    case "lock":
      return deck + k + " " + (value ? "on" : "off");
  }
  if (k === "select_fx")
    return (
      roleName(e.who, notes) +
      " · Color FX · " +
      fxNames[effects[e.change.value]]
    );
  return (
    (["cross", "master", "resume"].includes(k) ? prefix : deck) +
    (k === "beat_jump"
      ? "jump " + (e.change.value > 0 ? "+" : "") + e.change.value + " beats"
      : k === "cue_loop"
        ? "saved loop"
        : k.replaceAll("_", " ")) +
    ([
      "fader",
      "color",
      "low",
      "mid",
      "high",
      "pitch",
      "master",
      "cross",
      "trim",
    ].includes(k)
      ? " " + e.change.value.toFixed(2)
      : "")
  );
}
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

function Inspector({
  title,
  id,
  children,
}: {
  title: string;
  id?: string;
  children: () => ReactNode;
}) {
  const [open, show] = useState(false);
  return (
    <details onToggle={(e) => show(e.currentTarget.open)}>
      <summary data-id={id}>{title}</summary>
      {open && children()}
    </details>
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

export function Timeline({
  s,
  meta,
  songs,
  layout,
}: {
  layout: Layout;
  s: Snapshot;
  meta: Review;
  songs: Map<string, Song>;
}) {
  const r = s.review!,
    { sound, row, last } = r.inspect;
  const [filter, choose] = useState("all");
  const [busy, set] = useState(false);
  const [editingSet, editSet] = useState(false);
  const [expanded, expand] = useState(false);
  const { range, select: rangeChoice, saveRange } = useReviewRange(meta);
  const [sharing, share] = useState(false);
  const [publishing, soundcloud] = useState(false);
  const [clipAt, cut] = useState<number>();
  const label = (e: Event, partEq = e.partEq) =>
    describeMove(e, meta.notes, partEq);
  const total = meta.info.frames;
  const fallback = masterFallback(meta);
  const scrub = useReplayScrub(r, total);
  const { line, slider, chart } = scrub;
  const [trim, setTrim] = useState<{ start: number; end: number }>();
  const visible = trim ?? range;
  const trimmed = range.start !== 0 || range.end !== total;
  useEffect(() => {
    if (!total) return;
    void issue("review_range", {
      key: r.key,
      start: range.start,
      end: range.end,
      focus:
        trimmed &&
        (meta.favorite == null ||
          meta.favorite < range.start ||
          meta.favorite >= range.end),
    });
  }, [r.key, range.start, range.end, total, trimmed, meta.favorite]);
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
  const [edit, pick] = useState("");
  const [points, mark] = useState(meta.moments);
  const [draft, writing] = useState<{ at: number; note: string } | null>(null);
  const [saving, savingNow] = useState(false);
  const favorite = points.some((m) => m.at === r.cursor && m.favorite);
  const editNote = (at: number) =>
    writing({ at, note: points.find((m) => m.at === at)?.note ?? "" });
  const name = (id: string) =>
    songs.get(id)?.title ??
    meta.notes?.tracks.find((t) => t.id === id)?.title ??
    "Missing edit";

  const [pickedSide, select] = useState<Side>();
  const side = useMemo<Side>(
    () =>
      pickedSide ??
      (meta.passages.some((p) => p.side === 1)
        ? 1
        : (meta.passages[0]?.side ?? 0)),
    [pickedSide, meta.passages],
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
  const { clicks, edits, audible } = useMemo(() => {
    const clicks = meta.passages.filter((p) => p.side === side);
    return {
      clicks,
      edits: [...new Set(clicks.map((p) => p.id))],
      audible: clicks.reduce((a, p) => a + (p.end - p.start), 0),
    };
  }, [meta.passages, side]);
  const matches = useMemo(
    () => (edit ? clicks.filter((p) => p.id === edit) : clicks),
    [clicks, edit],
  );
  const current = matches.findLastIndex((p) => p.start <= r.cursor);
  const active = current >= 0 && r.cursor < matches[current].end;
  const previousEntry = matches[active ? current - 1 : current];
  const nextEntry = matches[current + 1];
  const bass = useMemo(() => meta.events.filter(bassMove), [meta.events]);
  const previous = bass[firstAfter(bass, r.cursor - 1) - 1];
  const next = bass[firstAfter(bass, r.cursor)];
  const pct = (x: number) => (100 * x) / total + "%";
  const goto = (at: number) => issue("seek", { at, key: r.key });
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
  const update = async (
    at: number,
    patch: { note: string } | { favorite: boolean } | { flagged: boolean },
  ) => {
    savingNow(true);
    try {
      const updated = await send<Moment[]>("moment", {
        key: meta.name,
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
  };
  const favoriteHere = () => update(r.cursor, { favorite: !favorite });
  const rows = useMemo(() => {
    if (filter === "all") return meta.events;
    if (filter === "low") return bass;
    return meta.events.filter(
      (e) =>
        e.change.op === filter ||
        (filter === "layers" && partMove(e)) ||
        (filter === "performance" &&
          (performanceOps.has(e.change.op) || partMove(e))),
    );
  }, [filter, meta.events, bass]);
  const split = firstAfter(rows, r.cursor);
  const nearby = rows.slice(Math.max(0, split - 4), split + 3);
  return (
    <section
      className="timeline"
      data-expanded={expanded}
      data-pending={meta.timeline_loading}
    >
      <div className="reviewLine">
        <div>
          <h2>
            <RecordingTitle key={meta.name} take={meta} />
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
          disabled={!total || meta.timeline_loading}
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
          disabled={!total || meta.timeline_loading}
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
            disabled={meta.timeline_loading || !total}
            onClick={() => soundcloud(true)}
          >
            SoundCloud
          </button>
        )}
        <button disabled={busy || meta.timeline_loading} onClick={exportCSV}>
          <Icon name="export" size={15} />
          {busy ? "Writing…" : "Export CSV"}
        </button>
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
          range={range.start || range.end !== total ? range : undefined}
          verified={range.verified}
          key={meta.name}
          meta={meta}
          songs={songs}
          close={() => share(false)}
        />
      )}
      {draft && (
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
      )}
      {fallback && <small className="recordedMaster">{fallback}</small>}
      {!meta.complete && (
        <p className="bad">
          {meta.missing_parts
            ? "Some Studio stems are missing. Prepare those tracks again to hear the mix."
            : "Original tracks are missing. Re-import them to hear the mix."}
        </p>
      )}
      {trim && (
        <div className="reviewTrim">
          <strong>Set · {clock(visible.end - visible.start, true)}</strong>
          <button onClick={() => goto(visible.start)}>
            In {clock(visible.start, true)}
          </button>
          {trim && (
            <button
              disabled={r.cursor >= trim.end}
              onClick={() =>
                setTrim({
                  ...trim,
                  start: slider.current?.valueAsNumber ?? r.cursor,
                })
              }
            >
              Set start here
            </button>
          )}
          <button
            onClick={() =>
              goto(Math.max(visible.start, visible.end - 5 * 48000))
            }
            data-hint="Jump to the last five seconds"
          >
            Out {clock(visible.end, true)}
          </button>
          {trim && (
            <>
              <button
                disabled={r.cursor <= trim.start}
                onClick={() =>
                  setTrim({
                    ...trim,
                    end: slider.current?.valueAsNumber ?? r.cursor,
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
            </>
          )}
        </div>
      )}
      <div className="scrub">
        <div className="laneLabels">
          {lanes.map((i) => (
            <b className={cssSide(i)} key={i}>
              {letter(i)}
            </b>
          ))}
        </div>
        <div
          className="lanes"
          style={{ height: lanes.length * 10 }}
          ref={chart}
        >
          {meta.passages.map((p, i) => (
            <span
              key={i}
              data-hint={
                letter(p.side) +
                " · " +
                name(p.id) +
                " · " +
                clock(p.start, true) +
                " to " +
                clock(p.end, true)
              }
              className={cssSide(p.side)}
              style={{
                left: pct(p.start),
                width: pct(p.end - p.start),
                top: 1 + p.side * 10,
              }}
            />
          ))}
          {visible.start > 0 && (
            <div
              className="outsideSet"
              style={{
                left: 0,
                width: pct(visible.start),
                borderRightWidth: 2,
              }}
            />
          )}
          {visible.end < total && (
            <div
              className="outsideSet"
              style={{
                right: 0,
                width: pct(total - visible.end),
                borderLeftWidth: 2,
              }}
            />
          )}
          {points.map((m) => (
            <button
              key={m.at}
              className={
                "savedPoint" +
                (m.flagged ? " hasFlag" : m.favorite ? "" : " hasNote")
              }
              data-id={m.flagged ? "flag-" + m.at : undefined}
              aria-label={
                "Jump to " +
                (m.flagged ? "flag" : m.favorite ? "favorite" : "note") +
                " at " +
                clock(m.at, true)
              }
              data-hint={
                clock(m.at, true) +
                (m.note
                  ? " · " + m.note
                  : m.flagged
                    ? " · Flag"
                    : " · Favorite")
              }
              style={{ left: pct(m.at) }}
              onClick={(e) => {
                e.stopPropagation();
                goto(m.at);
              }}
            >
              <Icon
                name={m.flagged ? "checkpoint" : m.favorite ? "star" : "note"}
                size={13}
                fill={m.favorite || m.flagged}
              />
            </button>
          ))}
          <div className="replayLineClip">
            <i ref={line} data-id="replay-needle" />
          </div>
        </div>
        <input
          type="range"
          aria-label="Replay time"
          data-id="replay-slider"
          ref={slider}
          defaultValue={0}
          min={0}
          max={total - 1}
        />
      </div>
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
        <div className="audit">
          <Inspector title="Deck entries" id="entry-details">
            {() => (
              <>
                <div className="passages">
                  <div className="joined" role="group" aria-label="Deck">
                    {lanes.map((i) => (
                      <button
                        data-id={"entries" + i}
                        key={i}
                        className={cssSide(i)}
                        aria-pressed={side === i}
                        onClick={() => {
                          select(i);
                          pick("");
                        }}
                      >
                        {" "}
                        {letter(i)}{" "}
                      </button>
                    ))}
                  </div>
                  {edits.length > 1 && (
                    <select
                      aria-label={
                        "Filter deck " + letter(side) + " entries by track"
                      }
                      value={edit}
                      onChange={(e) => pick(e.target.value)}
                    >
                      <option value="">All tracks</option>
                      {edits.map((id) => (
                        <option key={id} value={id}>
                          {name(id)}
                        </option>
                      ))}
                    </select>
                  )}
                  {!matches.length ? (
                    <small>No entries on Master</small>
                  ) : (
                    <div className="entryNavigation">
                      <button
                        aria-label="Previous entry"
                        disabled={!previousEntry}
                        onClick={() =>
                          previousEntry && goto(previousEntry.start)
                        }
                      >
                        ‹
                      </button>
                      <select
                        value={active ? current : ""}
                        aria-label="Jump to deck entry"
                        data-id="deck-entry"
                        onChange={(e) =>
                          goto(matches[Number(e.target.value)].start)
                        }
                      >
                        {!active && (
                          <option disabled value="">
                            Jump to entry ({matches.length})
                          </option>
                        )}
                        {matches.map((p, i) => (
                          <option key={i} value={i}>
                            {clock(p.start, true)} · {name(p.id)}
                          </option>
                        ))}
                      </select>
                      <button
                        aria-label="Next entry"
                        disabled={!nextEntry}
                        onClick={() => nextEntry && goto(nextEntry.start)}
                      >
                        ›
                      </button>
                    </div>
                  )}
                </div>
                {!!audible && (
                  <small>
                    Deck {letter(side)} · {clock(audible)} on Master
                  </small>
                )}
              </>
            )}
          </Inspector>
          {layout.measurements && (
            <Inspector title="Measured sound">
              {() => (
                <div className="measurementTable">
                  <div className="split">
                    <small>
                      Master {db(row.levels.master)} · ×
                      {sound.master.toFixed(2)} · cross {sound.cross.toFixed(2)}{" "}
                      · FX {fxNames[sound.fx]}
                      {sound.beat_fx?.on &&
                        " · " +
                          beatNames[sound.beat_fx.effect] +
                          " → " +
                          fxDestination(sound.beat_fx.target, sides.length)}
                      {(sound.beat_fx?.parts ?? 7) !== 7 &&
                        " · Deck FX on " + partNames(sound.beat_fx!.parts!)}
                      {!!row.levels.sampler &&
                        " · Sampler " + db(row.levels.sampler)}
                    </small>
                  </div>
                  <table>
                    <colgroup>
                      <col style={{ width: "9%" }} />
                      <col style={{ width: "18%" }} />
                      <col span={6} />
                      <col style={{ width: "16%" }} />
                    </colgroup>
                    <thead>
                      <tr>
                        {[
                          "Deck",
                          "Position",
                          "Trim",
                          "Bass",
                          "Mid",
                          "High",
                          "Fader",
                          "Color",
                          "Post",
                        ].map((k) => (
                          <th key={k}>{k}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sound.decks.map((d, i) => (
                        <tr key={i}>
                          <td>
                            {letter(i)} {d.playing ? "▶" : "Ⅱ"}
                          </td>
                          <td>{clock(d.pos, true)}</td>
                          {[d.trim, d.low, d.mid, d.high, d.fader, d.color].map(
                            (x, k) => (
                              <td
                                key={k}
                                data-hint={
                                  d.part_eq
                                    ? [
                                        "Trim",
                                        "Drums",
                                        "Instruments",
                                        "Vocal",
                                        "Fader",
                                        "Color",
                                      ][k]
                                    : undefined
                                }
                                data-read={i + "-" + k}
                              >
                                {x.toFixed(2)}
                              </td>
                            ),
                          )}
                          <td>{db(channelLevel(row.levels, i as Side))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {sound.decks.map(
                    (d, i) =>
                      ((d.parts ?? 7) !== 7 || d.part_eq) && (
                        <small
                          key={i}
                          style={{ display: "block" }}
                          data-id={"part-read-" + i}
                        >
                          Deck {letter(i)} · {partNames(d.parts ?? 7)}
                          {d.part_eq && " · Part EQ · Drums / Inst / Vocal"}
                        </small>
                      ),
                  )}
                  <p>
                    Last move ·{" "}
                    {label(last, sound.decks[last.change.side]?.part_eq)}.
                  </p>
                </div>
              )}
            </Inspector>
          )}
          {layout.moves && (
            <Inspector title="Control history">
              {() => (
                <>
                  <div className="split">
                    <div className="joined">
                      <button
                        className="skip"
                        disabled={!previous}
                        onClick={() => previous && goto(previous.at)}
                      >
                        ‹ Bass
                      </button>
                      <button
                        className="skip"
                        disabled={!next}
                        onClick={() => next && goto(next.at)}
                      >
                        Bass ›
                      </button>
                    </div>
                    <select
                      data-id="move-filter"
                      aria-label="Filter recorded moves"
                      value={filter}
                      onChange={(e) => choose(e.target.value)}
                    >
                      <option value="all">All controls</option>
                      <option value="low">Bass</option>
                      <option value="fader">Fader</option>
                      <option value="play">Play</option>
                      <option value="select">Loads</option>
                      <option value="performance">Pads & FX</option>
                      <option value="layers">Parts & layers</option>
                    </select>
                  </div>
                  <div className="moveList">
                    {nearby.map((e) => (
                      <button
                        data-id={"recorded-" + e.change.op}
                        className={e.at === last.at ? "lit" : ""}
                        key={e.seq}
                        onClick={() => goto(e.at)}
                      >
                        <time>{clock(e.at, true)}</time>
                        {label(e)}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </Inspector>
          )}
        </div>
      </div>
    </section>
  );
}
