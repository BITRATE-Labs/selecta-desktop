import { useEffect, useRef, useState, type PointerEvent } from "react";
import { send, HZ, type EqPoint } from "./api";
export const basePoints: EqPoint[] = [
  63, 125, 250, 500, 1000, 2000, 4000, 8000,
].map((hz, i) => ({
  hz,
  q: 1.4,
  gain: 0,
  shape: i === 0 ? "low_shelf" : i === 7 ? "high_shelf" : "bell",
}));
const logX = (hz: number) => Math.log10(hz / 20) / 3;
const x = (hz: number) => 100 * logX(hz);
const y = (gain: number) => 50 - 3.5 * gain;
const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const label = (v: number) => (v <= -100 ? "−∞" : v.toFixed(1));
type Levels = { peak: number; rms: number; bands: number[] };
export function Spectrum({ phones }: { phones: boolean }) {
  const [meter, display] = useState<Levels>();
  useEffect(() => {
    let active = true;
    let timer: number;
    async function read() {
      try {
        const next = await send<Levels>("spectrum", { phones });
        if (active)
          display((prev) => ({
            ...next,
            bands: next.bands.map((v, i) =>
              Math.max(v, (prev?.bands[i] ?? -120) - 3.5),
            ),
          }));
      } catch {
        if (active) display(undefined);
      }
      if (active) timer = window.setTimeout(read, 60);
    }
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [phones]);
  return (
    <figure className="busSpectrum" data-id="spectrum">
      <figcaption>
        <b>{phones ? "Headphones" : "Master"} spectrum</b>
        <span>
          RMS <output>{label(meter?.rms ?? -120)}</output>
        </span>
        <span>
          Peak{" "}
          <output className={(meter?.peak ?? -120) > 0 ? "bad" : ""}>
            {label(meter?.peak ?? -120)}
          </output>{" "}
          dBFS
        </span>
      </figcaption>
      <div
        className="spectrumBars"
        role="img"
        aria-label="Output power by one-third octave from 20 Hz to 20 kHz"
      >
        {Array.from({ length: 30 }, (_, i) => {
          const v = meter?.bands[i] ?? -120;
          const hz = Math.round(20 * 2 ** ((i + 0.5) / 3));
          return (
            <i
              key={i}
              className={hz < 180 ? "bass" : hz < 2500 ? "body" : "air"}
              data-hint={hz + " Hz · " + label(v) + " dBFS"}
            >
              <b
                style={{ transform: "scaleY(" + clamp(1 + v / 72, 0, 1) + ")" }}
              />
            </i>
          );
        })}
      </div>
      <div className="spectrumLegend">
        {[20, 100, 500, 2000, 10000, 20000].map((hz) => (
          <span key={hz} style={{ left: x(hz) + "%" }}>
            {hz >= 1000 ? hz / 1000 + "k" : hz}
          </span>
        ))}
      </div>
    </figure>
  );
}

// Plot the response of the actual cascaded filters, not a spline through the
// controls. Overlapping bells add in dB. A shelf handle sets its plateau.
function section({ shape, hz, gain, q }: EqPoint) {
  const a = 10 ** (gain / 40),
    angle = (hz * 2 * Math.PI) / HZ,
    sin = Math.sin(angle),
    cos = Math.cos(angle);
  const alpha = sin / (2 * q);
  if (shape === "bell")
    return [
      1 + alpha * a,
      -2 * cos,
      1 - alpha * a,
      1 + alpha / a,
      -2 * cos,
      1 - alpha / a,
    ];
  const d = shape === "low_shelf" ? 1 : -1,
    c = cos * d,
    s = a + 1,
    t = a - 1,
    b = Math.sqrt(2 * a) * sin;
  return [
    a * (s - t * c + b),
    2 * d * a * (t - s * c),
    a * (s - t * c - b),
    s + t * c + b,
    -2 * d * (t + s * c),
    s + t * c - b,
  ];
}
export function curve(points: EqPoint[]) {
  const coeff = points.filter((p) => p.gain !== 0).map(section);
  return Array.from({ length: 201 }, (_, i) => {
    const angle = (2 * Math.PI * 20 * 1000 ** (i / 200)) / HZ;
    const sin = Math.sin(angle),
      cos = Math.cos(angle);
    const mag = (a: number, b: number, c: number) =>
      (b + (a + c) * cos) ** 2 + ((a - c) * sin) ** 2;
    let db = 0;
    for (const [b0, b1, b2, a0, a1, a2] of coeff)
      db += 10 * Math.log10(mag(b0, b1, b2) / mag(a0, a1, a2));
    return i * 0.5 + "," + y(db).toFixed(3);
  }).join(" ");
}
export function Graphic({
  points,
  disabled,
  set,
}: {
  points: EqPoint[];
  disabled: boolean;
  set: (n: number, p: EqPoint) => void;
}) {
  const [selected, choose] = useState(0);
  const p = points[selected];
  const field = useRef<HTMLDivElement>(null);
  function drag(e: PointerEvent<HTMLButtonElement>, i: number) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || disabled) return;
    const r = field.current!.getBoundingClientRect();
    const hz = clamp(
      Math.round(20 * 1000 ** ((e.clientX - r.left) / r.width)),
      25,
      18000,
    );
    const gain = clamp(
      Math.round(((50 - (100 * (e.clientY - r.top)) / r.height) / 3.5) * 2) / 2,
      -12,
      12,
    );
    set(i, { ...points[i], hz: e.shiftKey ? points[i].hz : hz, gain });
  }
  const change = (patch: Partial<EqPoint>) => {
    if (!disabled) set(selected, { ...p, ...patch });
  };
  return (
    <div className="graphicEQ">
      <div className="curveSurface" ref={field} data-id="eq-graph">
        <svg
          aria-hidden="true"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          {[63, 125, 250, 500, 1000, 2000, 4000, 8000].map((hz) => (
            <line key={hz} x1={x(hz)} x2={x(hz)} y1={0} y2={100} />
          ))}
          {[-12, -6, 0, 6, 12].map((db) => (
            <line
              key={db}
              x1={0}
              x2={100}
              y1={y(db)}
              y2={y(db)}
              className={!db ? "unity" : ""}
            />
          ))}
          <polyline points={curve(points)} />
        </svg>
        {points.map((point, i) => (
          <button
            key={i}
            type="button"
            data-id={"eq-point-" + i}
            aria-pressed={selected === i}
            aria-label={
              "Band " + (i + 1) + ", " + point.hz + " Hz, " + point.gain + " dB"
            }
            data-hint="Drag to shape · Shift holds frequency · Double-click for 0 dB"
            style={{ left: x(point.hz) + "%", top: y(point.gain) + "%" }}
            onPointerDown={(e) => {
              if (e.button === 0 && !disabled) {
                choose(i);
                e.currentTarget.setPointerCapture(e.pointerId);
              }
            }}
            onPointerMove={(e) => drag(e, i)}
            onFocus={() => choose(i)}
            onDoubleClick={() => set(i, { ...point, gain: 0 })}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                change({
                  gain: clamp(
                    p.gain + (e.key === "ArrowUp" ? 0.5 : -0.5),
                    -12,
                    12,
                  ),
                });
              }
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                change({
                  hz: clamp(
                    Math.round(
                      p.hz * 2 ** ((e.key === "ArrowLeft" ? -1 : 1) / 12),
                    ),
                    25,
                    18000,
                  ),
                });
              }
            }}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <div className="eqSettings">
        <select
          aria-label="Equalizer point"
          value={selected}
          onChange={(e) => choose(Number(e.target.value))}
        >
          {points.map((_, i) => (
            <option key={i} value={i}>
              Band {i + 1}
            </option>
          ))}
        </select>
        <select
          data-id="eq-shape"
          aria-label="Filter shape"
          value={p.shape}
          onChange={(e) =>
            change({ shape: e.target.value as EqPoint["shape"] })
          }
        >
          <option value="low_shelf">Low shelf</option>
          <option value="bell">Bell</option>
          <option value="high_shelf">High shelf</option>
        </select>
        <button
          data-id="eq-reset"
          onClick={() => set(selected, basePoints[selected])}
        >
          Reset band
        </button>
      </div>
      {(["hz", "gain", "q"] as const).map((k) => {
        if (k === "q" && p.shape !== "bell") return null;
        return (
          <label key={k} className="stripControl">
            <span>
              {k === "hz" ? "Frequency" : k === "gain" ? "Gain" : "Width · Q"}
            </span>
            <input
              type="range"
              data-id={"eq-" + k}
              min={k === "hz" ? logX(25) : k === "gain" ? -12 : 0.4}
              max={k === "hz" ? logX(18000) : k === "gain" ? 12 : 5}
              step={k === "hz" ? "any" : k === "gain" ? 0.5 : 0.1}
              value={k === "hz" ? logX(p.hz) : p[k]}
              aria-valuetext={
                p[k] + (k === "hz" ? " Hz" : k === "gain" ? " dB" : "")
              }
              onChange={(e) => {
                const v = e.target.valueAsNumber;
                change({
                  [k]:
                    k === "hz"
                      ? clamp(Math.round(20 * 1000 ** v), 25, 18000)
                      : v,
                });
              }}
              onDoubleClick={() => change({ [k]: basePoints[selected][k] })}
            />
            <output>
              {Number(p[k].toFixed(1))}
              {k === "hz" ? " Hz" : k === "gain" ? " dB" : ""}
            </output>
          </label>
        );
      })}
    </div>
  );
}
