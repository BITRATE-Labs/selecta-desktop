import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { clock, HZ, listening, type Snapshot } from "./api";
import { placeCard } from "./deck-hints";
import { Icon } from "./icons";
import { minutesLeft } from "./recording-space";
import { Meter } from "./widgets";
import { advance, elapsed, type PerformanceTime } from "./performance-time";

const localTime = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

// Keep the start time above the toolbar so changing views cannot reset it.
export function usePerformanceTimer(enabled: boolean, s?: Snapshot) {
  const [timer, set] = useState<PerformanceTime>({});
  const active = enabled && !!s?.recordings && !s.review && !listening(s);
  const playing = active && s.view.board.decks.some((d) => d.playing);
  const audible = active && s.view.levels.master > 0.0001;
  useEffect(() => {
    if (!enabled) {
      set((t) => (t.start == null ? t : {}));
    } else if (active) {
      const now = performance.now();
      set((t) => advance(t, now, playing, audible));
    }
  }, [enabled, active, playing, audible]);
  useEffect(() => {
    if (!active || timer.silentSince == null || audible) return;
    const id = window.setTimeout(
      () => {
        set((t) => (t === timer ? {} : t));
      },
      Math.max(0, timer.silentSince + 1000 - performance.now()),
    );
    return () => window.clearTimeout(id);
  }, [active, audible, timer]);
  return {
    start: timer.start,
    reset() {
      const now = performance.now();
      set((t) => advance(t, now, playing, audible, true));
    },
  };
}

/** What is captured of this set, beside the red mark. */
function TakeCard({ s, anchor }: { s: Snapshot; anchor: HTMLElement }) {
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => placeCard(card.current!, anchor), [anchor]);
  const [frames, replay, wav, , behind] = s.record ?? [
    0,
    ...takes(s),
    false,
    0,
  ];
  const info = s.recordings!;
  const left = minutesLeft(
    s.record ? info.active_free : info.free,
    replay,
    wav,
    info.automatic,
  );
  const rows = [
    ["Captured", s.record ? clock(frames) : "Waiting for music"],
    ["Since", s.record && info.started && localTime.format(info.started)],
    ["Format", [replay && "Replay", wav && "WAV"].filter(Boolean).join(" + ")],
    [
      "Space left",
      left != null &&
        left < 120 &&
        Math.floor(left / 60) + " h " + (left % 60) + " min",
    ],
    ["Still writing", behind >= 2 * HZ && clock(behind)],
  ].filter((row) => row[1]);
  return createPortal(
    <div ref={card} className="deckHint takeCard" role="tooltip">
      <strong>Set</strong>
      <dl>
        {rows.map(([name, value]) => (
          <div key={name as string}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Meter bus="master" v={s.view.levels.master} label="Master" horizontal />
    </div>,
    document.body,
  );
}
const takes = (s: Snapshot) => s.recordings?.armed ?? [false, false];

export function PerformanceClock({
  s,
  open,
  start,
  reset,
}: ReturnType<typeof usePerformanceTimer> & { s: Snapshot; open: () => void }) {
  const [, tick] = useState(0);
  const [anchor, hover] = useState<HTMLElement>();
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 250);
    return () => window.clearInterval(id);
  }, []);
  const waiting = start == null;
  // Red only while the sound really goes somewhere, or will at the first note.
  const state = s.record
    ? s.record[3]
      ? undefined
      : "on"
    : s.recordings?.armed
      ? "armed"
      : undefined;
  const time = elapsed(waiting ? 0 : performance.now() - start);
  return (
    <div className="performanceClock" data-armed={waiting}>
      <button
        type="button"
        className="setTake"
        data-id="set-take"
        data-state={state}
        aria-label={"Set time " + time}
        onClick={open}
        onPointerEnter={(e) =>
          e.pointerType !== "touch" && hover(e.currentTarget)
        }
        onPointerLeave={() => hover(undefined)}
        onPointerDown={() => hover(undefined)}
        onFocus={(e) =>
          e.currentTarget.matches(":focus-visible") && hover(e.currentTarget)
        }
        onBlur={() => hover(undefined)}
      >
        {state && <i aria-hidden="true" />}
        <time role="timer">{time}</time>
      </button>
      {anchor && state && <TakeCard s={s} anchor={anchor} />}
      <time className="localTime" aria-label="Local time">
        {localTime.format(new Date())}
      </time>
      <button
        type="button"
        className="bare"
        data-id="reset-performance-timer"
        aria-label="Reset performance timer"
        data-hint="Reset performance timer"
        disabled={waiting}
        onClick={reset}
      >
        <Icon name="reset" size={14} />
      </button>
    </div>
  );
}
