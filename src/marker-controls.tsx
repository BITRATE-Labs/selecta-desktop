import type { MoveScope, MarkerDraft } from "./anatomy-edits";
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
  removeBass: () => void;
  revise: (next: PhraseMarker, primary?: boolean) => void;
};

export function DropControls({
  phrase: p,
  at,
  end,
  primary,
  removeBass,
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
        <button data-agent-confirm onClick={removeBass}>
          Clear bass
        </button>
      )}
      <button disabled={primary} onClick={() => revise(p, true)}>
        {primary ? "Primary" : "Make primary"}
      </button>
    </div>
  );
}

export function PhrasePosition({
  p,
  end,
  library,
  go,
  at,
  moved,
  move,
  scope,
  setScope,
}: {
  p: PhraseMarker;
  end: number;
  library?: boolean;
  go: () => void;
  at: number;
  moved?: MarkerDraft;
  move: (draft: MarkerDraft) => void;
  scope: MoveScope;
  setScope: (value: MoveScope) => void;
}) {
  return (
    <>
      <div className="markerRow">
        <span>Start</span>
        <time>{clock(p.at, true)}</time>
        <button onClick={go}>{library ? "Find" : "Go"}</button>
      </div>
      <div className="markerRow">
        <span>End</span>
        <time>{clock(end, true)}</time>
        {(p.origin === "detected" || p.origin === "estimated") && (
          <small>Found by Selecta</small>
        )}
      </div>
      <div className="markerRow">
        <select
          aria-label="Move scope"
          value={scope}
          onChange={(e) => setScope(e.target.value as MoveScope)}
        >
          <option value="one">This marker</option>
          <option value="following">Following markers</option>
          <option value="all">Entire track</option>
        </select>
        <button
          disabled={!moved}
          onClick={() => {
            if (moved) {
              move(moved);
              setScope("one");
            }
          }}
        >
          Move here
        </button>
      </div>
      {at !== p.at && !moved && (
        <small>Move would cross another marker or the track edge.</small>
      )}
    </>
  );
}
