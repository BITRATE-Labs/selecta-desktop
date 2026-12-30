import { useRef, useState, type PointerEvent } from "react";
import { Reset } from "./reset-setting";
import { flickTracker } from "./scratch";
import { setSetting, useSetting } from "./settings-store";
import registry from "./settings-registry.json" with { type: "json" };
import "./wave-tuning.css";

const units = {
  "gesture.dragThreshold": " px",
  "gesture.scrubGain": "%",
  "gesture.rimGain": "%",
  "gesture.scratchLevel": "%",
  "gesture.flickSpeed": " px/s",
  "gesture.spinGain": "%",
  "gesture.spinTime": " ms",
} as const;
function TuningRow({
  name,
  step = 1,
}: {
  name: keyof typeof units;
  step?: number;
}) {
  const value = useSetting(name);
  const { label, min, max } = registry[name];
  return (
    <div className="prefChoice tuningRow">
      <label>
        <span>
          {label}{" "}
          <output>
            {value}
            {units[name]}
          </output>
        </span>
        <input
          type="range"
          aria-label={label}
          aria-valuetext={value + units[name]}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => setSetting(name, e.currentTarget.valueAsNumber)}
        />
      </label>
      <Reset name={name} />
    </div>
  );
}

const trials = {
  "gesture.rimGain": [
    "Fine jog",
    "Drag the distance you’d use to nudge a track by 10 ms.",
  ],
  "gesture.scrubGain": ["Scrub", "Drag one beat on this four-beat strip."],
  "gesture.dragThreshold": [
    "Dead zone",
    "Click once, letting your hand move naturally.",
  ],
  "gesture.flickSpeed": [
    "Backspin",
    "Flick right and release at your usual speed.",
  ],
};
type Trial = keyof typeof trials;
type Stroke = {
  pointer: number;
  start: number;
  peak: number;
  width: number;
  flick: ReturnType<typeof flickTracker>;
};
function suggested(name: Trial, s: Stroke, event: PointerEvent) {
  const dx = Math.abs(event.clientX - s.start);
  switch (name) {
    case "gesture.dragThreshold":
      return s.peak > 19 ? undefined : Math.ceil(s.peak) + 1;
    // One pixel is a 24-frame wheel turn. The rim moves 16% of that distance.
    case "gesture.rimGain":
      return dx >= 6 ? (100 * 480) / (dx * 24 * 0.16) : undefined;
    case "gesture.scrubGain":
      return dx >= 6 ? (100 * s.width) / (4 * dx) : undefined;
    case "gesture.flickSpeed": {
      const speed = s.flick.speed(event.timeStamp);
      return speed ? speed * 0.8 : undefined;
    }
  }
}
function Practice({ spin }: { spin: boolean }) {
  const [mode, choose] = useState<Trial>("gesture.rimGain");
  const [result, report] = useState<number | "retry" | "saved">();
  const stroke = useRef<Stroke | undefined>(undefined);
  const line = useRef<HTMLSpanElement>(null);
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const s = stroke.current;
    if (!s || s.pointer !== e.pointerId) return;
    s.peak = Math.max(s.peak, Math.abs(e.clientX - s.start));
    s.flick.move(e.clientX, e.timeStamp);
    if (line.current)
      line.current.style.left =
        Math.min(
          s.width - 2,
          Math.max(0, e.clientX - e.currentTarget.getBoundingClientRect().left),
        ) + "px";
    return s;
  };
  return (
    <div className="wavePractice">
      <label>
        Calibrate
        <select
          aria-label="Calibrate drag"
          value={mode}
          onChange={(e) => {
            stroke.current = undefined;
            choose(e.target.value as Trial);
            report(undefined);
          }}
        >
          {Object.entries(trials).map(([key, [name]]) =>
            key === "gesture.flickSpeed" && !spin ? null : (
              <option key={key} value={key}>
                {name}
              </option>
            ),
          )}
        </select>
      </label>
      <p>{trials[mode][1]}</p>
      <div
        className="practiceStrip"
        data-id="jog-practice"
        key={mode}
        onPointerDown={(e) => {
          if (e.button !== 0 || stroke.current) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          stroke.current = {
            pointer: e.pointerId,
            start: e.clientX,
            peak: 0,
            width: e.currentTarget.getBoundingClientRect().width,
            flick: flickTracker(e.clientX, e.timeStamp),
          };
          report(undefined);
          move(e);
        }}
        onPointerMove={move}
        onLostPointerCapture={(e) => {
          if (stroke.current?.pointer === e.pointerId)
            stroke.current = undefined;
        }}
        onPointerUp={(e) => {
          const s = move(e);
          if (!s) return;
          stroke.current = undefined;
          const value = suggested(mode, s, e);
          const { min, max } = registry[mode];
          report(
            value === undefined
              ? "retry"
              : Math.min(max, Math.max(min, Math.round(value))),
          );
        }}
      >
        {[1, 2, 3, 4].map((i) => (
          <span key={i}>{i}</span>
        ))}
        <span ref={line} className="practiceHead" />
      </div>
      <div className="practiceResult">
        <small role="status">
          {result === "retry"
            ? "Try again"
            : result === "saved"
              ? "Saved"
              : "Silent test"}
        </small>
        {typeof result === "number" && (
          <button
            type="button"
            className="primary"
            data-id="use-jog-practice"
            onClick={() => {
              setSetting(mode, result);
              report("saved");
            }}
          >
            Use {result}
            {units[mode]}
          </button>
        )}
      </div>
    </div>
  );
}

export function DragPreferences() {
  const fine = useSetting("gesture.fine");
  const spin = useSetting("gesture.backspin");
  return (
    <>
      <div className="prefChoice">
        <label>
          Waveform drag
          <select
            aria-label="Waveform drag"
            value={fine ? "fine" : "normal"}
            onChange={(e) =>
              setSetting("gesture.fine", e.currentTarget.value === "fine")
            }
          >
            <option value="normal">Scrub</option>
            <option value="fine">Fine jog</option>
          </select>
        </label>
        <Reset name="gesture.fine" />
      </div>
      <small>
        Hold Shift to {fine ? "scrub" : "use Fine jog"}. Fine jog nudges a
        playing track without stopping it. Paused deck overviews stay silent.
      </small>
      <TuningRow name="gesture.scratchLevel" />
      <div className="prefChoice">
        <label data-hint="Flick a scrolling waveform to the right in Scrub mode">
          Backspin on flick
          <input
            type="checkbox"
            checked={spin}
            onChange={(e) =>
              setSetting("gesture.backspin", e.currentTarget.checked)
            }
          />
        </label>
        <Reset name="gesture.backspin" />
      </div>
      <details className="waveTuning">
        <summary>Tune &amp; calibrate waveform drag</summary>
        <TuningRow name="gesture.dragThreshold" />
        <TuningRow name="gesture.rimGain" />
        <TuningRow name="gesture.scrubGain" />
        {spin && (
          <>
            <TuningRow name="gesture.flickSpeed" />
            <TuningRow name="gesture.spinGain" />
            <TuningRow name="gesture.spinTime" step={25} />
          </>
        )}
        <Practice key={String(spin)} spin={spin} />
      </details>
    </>
  );
}
