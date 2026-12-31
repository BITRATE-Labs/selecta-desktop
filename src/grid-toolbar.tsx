import { scaleTempo } from "./editor-time";
import { Icon } from "./icons";
import type { TrackFields } from "./track-editor";

export function GridToolbar({
  edit,
  busy,
  pin,
}: {
  edit: TrackFields;
  busy: boolean;
  pin: () => void;
}) {
  const {
    fields,
    change,
    nudge,
    timing: { validTempo, validFrame, bpm },
  } = edit;
  const nudgeButton = (dir: -1 | 1) => {
    const way = dir < 0 ? "earlier" : "later";
    return (
      <button
        type="button"
        data-id={"grid-" + way}
        disabled={busy || !validTempo || !validFrame("grid")}
        aria-label={"Move grid 5 ms " + way}
        data-hint={"Move grid 5 ms " + way + " · Shift for 1 ms"}
        onClick={(e) => nudge(dir * (e.shiftKey ? 1 : 5))}
      >
        {dir < 0 ? "−" : "+"}5
      </button>
    );
  };
  return (
    <>
      <div className="setDownbeat">
        <button type="button" data-id="pin-grid" disabled={busy} onClick={pin}>
          <Icon name="grid" />
          Downbeat here
        </button>
        {nudgeButton(-1)}
        <span className="gridShift" role="status">
          {fields.shift?.ms ?? 0} ms
        </span>
        {nudgeButton(1)}
      </div>
      <div className="tempoScale">
        <span>BPM</span>
        <input
          form="editor-form"
          name="bpm"
          type="number"
          step="any"
          min="30"
          max="360"
          required
          aria-label="Tempo in BPM"
          value={fields.bpm}
          onChange={(e) => change("bpm", e.target.value)}
        />
        {([0.5, 2] as const).map((factor) => {
          const next = scaleTempo(bpm, factor);
          return (
            <button
              key={factor}
              type="button"
              aria-label={factor === 2 ? "Double BPM" : "Halve BPM"}
              data-hint={
                next === undefined
                  ? "Tempo must stay between 30 and 360 BPM"
                  : next + " BPM"
              }
              disabled={busy || next === undefined}
              onClick={() => change("bpm", String(next))}
            >
              {factor === 2 ? "×2" : "½"}
            </button>
          );
        })}
      </div>
    </>
  );
}
