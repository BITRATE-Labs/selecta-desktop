import { localStorage } from "./window-storage.ts";
import { onAir } from "./broadcast";
import { askToEnd } from "./end-request";
import { readSets, subscribeSets } from "./set-history";
import { labelSet, type SessionMode } from "./session-label";
import { readRecordedSet, RecordingMode } from "./recordings";
import { SoundCloudSet } from "./soundcloud-set";
import { displayTitle, RecordingTitle } from "./recording-title";
import { WavReview } from "./wav-review";
import type { Library } from "./api";
import { ClipEditor } from "./clip-editor";
import { useState, useEffect, useMemo } from "react";
import {
  type Snapshot,
  type Take,
  send,
  clock,
  roleName,
  timeLabel,
} from "./api";
import { lineOn, micOn } from "./asio-rules";
import { Pop } from "./widgets";
import { Icon } from "./icons";

type BrowserProps = {
  lib: Library;
  performance: boolean;
  setPerformance: (value: boolean, gesture?: Event) => void;
  open: (k: string, confirmed?: Snapshot) => Promise<void>;
  s: Snapshot;

  close: () => void;
};
type Cut = { name: string; at?: number };
type Pending = { key: string; from: Snapshot };
type Choice = (key: string, from?: Snapshot) => Promise<void>;
type SavedProps = {
  list: (key: string) => void;
  r: Take;
  choose: Choice;
  cut: (clip: Cut) => void;
  soundcloud: (take: Take) => void;
  labeling?: string;
  reviews: ReturnType<typeof savedLabels>;
  reclassify: (row: Take, mode: SessionMode) => Promise<void>;
};
function savedLabels() {
  try {
    return new Map(readSets().map((set) => [set.name, set]));
  } catch {
    return new Map<string, never>();
  }
}
const inputs = (s: Snapshot) => micOn(s) || lineOn(s);

export function playback(s: Snapshot) {
  const shared = !!s.room && s.room.role !== "solo";
  const current = s.record ? s.recordings?.active : null;
  const started = !!current && !s.recordings?.automatic;
  const music =
    !!s.view.board.sampler?.mask ||
    s.view.board.decks.some((d) => d.playing || d.jog?.frames);

  return { shared, current, started, music };
}
type Playback = ReturnType<typeof playback>;

function forTake(reviews: SavedProps["reviews"], r: Take) {
  const row = reviews.get(r.name);
  return row?.frames === r.info.frames &&
    (row.started == null ||
      r.info.started == null ||
      row.started === r.info.started)
    ? row
    : undefined;
}
function RecordingLabel({
  r,
  labeling,
  reviews,
  reclassify,
}: Pick<SavedProps, "r" | "labeling" | "reviews" | "reclassify">) {
  const current = forTake(reviews, r);
  const set = current?.mode === "Performance";
  return (
    <span className="recordingMark">
      {current?.verified ? (
        <small>Tracklist confirmed</small>
      ) : current?.suggested ? (
        <small data-hint="At least four tracks and 12 minutes of nearly continuous music">
          Possible set
        </small>
      ) : null}
      <button
        type="button"
        className={set ? "on" : ""}
        aria-pressed={set}
        data-id={"mark-" + r.name}
        disabled={!!labeling}
        onClick={() => void reclassify(r, set ? "Practice" : "Performance")}
        data-hint={
          set
            ? "Move this recording to Practice"
            : "Keep this recording in Sets"
        }
      >
        <Icon name={set ? "check" : "plus"} size={14} />
        {set ? "Set" : "Mark as set"}
      </button>
    </span>
  );
}

function SavedRecording({
  list,
  r,
  cut,
  choose,
  soundcloud,
  ...labels
}: SavedProps) {
  return (
    <div className="saved">
      <div>
        <b>
          {r.favorite != null ? "★ " : ""}
          <RecordingTitle take={r} />
        </b>
        <p>
          {clock(r.info.frames, true)} ·{" "}
          {r.info.actor === null ? "Incomplete" : roleName(r.info.actor)}
          {r.info.wav ? " · Master WAV" : ""}
          {r.info.actor !== null &&
            r.info.frames > 0 &&
            "__TAURI_INTERNALS__" in window && (
              <RecordingLabel r={r} {...labels} />
            )}
        </p>
        {r.info.incomplete && <p>{r.info.incomplete}</p>}
        <small>{r.folder}</small>
        {!!r.flags?.length &&
          (r.info.wav ? (
            <div className="recordFlags">
              {r.flags.map((at) => (
                <button
                  data-id={"flag-clip-" + at}
                  key={at}
                  aria-label={"Clip around flag at " + clock(at, true)}
                  onClick={() => cut({ name: r.name, at })}
                >
                  <Icon name="checkpoint" size={13} fill />
                  {clock(at, true)}
                </button>
              ))}
            </div>
          ) : (
            <p>
              {r.flags.length} {r.flags.length === 1 ? "flag" : "flags"} in
              review
            </p>
          ))}
      </div>
      {"__TAURI_INTERNALS__" in window &&
        !r.info.incomplete &&
        r.info.actor !== null &&
        r.info.frames > 0 && (
          <button
            data-agent-secret=""
            data-id={"soundcloud-" + r.name}
            onClick={() => soundcloud(r)}
          >
            SoundCloud
          </button>
        )}
      {r.info.wav && (
        <button
          data-id={"clip-" + r.name}
          onClick={() => cut({ name: r.name })}
        >
          <Icon name="cut" size={15} />
          Clip
        </button>
      )}
      {r.info.replay ? (
        <button
          data-id={"open-" + r.name}
          className="primary"
          onClick={() => void choose(r.name)}
        >
          Review
        </button>
      ) : r.info.wav && r.info.actor !== null ? (
        <button data-id={"tracks-" + r.name} onClick={() => list(r.name)}>
          Review
        </button>
      ) : (
        <span>{r.info.wav ? "Audio only" : "No playable audio"}</span>
      )}
    </div>
  );
}

function RecordingControls({
  s,
  performance,
  setPerformance,
  choose,
  folder,
  play,
}: Pick<BrowserProps, "s" | "performance" | "setPerformance"> & {
  choose: Choice;
  folder: (action: "choose" | "default") => Promise<void>;
  play: Playback;
}) {
  const { current, started } = play;
  return (
    <>
      {current && s.record && (
        <div className="saved">
          <div>
            <b>
              {started ? "The recording you started" : "Current recording"} ·{" "}
              {clock(s.record[0])}
            </b>
            <RecordingMode
              prefix="session"
              performance={performance}
              setPerformance={setPerformance}
            />
          </div>
          <button
            data-id="finish-set"
            className="primary"
            onClick={askToEnd}
            disabled={s.record[3]}
          >
            {performance ? "End set" : "Finish recording"}
          </button>
          <button
            data-id="finish-review"
            disabled={s.record[3]}
            onClick={() => (onAir() ? askToEnd() : void choose(current))}
          >
            {s.record[1] ? "Finish & review" : "Finish & clip"}
          </button>
        </div>
      )}
      {s.recordings && (
        <p className="takesFolder">
          New recordings: <small>{s.recordings.folder}</small>{" "}
          <button data-id="takes-folder" onClick={() => void folder("choose")}>
            Change…
          </button>
          {s.recordings.custom && (
            <button
              data-id="takes-folder-default"
              onClick={() => void folder("default")}
            >
              Use default
            </button>
          )}
        </p>
      )}
    </>
  );
}

export function ReviewQuestion({
  pending,
  play,
  rows,
  cancel,
  choose,
}: {
  pending: Pending;
  play: Playback;
  rows?: Take[];
  cancel: () => void;
  choose: Choice;
}) {
  const { shared, current, started, music } = play;
  const finish = started && !music;
  const changes = ["clear the decks"];
  if (pending.from.obs) changes.push("stop output to OBS");
  if (micOn(pending.from)) changes.push("mute your microphone");
  if (lineOn(pending.from)) changes.push("mute your line inputs");
  return (
    <section
      className="confirmReplay"
      role="alertdialog"
      aria-labelledby="review-question"
    >
      <h3 id="review-question">
        {shared
          ? "Leave the room to review this recording?"
          : finish
            ? "Finish your recording to start the review?"
            : music
              ? "Stop playback to review this recording?"
              : "Review this recording?"}
      </h3>
      <p>
        {timeLabel(
          pending.key,
          rows?.find((r) => r.name === pending.key)?.info.started,
        )}
      </p>
      <p>
        This will {new Intl.ListFormat("en").format(changes)}.
        {current && " Selecta will finish and save your current recording."}
      </p>
      <div>
        <button
          data-id="review-cancel"
          data-agent="review.keep"
          onClick={cancel}
        >
          {finish ? "Keep recording" : "Keep mixing"}
        </button>
        <button
          className="primary"
          data-id="review-confirm"
          data-agent={(shared || started ? "host." : "") + "review.go"}
          onClick={() => void choose(pending.key, pending.from)}
        >
          {shared
            ? "Leave and review"
            : finish
              ? "Finish and review"
              : "Stop and review"}
        </button>
      </div>
    </section>
  );
}

export function Takes({
  lib,
  performance,
  setPerformance,
  close,
  open,
  s,
}: BrowserProps) {
  const [rows, set] = useState<Take[]>();
  const [reviews, setReviews] = useState(savedLabels);
  useEffect(() => subscribeSets(() => setReviews(savedLabels())), []);
  const [labeling, label] = useState<string>();
  async function reclassify(row: Take, mode: SessionMode) {
    if (labeling) return;
    warn("");
    label(row.name);
    try {
      const take = await readRecordedSet(row.name);
      if (!take || take.info.frames !== row.info.frames) throw Error();
      labelSet(localStorage, take, mode);
    } catch {
      warn(
        "Couldn’t update this recording’s label. Check the recording folder and try again.",
      );
    } finally {
      label(undefined);
    }
  }
  const [tracklist, list] = useState<string>();
  const [clip, cut] = useState<Cut>();
  const [publish, soundcloud] = useState<Take>();
  const [pending, confirm] = useState<Pending>();
  const [error, warn] = useState("");
  const [busy, working] = useState(false);

  const play = playback(s);
  const { shared, current, started, music } = play;
  async function choose(key: string, from?: Snapshot) {
    if (busy) return;
    warn("");
    const clipCurrent = key === current && !s.record?.[1];
    if (
      !from &&
      !clipCurrent &&
      (shared || s.obs || music || inputs(s) || (started && key !== current))
    ) {
      confirm({ key, from: s });
      return;
    }
    working(true);
    try {
      if (clipCurrent) {
        const saved = await send<string | null>("stop");
        if (saved !== key) throw Error("Recording changed. Choose it again.");
        cut({ name: saved });
        return;
      }
      await open(key, from);
    } catch (e) {
      warn(String(e));
      confirm(undefined);
    } finally {
      working(false);
    }
  }
  useEffect(() => {
    let cancelled = false;
    send<Take[]>("takes")
      .then((items) => {
        if (!cancelled) set(items);
      })
      .catch((e) => {
        if (!cancelled) warn(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [current]);
  async function folder(action: "choose" | "default") {
    warn("");
    try {
      await send("recordings", { action });
      set(await send<Take[]>("takes"));
    } catch (e) {
      warn(String(e));
    }
  }
  if (publish)
    return (
      <SoundCloudSet
        take={publish}
        title={displayTitle(publish)}
        close={() => soundcloud(undefined)}
      />
    );
  if (tracklist)
    return (
      <WavReview
        s={s}
        lib={lib}
        name={tracklist}
        close={() => list(undefined)}
      />
    );
  if (clip) return <ClipEditor {...clip} s={s} close={() => cut(undefined)} />;
  return (
    <Pop title="Recordings" close={close} dismissal={busy ? "locked" : "any"}>
      {error && (
        <p role="alert" className="bad">
          {error}
        </p>
      )}

      {!busy && !pending && (
        <RecordingControls
          s={s}
          performance={performance}
          setPerformance={setPerformance}
          choose={choose}
          folder={folder}
          play={play}
        />
      )}
      {busy ? (
        <p role="status">Opening recording…</p>
      ) : pending ? (
        <ReviewQuestion
          pending={pending}
          play={play}
          rows={rows}
          cancel={() => confirm(undefined)}
          choose={choose}
        />
      ) : (
        <SavedRecordings
          list={list}
          rows={rows}
          reviews={reviews}
          labeling={labeling}
          reclassify={reclassify}
          soundcloud={soundcloud}
          cut={cut}
          choose={choose}
        />
      )}
    </Pop>
  );
}

function SavedRecordings({
  rows,
  ...actions
}: Omit<SavedProps, "r"> & { rows?: Take[] }) {
  const [view, show] = useState<"Sets" | "Practice" | "All">("Sets");
  const [count, more] = useState(30);
  const { reviews } = actions;
  const { sets, practice, suggested } = useMemo(() => {
    const sets: Take[] = [],
      practice: Take[] = [],
      suggested: Take[] = [];
    for (const take of rows ?? []) {
      const label = forTake(reviews, take);
      if (label?.mode === "Performance") sets.push(take);
      else {
        practice.push(take);
        if (label?.suggested) suggested.push(take);
      }
    }
    return { sets, practice, suggested };
  }, [rows, reviews]);
  if (!rows) return "Finding recordings…";
  if (!rows.length) return "No recordings";
  const visible =
    view === "Sets" ? sets : view === "Practice" ? practice : rows;
  const recent =
    sets.length || suggested.length
      ? suggested.slice(0, 3)
      : practice.slice(0, 3);
  const item = (r: Take) => <SavedRecording key={r.name} r={r} {...actions} />;
  return (
    <div className="recordingList">
      <div className="joined" role="group" aria-label="Show recordings">
        {(["Sets", "Practice", "All"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            aria-pressed={view === tab}
            data-id={"takes-" + tab}
            className={view === tab ? "on" : ""}
            onClick={() => {
              show(tab);
              more(30);
            }}
          >
            {tab}{" "}
            <small>
              {tab === "Sets"
                ? sets.length
                : tab === "Practice"
                  ? practice.length
                  : rows.length}
            </small>
          </button>
        ))}
      </div>
      {!visible.length && (
        <p>
          {view === "Sets"
            ? "No saved sets yet. Mark a recording as a set to keep it here."
            : "No practice recordings yet."}
        </p>
      )}
      {view === "Sets" && !!recent.length && (
        <section>
          <h3>{suggested.length ? "Suggested sets" : "Recent practice"}</h3>
          {recent.map(item)}
        </section>
      )}
      {view === "Sets" && !!recent.length && !!visible.length && (
        <h3>Saved sets</h3>
      )}
      {visible.slice(0, count).map(item)}
      {count < visible.length && (
        <button type="button" onClick={() => more(count + 30)}>
          Show more
        </button>
      )}
    </div>
  );
}
