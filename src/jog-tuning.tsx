import { useEffect, useState } from "react";
import { letter, type Side } from "./api";
import "./jog-tuning.css";

export type JogSettings = {
  ticks: number;
  rim_gain: number;
  platter_gain: number;
  jog_dead_zone: number;
};
export type JogChange = {
  [K in keyof JogSettings]: Pick<JogSettings, K>;
}[keyof JogSettings];
export type Turn = { side: Side | null; ticks: number };

const controls = [
  {
    name: "rim_gain",
    label: "Rim nudge",
    unit: "%",
    min: 10,
    max: 300,
    initial: 100,
  },
  {
    name: "platter_gain",
    label: "Scrub & scratch",
    unit: "%",
    min: 10,
    max: 300,
    initial: 100,
  },
  {
    name: "jog_dead_zone",
    label: "Dead zone",
    unit: "counts",
    min: 0,
    max: 32,
    initial: 0,
  },
] as const;
type Axis = (typeof controls)[number];
type Save = (update: JogChange) => void;
type Step = "start" | "cancel" | "use";

function Sensitivity({
  axis,
  value,
  change,
}: {
  axis: Axis;
  value: number;
  change: Save;
}) {
  const { name, label, min, max, unit, initial } = axis;
  const [draft, set] = useState<string>();
  const valid =
    draft !== undefined &&
    draft.trim() &&
    Number.isInteger(+draft) &&
    +draft >= min &&
    +draft <= max;
  const save = (n: number) => {
    set(undefined);
    if (n !== value) change({ [name]: n } as JogChange);
  };
  return (
    <div className="jogAxis">
      <label>
        <span>{label}</span>
        <input
          data-id={"jog-" + name}
          type="number"
          min={min}
          max={max}
          step={1}
          value={draft ?? value}
          onChange={(e) => set(e.currentTarget.value)}
          aria-invalid={draft !== undefined && !valid}
          onBlur={(e) => {
            const { valueAsNumber: n, validity } = e.currentTarget;
            if (validity.valid && Number.isInteger(n)) save(n);
            else set(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              set(undefined);
            }
          }}
        />
        <span>{unit}</span>
      </label>
      <button
        type="button"
        disabled={value === initial && draft === undefined}
        aria-label={"Reset " + label}
        onClick={() => save(initial)}
      >
        Reset
      </button>
    </div>
  );
}

export function JogTuning({
  settings,
  online,
  turn,
  change,
  calibrate,
}: {
  settings: JogSettings;
  online: boolean;
  turn?: Turn | null;
  change: Save;
  calibrate: (step: Step) => void;
}) {
  const current = settings.ticks ?? 3600;
  const [ticks, type] = useState(String(current));
  useEffect(() => type(String(current)), [current]);
  const count = Math.abs(turn?.ticks ?? 0);
  if (turn)
    return (
      <div className="jogReading">
        <p role="status">Turn one jog wheel once</p>
        <div>
          <strong>
            {turn.side == null
              ? "Waiting for a turn"
              : "Deck " + letter(turn.side) + " · " + count + " counts"}
          </strong>
          <button data-id="flx-discard" onClick={() => calibrate("cancel")}>
            Cancel
          </button>
          <button
            data-id="flx-use"
            disabled={count < 120 || count > 24000}
            className="primary"
            onClick={() => calibrate("use")}
          >
            Use turn
          </button>
        </div>
      </div>
    );
  return (
    <div className="jogTuning">
      <div className="calibrate">
        <label>
          Jog counts per turn
          <input
            data-id="flx-ticks"
            type="number"
            min={120}
            max={24000}
            step={1}
            value={ticks}
            onChange={(e) => type(e.target.value)}
          />
        </label>
        <button
          disabled={
            !Number.isInteger(+ticks) ||
            +ticks < 120 ||
            +ticks > 24000 ||
            +ticks === current
          }
          onClick={() => change({ ticks: +ticks })}
        >
          Apply
        </button>
        <button
          aria-label="Reset counts per turn"
          onClick={() => {
            type("3600");
            change({ ticks: 3600 });
          }}
        >
          Reset
        </button>
        <button
          data-id="flx-measure"
          disabled={!online}
          onClick={() => calibrate("start")}
        >
          Measure a turn
        </button>
      </div>
      <div className="jogAxes">
        {controls.map((axis) => (
          <Sensitivity
            key={axis.name}
            axis={axis}
            value={settings[axis.name] ?? axis.initial}
            change={change}
          />
        ))}
      </div>
    </div>
  );
}
