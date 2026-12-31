import {
  useState,
  useSyncExternalStore,
  type DragEvent,
  type ReactNode,
} from "react";
import type { Draft } from "./automation";
import { Icon } from "../icons";
import { TrackHandle } from "../track-handle";
import { type Song } from "../api";
import { type Index } from "./library";
import { clock } from "../mix-labels";
import type { LiveDJ } from "./live";
import { Guidance } from "./input";
import type { LiveRun } from "./live-run";
import { musicType } from "../track-drag";
import { Lanes, PlansLine, SavedPlans } from "./transition-panel";

function time(value: number) {
  const s = Math.floor(value);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

type LiveProps = {
  dj: LiveDJ;
  library: Index;
  load?: (song: Song) => void;
};
/** What runs now, or why it ended. */
function StatusLine({
  dj,
  stop,
  children,
}: {
  dj: LiveDJ;
  stop: () => void;
  children: ReactNode;
}) {
  const { run, active } = dj;
  const stopping = dj.transitions.running
    ? "Stop transition"
    : dj.on
      ? "Stop Live"
      : "Stop mixer plan";
  return (
    <div className="askLiveLine">
      {dj.thinking ? (
        <i className="askSpin" />
      ) : (
        active && <i className="askLiveDot" />
      )}
      {dj.on && (
        <time>
          {time(dj.elapsed)}
          {run ? " / " + time(run.crate.minutes * 60) : ""}
        </time>
      )}
      <span
        className="askNow"
        data-notice={!active || undefined}
        data-hint={dj.status}
        dir="auto"
      >
        {dj.status}
      </span>
      {children}
      {active ? (
        <button
          type="button"
          data-id="assistant-live-stop"
          className="bare"
          aria-label={stopping}
          data-hint="Cancel future moves and keep playback where it is"
          onClick={stop}
        >
          <Icon name="stop" size={12} />
          Stop
        </button>
      ) : (
        <button
          type="button"
          className="bare"
          aria-label="Dismiss live status"
          onClick={() => dj.stop()}
        >
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  );
}

export function LiveBar({
  dj,
  library,
  load,
  stop,
  locked,
}: LiveProps & { stop: () => void; locked: boolean }) {
  const [expanded, expand] = useState(false);
  useSyncExternalStore(dj.subscribe, dj.current);
  const line = dj.active || !!dj.message;
  const plans = dj.idle && dj.transitions.waiting;
  if (!line && !plans) return null;
  const toggle = (
    <button
      type="button"
      className="bare"
      data-id="assistant-plan"
      aria-expanded={expanded}
      data-hint={expanded ? "Hide plan" : "Show plan"}
      onClick={() => expand(!expanded)}
    >
      Plan
    </button>
  );
  return (
    <section className="askLive" aria-label="Live set">
      {line && (
        <StatusLine dj={dj} stop={stop}>
          {dj.planned && toggle}
        </StatusLine>
      )}
      {plans && (
        <PlansLine dj={dj} locked={locked}>
          {toggle}
        </PlansLine>
      )}
      {(dj.planned || plans) && expanded && (
        <div className="askRun" data-id="assistant-plan-details">
          <Plan dj={dj} library={library} load={load} />
          {plans && <SavedPlans dj={dj} locked={locked} />}
        </div>
      )}
    </section>
  );
}

function Plan({ dj, library, load }: LiveProps) {
  const { run, transitions } = dj;
  const planned = transitions.running ?? (dj.idle && transitions.pending);
  if (planned)
    return (
      <Lanes plan={planned.plan} bar={dj.bar} library={library} load={load} />
    );
  return (
    <>
      {run && <Staged run={run} dj={dj} load={load} library={library} />}
      <Moves draft={dj.clock.draft} />
      {run && run.phase !== "closing" && (
        <Lineup run={run} dj={dj} load={load} library={library} />
      )}
    </>
  );
}

function Staged({ run, dj, library, load }: LiveProps & { run: LiveRun }) {
  const next = run.prepared;
  const staged = next ? library.track(next.track.id) : undefined;
  return (
    <>
      <div className="askLiveMeta">
        <b>{run.crate.theme || "Live set"}</b>
        <span>
          {dj.count} played · {run.completed} mixed · {run.crate.queue.length}{" "}
          queued
        </span>
      </div>
      {staged && next && (
        <>
          <TrackHandle className="askLiveTrack" song={staged} load={load} />
          <div>
            {next.timing.reason} · {clock(next.timing.source, true)} →{" "}
            {clock(next.timing.target, true)}
          </div>
        </>
      )}
      {run.why && <p dir="auto">{run.why}</p>}
    </>
  );
}

function Moves({ draft }: { draft?: Draft }) {
  if (!draft?.steps.length) return null;
  return (
    <div className="askTimeline">
      <strong>Deck {draft.reference.side + 1} clock</strong>
      {draft.steps.map((m) => (
        <div key={m.position}>
          <span>
            {m.position}. Deck {m.deck.side + 1} · {m.control}
          </span>
          <span>
            {clock(m.start, true)}–{clock(m.end, true)}
          </span>
          <span>
            {m.from.toFixed(2)} → {m.to.toFixed(2)}
          </span>
        </div>
      ))}
    </div>
  );
}

function Lineup({ run, dj, library, load }: LiveProps & { run: LiveRun }) {
  const [limit, show] = useState(6);
  const [notice, tell] = useState("");
  const [undo, removed] = useState<{ id: string; before?: string }>();
  const queue = run.crate.queue;
  function place(id: string, before?: string, remove = false) {
    try {
      dj.place(run, id, before, remove);
      removed(remove ? { id, before } : undefined);
      tell("");
    } catch (error) {
      tell(
        error instanceof Guidance ? error.message : "The live queue changed.",
      );
    }
  }
  const drop = (anchor?: string) => ({
    onDragOver(e: DragEvent) {
      if (!e.dataTransfer.types.includes(musicType)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      e.currentTarget.classList.add("askDropHere");
    },
    onDragLeave(e: DragEvent) {
      e.currentTarget.classList.remove("askDropHere");
    },
    onDrop(e: DragEvent) {
      e.currentTarget.classList.remove("askDropHere");
      const id = e.dataTransfer.getData(musicType);
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      place(id, anchor);
    },
  });
  return (
    <>
      <div className="askLiveMeta askPending" {...drop(queue[0]?.id)}>
        <strong>Up next</strong>
        {undo && (
          <button
            className="bare"
            type="button"
            data-id="assistant-reinsert"
            onClick={() => place(undo.id, undo.before)}
          >
            Undo removal
          </button>
        )}
      </div>
      {notice && <div role="status">{notice}</div>}
      <ol aria-label="Live queue">
        {queue.slice(0, limit).map((p, i) => {
          const song = library.track(p.id);
          return (
            <li
              key={p.id}
              {...drop(p.id)}
              aria-current={run.preferred === p.id ? "true" : undefined}
            >
              <div className="askLiveItem">
                {song ? (
                  <TrackHandle
                    className="askLiveTrack"
                    song={song}
                    load={load}
                  />
                ) : (
                  <span className="askLiveTrack">Unavailable</span>
                )}
                <button
                  className="bare"
                  type="button"
                  data-id="assistant-pin"
                  aria-label={"Play queue item " + (i + 1) + " next"}
                  data-hint="Make next in queue"
                  onClick={() => place(p.id, queue[0]?.id)}
                >
                  <Icon name="arrow" size={13} />
                </button>
                <button
                  className="bare"
                  type="button"
                  data-id="assistant-skip"
                  aria-label={"Remove queue item " + (i + 1)}
                  data-hint="Remove from this set"
                  onClick={() => place(p.id, queue[i + 1]?.id, true)}
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      {queue.length > limit && (
        <button type="button" className="bare" onClick={() => show(limit + 12)}>
          Show more
        </button>
      )}
    </>
  );
}
