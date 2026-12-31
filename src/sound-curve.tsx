import { bandChange, masterDynamics } from "./dynamics-curve";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import { send, HZ, type EqPoint, type Frame } from "./api";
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
const frequencies = Array.from({ length: 30 }, (_, i) =>
  Math.round(20 * 2 ** ((i + 0.5) / 3)),
);
function readings(meter?: Levels) {
  return {
    peak: label(meter?.peak ?? -120),
    rms: label(meter?.rms ?? -120),
    hot: (meter?.peak ?? -120) > 0,
    hints: frequencies.map(
      (hz, i) => hz + " Hz · " + label(meter?.bands[i] ?? -120) + " dBFS",
    ),
  };
}
const quiet = readings();
function trace(height: (i: number) => number) {
  let path = "M0 " + height(0).toFixed(2);
  for (let i = 0; i < 29; i++) {
    path +=
      " Q" +
      (i * 10 + 5) +
      " " +
      height(i).toFixed(2) +
      " " +
      (i * 10 + 10) +
      " " +
      ((height(i) + height(i + 1)) / 2).toFixed(2);
  }
  path += " Q295 " + height(29).toFixed(2) + " 300 " + height(29).toFixed(2);
  return path;
}
const busName = {
  master: "Master",
  phones: "Headphones",
  speakers: "Speakers",
};
type Bus = keyof typeof busName;
type Target = {
  display: (next: typeof quiet) => void;
  dynamics: () => number[][] | undefined;
  draw: (path: string, up: string, down: string) => void;
};

// The Master panel and the waveform monitor can be open together. Read the
// bus and smooth its curves once, then paint the same paths in both places.
const spectra = new Map<Bus, { targets: Set<Target>; stop: () => void }>();
function subscribe(bus: Bus, target: Target) {
  let spectrum = spectra.get(bus);
  if (!spectrum) {
    const targets = new Set<Target>();
    spectrum = { targets, stop: runSpectrum(bus, targets) };
    spectra.set(bus, spectrum);
  }
  spectrum.targets.add(target);
  return () => {
    spectrum.targets.delete(target);
    if (!spectrum.targets.size) {
      spectrum.stop();
      spectra.delete(bus);
    }
  };
}

/** Height for a change in dB. It eases off toward the edge of the graph, where
 * loud music already sits, and never crosses it. */
const reach = (db: number, room: number) =>
  room > 0 ? room * (1 - Math.exp((-3.5 * db) / room)) : 0;

function runSpectrum(bus: Bus, targets: Set<Target>) {
  let active = true;
  let timer: number;
  const lift = new Float32Array(30),
    cut = new Float32Array(30);
  const values = new Float32Array(30);
  let frame = 0,
    last = performance.now();
  let target: number[] = [];
  const height = (i: number) => 100 * (1 - values[i]);
  function advanceLevels(dt: number) {
    const attack = 1 - Math.exp(-dt / 55),
      release = 1 - Math.exp(-dt / 240);
    let moving = false;
    for (let i = 0; i < values.length; i++) {
      const v = clamp(1 + (target[i] ?? -120) / 72, 0, 1);
      const diff = v - values[i];
      if (Math.abs(diff) < 0.001) values[i] = v;
      else {
        values[i] += diff * (diff > 0 ? attack : release);
        moving = true;
      }
    }
    return moving;
  }
  function paintCurve(dt: number) {
    let moving = false;
    const path = trace(height);
    let upPath = "",
      downPath = "";
    const dynamics = targets.values().next().value?.dynamics();
    if (dynamics) {
      const blend = 1 - Math.exp(-dt / 85);
      function adjust(buffer: Float32Array, i: number, targetDb: number) {
        const delta = targetDb - buffer[i];
        if (Math.abs(delta) < 0.01) buffer[i] = targetDb;
        else {
          buffer[i] += delta * blend;
          moving = true;
        }
      }
      for (let i = 0; i < 30; i++) {
        const [up, down] = bandChange(dynamics, i);
        adjust(lift, i, up);
        adjust(cut, i, down);
      }
      // The curve is the result. Show where each band came from: up from
      // below where it was lifted, down from above where it was cut.
      upPath = trace((i) => height(i) + reach(lift[i], 100 - height(i)));
      downPath = trace((i) => height(i) - reach(cut[i], height(i)));
    } else {
      lift.fill(0);
      cut.fill(0);
    }
    targets.forEach((target) => target.draw(path, upPath, downPath));
    return moving;
  }
  function paint(now: number) {
    const dt = Math.max(0, now - last);
    // The graph needs no more than 60 frames a second, and each one makes the
    // window paint.
    if (dt < 12) {
      frame = requestAnimationFrame(paint);
      return;
    }
    last = now;
    const moving = advanceLevels(dt);
    const settling = paintCurve(dt);
    frame = moving || settling ? requestAnimationFrame(paint) : 0;
  }
  async function read() {
    try {
      const next = await send<Levels>("spectrum", {
        phones: bus === "phones",
        speakers: bus === "speakers",
      });
      if (!active) return;
      const text = readings(next);
      targets.forEach((target) => target.display(text));
      target = next.bands;
    } catch {
      if (!active) return;
      targets.forEach((target) => target.display(quiet));
      target = [];
    }
    if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(paint);
    }
    if (active) timer = window.setTimeout(read, 60);
  }
  void read();
  return () => {
    active = false;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
  };
}

export function Spectrum({
  view,
  bus,
  compact = false,
}: {
  view: Frame;
  bus: Bus;
  compact?: boolean;
}) {
  const dynamics =
    bus === "master"
      ? masterDynamics(view.board.output, view.levels)
      : undefined;
  const latest = useRef(dynamics);
  useEffect(() => {
    latest.current = dynamics;
  }, [dynamics]);
  return (
    <SpectrumPlot
      bus={bus}
      compact={compact}
      dynamics={!!dynamics}
      latest={latest}
    />
  );
}

// Deck positions change on every snapshot. The chart's structure changes
// only when switching bus, layout or dynamics mode.
const SpectrumPlot = memo(function SpectrumPlot({
  bus,
  compact,
  dynamics,
  latest,
}: {
  bus: Bus;
  compact: boolean;
  dynamics: boolean;
  latest: RefObject<number[][] | undefined>;
}) {
  const area = useRef<HTMLDivElement>(null);
  const peak = useRef<HTMLOutputElement>(null);
  const rms = useRef<HTMLOutputElement>(null);
  const higher = useRef<SVGPathElement>(null),
    lower = useRef<SVGPathElement>(null);
  const line = useRef<SVGPathElement>(null);
  const fill = useRef<SVGPathElement>(null);
  useEffect(() => {
    const bins = area.current!.querySelectorAll("i");
    let previous: typeof quiet | undefined;
    let base = "";
    return subscribe(bus, {
      // Update the readouts on the bus clock alongside the paths. Neither
      // plot needs a React render for a new level or a changing hover hint.
      display(next) {
        if (peak.current && next.peak !== previous?.peak)
          peak.current.value = next.peak;
        if (peak.current && next.hot !== previous?.hot)
          peak.current.classList.toggle("bad", next.hot);
        if (rms.current && next.rms !== previous?.rms)
          rms.current.value = next.rms;
        for (let i = 0; i < bins.length; i++)
          if (next.hints[i] !== previous?.hints[i])
            bins[i].dataset.hint = next.hints[i];
        previous = next;
      },
      dynamics: () => latest.current,
      draw(path, up, down) {
        if (path !== base) {
          line.current?.setAttribute("d", path);
          fill.current?.setAttribute("d", path + " V100 H0 Z");
          base = path;
        }
        if (higher.current && higher.current.getAttribute("d") !== up)
          higher.current.setAttribute("d", up);
        if (lower.current && lower.current.getAttribute("d") !== down)
          lower.current.setAttribute("d", down);
      },
    });
  }, [bus, compact, latest]);
  function caption() {
    return (
      <figcaption>
        <b>
          {busName[bus]}
          {!compact && " spectrum"}
        </b>
        {dynamics && (
          <span>
            <span style={{ color: "var(--accent)" }}>Lift</span> /{" "}
            <span style={{ color: "#ffb260" }}>Cut</span>
          </span>
        )}
        {!compact && (
          <span>
            RMS <output ref={rms}>{quiet.rms}</output>
          </span>
        )}
        <span>
          {!compact && "Peak "}
          <output ref={peak}>{quiet.peak}</output> dBFS
        </span>
      </figcaption>
    );
  }

  return (
    <figure
      className="busSpectrum"
      data-id={compact ? "monitor-spectrum" : "spectrum"}
      aria-label={compact ? "Master spectrum" : undefined}
    >
      {caption()}
      <div
        ref={area}
        className="spectrumCurve"
        role="img"
        aria-label="Output power by one-third octave from 20 Hz to 20 kHz"
      >
        <svg
          viewBox="0 0 300 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {/* Fills the box, so that a new curve never changes the painted area.
              That would make the window build its layers again. */}
          <rect width="300" height="100" fill="#0000" />
          <path ref={fill} fill="currentColor" fillOpacity=".14" />
          <path
            ref={line}
            opacity={dynamics ? 0 : 1}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            vectorEffect="non-scaling-stroke"
          />
          {dynamics && (
            <g fill="none" strokeWidth="1.6">
              <path
                ref={lower}
                stroke="#ffb260"
                vectorEffect="non-scaling-stroke"
              />
              <path
                ref={higher}
                stroke="currentColor"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )}
        </svg>
        {quiet.hints.map((hint, i) => (
          <i key={i} data-hint={hint} />
        ))}
      </div>
      <div className="spectrumLegend">
        {(compact
          ? [20, 200, 2000, 20000]
          : [20, 100, 500, 2000, 10000, 20000]
        ).map((hz) => (
          <span key={hz} style={{ left: x(hz) + "%" }}>
            {hz >= 1000 ? hz / 1000 + "k" : hz}
          </span>
        ))}
      </div>
    </figure>
  );
});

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
            data-hint="Shift holds frequency · Double-click for 0 dB"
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
