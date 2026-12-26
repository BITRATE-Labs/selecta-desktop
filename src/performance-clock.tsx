import { useEffect, useState } from "react";
import { listening, type Snapshot } from "./api";
import { Icon } from "./icons";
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

export function PerformanceClock({
  start,
  reset,
}: ReturnType<typeof usePerformanceTimer>) {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 250);
    return () => window.clearInterval(id);
  }, []);
  const armed = start == null;
  return (
    <div className="performanceClock" data-armed={armed}>
      <div className="setTimes">
        <time
          role="timer"
          aria-label={armed ? "Waiting for playback" : "Performance elapsed"}
          data-hint={
            armed
              ? "Starts when a playing deck reaches the master"
              : "Time since the set started"
          }
        >
          {elapsed(armed ? 0 : performance.now() - start)}
        </time>
        <time aria-label="Local time">{localTime.format(new Date())}</time>
      </div>
      <button
        type="button"
        className="bare"
        data-id="reset-performance-timer"
        aria-label="Reset performance timer"
        data-hint="Reset performance timer"
        disabled={armed}
        onClick={reset}
      >
        <Icon name="reset" size={14} />
      </button>
    </div>
  );
}
