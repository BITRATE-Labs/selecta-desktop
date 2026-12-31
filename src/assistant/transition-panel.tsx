import { useState, type ReactNode } from "react";
import { Guidance } from "./input";
import type { Song } from "../api";
import { Icon } from "../icons";
import { TrackHandle } from "../track-handle";
import type { Index } from "./library";
import type { LiveDJ } from "./live";
import { barLabel, describe, type Shape, type Transition } from "./transition";
import { summary } from "./transition-run";

const count = (n: number, what: string) =>
  n + " " + what + (n === 1 ? "" : "s");

function StartPlan({
  dj,
  shape,
  saved,
  locked,
}: {
  dj: LiveDJ;
  shape: Shape;
  saved?: string;
  locked: boolean;
}) {
  const replace = dj.occupied(shape).length > 0;
  return (
    <button
      type="button"
      className="bare"
      data-id="assistant-transition-start"
      disabled={locked}
      aria-label={saved && (replace ? "Replace and start " : "Start ") + saved}
      data-hint={
        replace
          ? "Other tracks are paused on these decks. This replaces them"
          : "Load the tracks, cue them and start"
      }
      onClick={() => void dj.startPlan({ shape, replace })}
    >
      <Icon name="play" size={12} />
      {replace ? "Replace and start" : "Start"}
    </button>
  );
}

/** A plan that waits for Start, or the way to the saved ones. */
export function PlansLine({
  dj,
  locked,
  children,
}: {
  dj: LiveDJ;
  locked: boolean;
  children: ReactNode;
}) {
  const { pending, saved } = dj.transitions;
  const text = pending
    ? summary(pending)
    : saved.length
      ? count(saved.length, "saved transition")
      : "No saved transitions";
  return (
    <div className="askLiveLine" data-id="assistant-transition">
      <span className="askNow" data-hint={text} dir="auto">
        {text}
      </span>
      {pending && <StartPlan dj={dj} shape={pending.shape} locked={locked} />}
      {children}
      {pending && (
        <button
          type="button"
          className="bare"
          aria-label="Dismiss the transition"
          onClick={() => dj.arrange((t) => t.dismiss())}
        >
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  );
}

type Events = ReturnType<typeof describe>["events"];
const verbs: Record<string, string> = { start: "starts", stop: "stops" };
const eventText = (e: Events[number]) =>
  `Deck ${e.deck} ${verbs[e.what] ?? e.what}` +
  (e.bars ? ` over ${count(e.bars, "bar")}` : "");

/** One row for each deck. The shape is its fader, the line the bass you hear. */
export function Lanes({
  plan,
  bar,
  library,
  load,
}: {
  plan: Transition;
  /** Where the playhead is, while it runs. */
  bar?: number;
  library: Index;
  load?: (song: Song) => void;
}) {
  const { startsAtBar: from, endsAtBar, decks, events, notes } = describe(plan);
  // A short tail shows what is still up after the last move.
  const to = endsAtBar + Math.max(0.5, (endsAtBar - from) / 16);
  const at = (n: number) =>
    100 * Math.max(0, Math.min(1, (n - from) / (to - from)));
  const y = (level: number) => 94 - 88 * Math.min(1, level);
  const zero = at(0);
  return (
    <div className="askLanes">
      {decks.map((d, n) => {
        const { side, deck, leave } = plan.lanes[n];
        const song = library.track(deck.id);
        const points = [...d.points];
        if (leave == null) points.push({ ...points.at(-1)!, bar: to });
        const line = (level: (p: (typeof points)[number]) => number) =>
          points.map((p) => `${at(p.bar)},${y(level(p))}`).join(" ");
        const ends = [at(points[0].bar), at(points.at(-1)!.bar)];
        const mine = events.filter((e) => e.deck === d.deck);
        return (
          <div className="askLane" key={side}>
            <div>
              <b>{d.deck}</b>
              {song ? (
                <TrackHandle className="askLiveTrack" song={song} load={load} />
              ) : (
                <span className="askLiveTrack">Unavailable</span>
              )}
            </div>
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              role="img"
              aria-label={
                `Deck ${d.deck} fader and bass. ` +
                (mine
                  .map((e) => `${eventText(e)} at bar ${barLabel(e.bar)}`)
                  .join(", ") || "Nothing changes") +
                "."
              }
            >
              <polygon
                points={`${ends[0]},100 ${line((p) => p.fader)} ${ends[1]},100`}
              />
              <polyline points={line((p) => p.fader * p.bass)} />
              <line className="askZero" x1={zero} x2={zero} y1="0" y2="100" />
              {bar != null && (
                <line
                  className="askHead"
                  x1={at(bar)}
                  x2={at(bar)}
                  y1="0"
                  y2="100"
                />
              )}
            </svg>
          </div>
        );
      })}
      <div className="askBars" aria-hidden="true">
        <span>Shape: fader · Line: bass</span>
        <span>
          {[from, 0, endsAtBar]
            .filter((n) => n === 0 || Math.abs(at(n) - zero) > 12)
            .map((n) => (
              <i key={n} style={{ left: at(n) + "%" }}>
                {barLabel(Math.round(n * 4) / 4)}
              </i>
            ))}
        </span>
      </div>
      <ol className="askEvents" aria-label="Moves by bar">
        {events.map((e, i) => (
          <li key={i} data-past={(bar != null && e.bar <= bar) || undefined}>
            <time>{barLabel(e.bar)}</time>
            {eventText(e)}
          </li>
        ))}
      </ol>
      {notes.map((text) => (
        <p key={text}>{text}</p>
      ))}
    </div>
  );
}

export function SavedPlans({ dj, locked }: { dj: LiveDJ; locked: boolean }) {
  const [notice, tell] = useState("");
  const { saved, removed } = dj.transitions;
  if (!saved.length && !removed) return null;
  function change(work: () => void) {
    try {
      dj.arrange(work);
      tell("");
    } catch (e) {
      tell(e instanceof Guidance ? e.message : "The plans were not saved.");
    }
  }
  return (
    <div className="askSaved">
      <div className="askLiveMeta">
        <strong>Saved transitions</strong>
        {removed && (
          <button
            type="button"
            className="bare"
            data-id="assistant-transition-restore"
            onClick={() => change(() => dj.transitions.keep(removed))}
          >
            Undo removal
          </button>
        )}
      </div>
      {notice && <div role="status">{notice}</div>}
      <ul aria-label="Saved transitions">
        {saved.map((plan) => (
          <li key={plan.name}>
            <span dir="auto" data-hint={plan.name}>
              {plan.name}
            </span>
            <small>{count(plan.decks.length, "deck")}</small>
            <StartPlan dj={dj} shape={plan} saved={plan.name} locked={locked} />
            <button
              type="button"
              className="bare"
              data-id="assistant-transition-remove"
              aria-label={"Remove " + plan.name}
              data-hint="Remove from saved transitions"
              onClick={() => change(() => dj.transitions.remove(plan.name))}
            >
              <Icon name="close" size={13} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
