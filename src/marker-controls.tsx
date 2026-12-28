import { clock, type PhraseMarker } from "./api";
import type { Marker } from "./markers";

type RangeProps = {
  marker: Marker;
  at: number;
  length: number;
  fixed: boolean;
  library?: boolean;
  go: () => void;
  move: () => void;
  setEnd: (end: number | null) => void;
};

export function MarkerRange({
  marker: m,
  at,
  length,
  fixed,
  library,
  go,
  move,
  setEnd,
}: RangeProps) {
  const unavailable = m.at >= length || (m.end != null && m.end > length);
  return (
    <>
      <div className="markerRow">
        <span>Start</span>
        <time>{clock(m.at, true)}</time>
        <button
          data-id={"go-" + m.key}
          disabled={unavailable || m.off === "hidden"}
          onClick={go}
        >
          {library ? "Find" : "Go"}
        </button>
        <button
          disabled={
            m.off === "hidden" ||
            at === m.at ||
            (m.end != null && at + m.end - m.at > length)
          }
          onClick={move}
        >
          Move here
        </button>
      </div>
      <div className="markerRow">
        <span>End</span>
        <time>{m.end != null ? clock(m.end, true) : "None"}</time>
        {!fixed && (
          <>
            {m.end != null && (
              <button aria-label="Clear end" onClick={() => setEnd(null)}>
                Clear
              </button>
            )}
            <button
              disabled={at <= m.at || at === m.end}
              onClick={() => setEnd(at)}
            >
              End here
            </button>
          </>
        )}
      </div>
    </>
  );
}

type DropProps = {
  phrase: PhraseMarker;
  at: number;
  end: number;
  primary: boolean;
  revise: (next: PhraseMarker, primary?: boolean) => void;
};

export function DropControls({
  phrase: p,
  at,
  end,
  primary,
  revise,
}: DropProps) {
  return (
    <div className="markerActions">
      <button
        disabled={at <= p.at || at >= end || at === p.bass_at}
        onClick={() => revise({ ...p, bass_at: at })}
      >
        Set bass
      </button>
      {p.bass_at != null && (
        <button
          onClick={() => revise({ at: p.at, kind: p.kind, origin: "manual" })}
        >
          Clear bass
        </button>
      )}
      <button disabled={primary} onClick={() => revise(p, true)}>
        {primary ? "Primary" : "Make primary"}
      </button>
    </div>
  );
}
