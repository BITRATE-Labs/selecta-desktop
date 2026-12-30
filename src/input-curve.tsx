import { useState } from "react";
import { hasDetent, travel, type ResponseCurve } from "./input-curves";
import { bindingName } from "./midi-targets";
import "./input-curve.css";

export function InputCurve({
  control,
  value = travel,
  disabled,
  apply,
}: {
  control: string;
  value?: ResponseCurve;
  disabled: boolean;
  apply: (points?: ResponseCurve) => void;
}) {
  const [draft, set] = useState<ResponseCurve>();
  const [selected, select] = useState(1);
  const points = draft ?? value;
  const cross = control === "mix.cross";
  const centered = hasDetent(control);
  const presets: Record<string, ResponseCurve> = {
    Linear: travel,
    ...(centered
      ? {
          Fine: [16, 35, 50, 65, 84],
          [cross ? "Cut" : "Fast"]: cross
            ? [44, 48, 50, 52, 56]
            : [4, 12, 50, 88, 96],
        }
      : {
          Fine: [3, 10, 30, 60, 82],
          Fast: [18, 40, 70, 90, 97],
        }),
  };
  const dirty = points.join() !== value.join();
  return (
    <section className="inputCurve" aria-label="Response curve">
      <div className="curveTop">
        <strong>{cross ? "Crossfader curve" : "MIDI response"}</strong>
        <div role="group" aria-label="Response presets">
          {Object.entries(presets).map(([name, ys]) => (
            <button
              key={name}
              type="button"
              disabled={disabled}
              aria-pressed={ys.join() === points.join()}
              onClick={() => set(ys)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="curvePlot">
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            d="M25 0V100 M50 0V100 M75 0V100 M0 25H100 M0 50H100 M0 75H100"
            stroke="var(--line)"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d="M0 100L100 0"
            stroke="var(--muted)"
            strokeDasharray="4 5"
            vectorEffect="non-scaling-stroke"
          />
          <polyline
            points={[
              "0,100",
              ...points.map((y, i) => travel[i] + "," + (100 - y)),
              "100,0",
            ].join(" ")}
            stroke="var(--accent)"
            strokeWidth="2.5"
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {points.map((y, i) => {
          const min = (points[i - 1] ?? 0) + 1;
          const max = (points[i + 1] ?? 100) - 1;
          const fixed = i === 2 && centered;
          const move = (n: number) => {
            if (fixed || disabled) return;
            const next = [...points];
            next[i] = Math.max(min, Math.min(max, Math.round(n)));
            set(next);
          };
          return (
            <button
              type="button"
              key={i}
              role="slider"
              aria-label={bindingName(control) + " at " + travel[i] + "%"}
              aria-orientation="vertical"
              aria-valuemin={min}
              aria-valuemax={max}
              aria-valuenow={y}
              aria-valuetext={y + "%"}
              disabled={fixed || disabled}
              className="curvePoint"
              data-fixed={fixed || undefined}
              style={{ left: travel[i] + "%", top: 100 - y + "%" }}
              onFocus={() => select(i)}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                select(i);
              }}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const r =
                  e.currentTarget.parentElement!.getBoundingClientRect();
                move((100 * (r.bottom - e.clientY)) / r.height);
              }}
              onKeyDown={(e) => {
                const step = e.shiftKey ? 5 : 1;
                const keys: Record<string, number> = {
                  ArrowUp: y + step,
                  ArrowRight: y + step,
                  ArrowDown: y - step,
                  ArrowLeft: y - step,
                  Home: min,
                  End: max,
                };
                if (!Object.hasOwn(keys, e.key)) return;
                e.preventDefault();
                e.stopPropagation();
                move(keys[e.key]);
              }}
            />
          );
        })}
      </div>
      <div className="curveBottom">
        <output>
          {travel[selected]}% in · {points[selected]}% out
        </output>
        <button
          type="button"
          disabled={!dirty || disabled}
          onClick={() => set(undefined)}
        >
          Undo
        </button>
        <button
          type="button"
          className="primary"
          disabled={!dirty || disabled}
          onClick={() => {
            apply(points.join() === travel.join() ? undefined : points);
            set(undefined);
          }}
        >
          Apply curve
        </button>
      </div>
      {cross && <small>Applies to the mouse and controller.</small>}
    </section>
  );
}
