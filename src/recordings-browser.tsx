import { Empty } from "./empty";
import { localStorage } from "./window-storage.ts";
import { onAir } from "./broadcast";
import { askToEnd } from "./end-request";
import { markSet, readSets, subscribeSets, type Saved } from "./set-history";
import { labelSet } from "./session-label";
import { readRecordedSet, RecordingMode } from "./recordings";
import { SoundCloudSet } from "./soundcloud-set";
import { displayTitle } from "./recording-title";
import { WavReview } from "./wav-review";
import type { Library } from "./api";
import { ClipEditor } from "./clip-editor";
import { useState, useEffect, useMemo, useRef } from "react";
import { type Snapshot, type Take, send, complain, timeLabel } from "./api";
import { lineOn, micOn } from "./asio-rules";
import { memorySize } from "./load-meter";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import {
  inSets,
  labelFor,
  length,
  RecordingList,
  type Actions,
  type View,
} from "./recording-list";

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
function savedLabels() {
  try {
    return new Map(readSets().map((set) => [set.name, set]));
  } catch {
    return new Map<string, Saved>();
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

function CurrentRecording({
  s,
  performance,
  setPerformance,
  choose,
  play: { current, started },
}: Pick<BrowserProps, "s" | "performance" | "setPerformance"> & {
  choose: Choice;
  play: Playback;
}) {
  if (!current || !s.record) return;
  return (
    <div className="currentRecording">
      <b>
        {performance
          ? "This set"
          : started
            ? "The recording you started"
            : "Current recording"}{" "}
        · {length(s.record[0])}
      </b>
      <RecordingMode
        prefix="session"
        performance={performance}
        setPerformance={setPerformance}
      />
      <div className="finishRecording">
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
    </div>
  );
}

function RecordingsHeading({
  recordings,
  view,
  show,
  counts,
  bytes,
  folder,
}: {
  recordings: Snapshot["recordings"];
  view: View;
  show: (view: View) => void;
  counts?: Record<View, number>;
  bytes: number;
  folder: (action: "choose" | "default") => Promise<void>;
}) {
  return (
    <div className="recordingsHeading">
      <h2>Recordings</h2>
      <div className="joined" role="group" aria-label="Show recordings">
        {(["All", "Sets"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            aria-pressed={view === tab}
            data-id={"takes-" + tab}
            className={view === tab ? "on" : ""}
            onClick={() => show(tab)}
          >
            {tab} <small>{counts?.[tab]}</small>
          </button>
        ))}
      </div>
      {recordings && (
        <div className="takesFolder">
          <Icon name="folder" size={14} />
          <small data-hint-clip>{recordings.folder}</small>
          {bytes > 0 && (
            <span className="takesSize">
              {memorySize(Math.ceil(bytes / 2 ** 20))}
            </span>
          )}
          <button
            data-id="takes-folder"
            aria-label="Change… folder for new recordings"
            onClick={() => void folder("choose")}
          >
            Change…
          </button>
          {recordings.custom && (
            <button
              data-id="takes-folder-default"
              onClick={() => void folder("default")}
            >
              Use default
            </button>
          )}
        </div>
      )}
    </div>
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
  const chosen = rows?.find((r) => r.name === pending.key);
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
      <p>{chosen ? displayTitle(chosen) : timeLabel(pending.key)}</p>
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
  const [labels, setLabels] = useState(savedLabels);
  useEffect(() => subscribeSets(() => setLabels(savedLabels())), []);
  const [view, show] = useState<View>("All");
  const [marking, label] = useState<string>();
  async function mark(row: Take, set: boolean) {
    if (marking) return;
    warn("");
    try {
      const saved = labelFor(labels, row);
      // The tracks are already known. Don't read the whole recording again.
      if (saved && saved.mode !== "Review") return markSet(row.name, set);
      label(row.name);
      const take = await readRecordedSet(row.name);
      if (!take || take.info.frames !== row.info.frames) throw Error();
      labelSet(localStorage, take, set ? "Performance" : "Practice");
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
  const [saving, save] = useState(false);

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
  const run: Actions = {
    review: (name) => void choose(name),
    tracks: list,
    clip: (name, at) => cut({ name, at }),
    soundcloud,
    mark: (take, set) => void mark(take, set),
    wav: (key) => {
      warn("");
      save(true);
      void send("recordings", { action: "wav", key })
        .catch((e) => warn(String(e)))
        .finally(() => save(false));
    },
    reveal: (key) =>
      void send("recordings", { action: "reveal", key }).catch(complain),
  };
  // The desk paints many times a second. The list only follows its own data.
  const latest = useRef(run);
  latest.current = run;
  const actions = useMemo<Actions>(
    () => ({
      review: (name) => latest.current.review(name),
      tracks: (name) => latest.current.tracks(name),
      clip: (name, at) => latest.current.clip(name, at),
      soundcloud: (take) => latest.current.soundcloud(take),
      mark: (take, set) => latest.current.mark(take, set),
      reveal: (name) => latest.current.reveal(name),
      wav: (name) => latest.current.wav(name),
    }),
    [],
  );
  const counts = useMemo(
    () =>
      rows && {
        All: rows.length,
        Sets: rows.filter((r) => inSets(labelFor(labels, r))).length,
      },
    [rows, labels],
  );
  // Only what is in the folder shown above.
  const bytes = useMemo(
    () =>
      (rows ?? [])
        .filter(
          (r) => r.folder.slice(0, -r.name.length - 1) === s.recordings?.folder,
        )
        .reduce((sum, r) => sum + (r.bytes ?? 0), 0),
    [rows, s.recordings?.folder],
  );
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
    <Pop
      title="Recordings"
      close={close}
      dismissal={busy ? "locked" : "any"}
      scrollBody
      heading={
        !busy && !pending ? (
          <RecordingsHeading
            recordings={s.recordings}
            view={view}
            show={show}
            counts={counts}
            bytes={bytes}
            folder={folder}
          />
        ) : undefined
      }
    >
      {error && (
        <p role="alert" className="bad">
          {error}
        </p>
      )}
      {saving && <p role="status">Saving WAV…</p>}
      {busy ? (
        <Empty state="busy" name="Opening recording…" />
      ) : pending ? (
        <ReviewQuestion
          pending={pending}
          play={play}
          rows={rows}
          cancel={() => confirm(undefined)}
          choose={choose}
        />
      ) : (
        <>
          <CurrentRecording
            s={s}
            performance={performance}
            setPerformance={setPerformance}
            choose={choose}
            play={play}
          />
          {rows ? (
            <RecordingList
              rows={rows}
              labels={labels}
              songs={lib.songs}
              view={view}
              busy={marking}
              actions={actions}
            />
          ) : (
            !error && <Empty state="busy" name="Finding recordings…" />
          )}
        </>
      )}
    </Pop>
  );
}
