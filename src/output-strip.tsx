import type { Levels } from "./api";
function reduceText(x: number) {
  return x >= 0.05 ? "−" + x.toFixed(1) + " dB" : "0 dB";
}
export function Reduction({ value }: { value: number }) {
  return (
    <div
      className="reduction"
      role="meter"
      aria-label="Master gain reduction"
      aria-valuemin={0}
      aria-valuemax={12}
      aria-valuenow={Math.min(12, value)}
      aria-valuetext={reduceText(value)}
      data-hint={"Gain reduction · " + reduceText(value)}
    >
      {/* A transition on the height would lay out the window every frame. */}
      <i style={{ transform: "scaleY(" + Math.min(1, value / 12) + ")" }} />
    </div>
  );
}
type Range = {
  label: string;
  id: string;
  v: number;
  unit?: string;
  group?: string;
  min: number;
  max: number;
  inc?: number;
  home: number;
  set: (value: number) => void;
};
export function Strip({
  label,
  id,
  v,
  unit = " dB",
  group,
  min,
  max,
  inc = 0.5,
  home,
  set,
}: Range) {
  const text =
    (unit === " dB" && v > 0 ? "+" : "") + Number(v.toFixed(1)) + unit;
  // A few milliseconds matter at the fast end. Reserve equal travel per
  // octave, while keeping arrow keys in the same units as the readout.
  const logTime = unit === " ms" && min > 0 && max / min >= 50;
  const position = logTime ? Math.log(v / min) / Math.log(max / min) : v;
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  const readValue = (position: number) =>
    logTime
      ? clamp(Math.round((min * (max / min) ** position) / inc) * inc)
      : position;
  return (
    <label className="stripControl">
      <span>{label}</span>
      <input
        type="range"
        data-id={id}
        min={logTime ? 0 : min}
        max={logTime ? 1 : max}
        step={logTime ? "any" : inc}
        value={position}
        onKeyDown={(e) => {
          if (!logTime) return;
          const delta = ["ArrowUp", "ArrowRight"].includes(e.key)
            ? 1
            : ["ArrowDown", "ArrowLeft"].includes(e.key)
              ? -1
              : 0;
          if (!delta) return;
          e.preventDefault();
          e.stopPropagation();
          set(clamp(v + delta * inc * (e.shiftKey ? 10 : 1)));
        }}
        aria-label={group ? group + " " + label.toLowerCase() : label}
        aria-valuetext={text}
        onDoubleClick={() => set(home)}
        onChange={(e) => set(readValue(e.currentTarget.valueAsNumber))}
      />
      <output>{text}</output>
    </label>
  );
}
const riderLabels: Record<NonNullable<Levels["rider_state"]>, string> = {
  no_signal: "Waiting for music",
  measuring: "Measuring level",
  at_level: "At or above target",
  peak_guard: "Peaks too high for lift",
  lifting: "Lifting",
  cutting: "Reducing gain",
};

export function riderStatus(levels: Levels, cap: number) {
  if (cap === 0)
    return (levels.rider ?? 0) > 0.05 ? "Reducing gain" : "Cuts only";
  if (levels.rider_state === "lifting" && -(levels.rider ?? 0) >= cap - 0.05)
    return "At max boost";
  return levels.rider_state
    ? riderLabels[levels.rider_state]
    : "Waiting for audio";
}

export function AutoGainMeter({ reduction }: { reduction: number }) {
  const gain = Math.abs(reduction) < 0.05 ? 0 : -reduction;
  const text = gain > 0 ? "+" + gain.toFixed(1) + " dB" : reduceText(-gain);
  return (
    <div className={"gainAmount autoGain" + (gain > 0 ? " lift" : "")}>
      <span>Gain</span>
      <i
        role="meter"
        aria-label="Auto gain adjustment"
        aria-valuemin={-12}
        aria-valuemax={12}
        aria-valuenow={gain}
        aria-valuetext={text}
      >
        <i
          style={{
            transform: "scaleX(" + Math.min(1, Math.abs(gain) / 12) + ")",
          }}
        />
      </i>
      <output>{text}</output>
    </div>
  );
}

export function Amount({ label, value }: { label: string; value: number }) {
  return (
    <div className="gainAmount">
      <span>{label}</span>
      <i>
        <i style={{ transform: "scaleX(" + Math.min(1, value / 18) + ")" }} />
      </i>
      <output>{reduceText(value)}</output>
    </div>
  );
}
