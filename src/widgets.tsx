import { response, type ResponseCurve } from "./input-curves";
import { usePhysical } from "./physical";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { meterHeight, peakColor, meterBands } from "./level-scale";
import { db, letter, meterLevel, type Side, type Snapshot } from "./api";
import { listen, watchMeter, type Bus } from "./motion";

import { drawLogoBars, logoPulse, stillBars } from "./logo-bars";
import { fitCanvas } from "./fit-canvas";
export { Pop } from "./pop";
export function Logo({ live = false }: { live?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = stillBars;
    let state = still;
    const key = () =>
      state.map((b) => b.height.toFixed(2) + "," + b.glow.toFixed(2)).join();
    const resting = key();
    let drawn = resting;
    const draw = () => {
      const { width, height } = canvas;
      if (live) {
        canvas.toggleAttribute(
          "data-pulse",
          state !== still && !ctx.isContextLost?.(),
        );
        if (state === still) {
          ctx.reset();
          return;
        }
      }
      // The mark sits in a 41 by 40 box around (-4, -8).
      const scale = Math.min(width / 41, height / 40);
      ctx.reset();
      ctx.translate(width / 2, height / 2);
      ctx.scale(scale, scale);
      drawLogoBars(ctx, state, scale);
    };
    const unfit = fitCanvas(canvas, draw);
    if (!live) return unfit;
    const lost = () => canvas.removeAttribute("data-pulse");
    canvas.addEventListener("contextlost", lost);
    canvas.addEventListener("contextrestored", draw);
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let pulse = logoPulse("header");
    let frame: number | undefined;
    let master = 0,
      bass = 0,
      until = 0;
    const paint = (time: number) => {
      const active = time < until && !reduced.matches;
      state = reduced.matches
        ? still
        : pulse(time, active ? master : 0, active ? bass : 0);
      const next = key();
      if (next === resting) state = still;
      if (next !== drawn) {
        drawn = next;
        draw();
      }
      if (active || next !== resting) frame = requestAnimationFrame(paint);
      else {
        frame = undefined;
        pulse = logoPulse("header");
      }
    };
    // Level-only changes don't render the desk. Follow its existing transport
    // readings, leaving the display asleep once the last pulse has settled.
    const off = listen((packet) => {
      master = packet?.levels.master ?? 0;
      bass = packet?.levels.band_peaks?.[0]?.[3] ?? 0;
      // Below a hundredth of a pixel. Also let a disconnected source fade
      // after one missed slow reading (500 ms).
      until = master > 1e-8 || bass > 1e-4 ? performance.now() + 750 : 0;
      if (until && !reduced.matches && frame === undefined)
        frame = requestAnimationFrame(paint);
    });
    const restart = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      paint(performance.now());
    };
    reduced.addEventListener("change", restart);
    return () => {
      off();
      unfit();
      canvas.removeEventListener("contextlost", lost);
      canvas.removeEventListener("contextrestored", draw);
      if (frame !== undefined) cancelAnimationFrame(frame);
      reduced.removeEventListener("change", restart);
    };
  }, [live]);
  return <canvas ref={ref} className="logo" aria-hidden="true" />;
}
/** Scrolls to a control, focuses it and outlines it for a moment. */
export function pointOut(spot: HTMLElement) {
  spot.scrollIntoView({ block: "center" });
  spot.querySelector<HTMLElement>("input,select,button,summary")?.focus();
  spot.classList.add("found");
  setTimeout(() => spot.classList.remove("found"), 1600);
}
export function ChannelMeter({
  s,
  i,
  horizontal = false,
}: {
  s: Snapshot;
  i: Side;
  horizontal?: boolean;
}) {
  const { levels } = s.view;
  const legacy = s.review && !levels.pre_fader;
  return (
    <Meter
      bus={s.review ? undefined : i}
      horizontal={horizontal}
      channel
      rms={levels.pre_rms?.[i]}
      v={meterLevel(levels, i)}
      label={
        "Channel " + letter(i) + (legacy ? " after fader" : " before fader")
      }
    />
  );
}

const track = "#323a40";
const inputBands = meterBands(true),
  legacyBands = meterBands(true, true),
  outputBands = meterBands(false);
/** The filled bar with its colour bands, and the held peak line above it. */
function drawMeter(
  canvas: HTMLCanvasElement,
  channel: boolean,
  horizontal: boolean,
  level: number,
  peak: number,
  bands: typeof inputBands,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const length = horizontal ? canvas.width : canvas.height,
    across = horizontal ? canvas.height : canvas.width;
  // Distances from the quiet end, on whole pixels.
  const fill = (start: number, end: number, color: string) => {
    const from = Math.round(start),
      to = Math.round(end);
    ctx.fillStyle = color;
    if (horizontal) ctx.fillRect(from, 0, to - from, across);
    else ctx.fillRect(0, length - to, across, to - from);
  };
  fill(0, length, track);
  let from = 0;
  for (const { size, color } of bands) {
    if (from >= level) break;
    fill(from * length, Math.min(from + size, level) * length, color);
    from += size;
  }
  if (!(peak > 0)) return;
  const line = 4 * devicePixelRatio;
  fill(peak * length - line, peak * length, peakColor(peak, channel));
}

export function Meter({
  v,
  rms,
  channel = false,
  label,
  bus,
  horizontal = false,
}: {
  v: number;
  rms?: number;
  channel?: boolean;
  label: string;
  bus?: Bus;
  horizontal?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const shown = useRef([0, 0]);
  const bands = !channel ? outputBands : rms == null ? legacyBands : inputBands;
  const paint = useCallback(
    (level: number, peak: number) => {
      shown.current = [level, peak];
      const canvas = ref.current;
      if (canvas) drawMeter(canvas, channel, horizontal, level, peak, bands);
    },
    [channel, horizontal, bands],
  );
  useEffect(
    () =>
      fitCanvas(ref.current!, () => paint(shown.current[0], shown.current[1])),
    [paint],
  );
  useEffect(() => {
    if (bus != null) return watchMeter(bus, paint);
  }, [bus, paint]);
  const pct = meterHeight(rms ?? v, channel) * 100;
  const peak = meterHeight(v, channel);
  // A recording has no moving reading. Its levels come with the snapshot.
  useEffect(() => {
    if (bus == null) paint(pct / 100, peak);
  }, [bus, paint, pct, peak]);
  const value = rms == null ? db(v) : db(rms) + " RMS, " + db(v) + " peak";
  return (
    <div
      className={"vu " + (horizontal ? "horizontal" : "vertical")}
      data-hint={label}
      role="meter"
      aria-label={label}
      aria-valuenow={pct}
      aria-valuetext={value}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <canvas ref={ref} aria-hidden="true" />
    </div>
  );
}

type Props = {
  face?: ReactNode;
  name: string;
  signal: string;
  v: number;
  on: (n: number) => void;
  max?: number;
  min?: number;
  zero?: number;
  step?: number;
  units?: "db" | "percent" | "pitch" | "cross" | "blend" | "color";
  hint?: string;
  muted?: boolean;
};
function useGesture({
  v,
  on,
  min = 0,
  max = 1,
  zero = 1,
  step = 0.01,
  units = "percent",
  name,
  signal,
  muted,
  hint,
}: Props) {
  const [shadow, set] = useState<number>();
  const timeout = useRef(0);
  useEffect(() => () => clearTimeout(timeout.current), []);
  // A tempo-range change can arrive while the last drag is still visible.
  // Native range inputs clamp immediately. Keep the cap and the displayed
  // value on that same scale, including the first paint after the change.
  const shown = Math.min(max, Math.max(min, shadow ?? v));
  useLayoutEffect(() => {
    if (
      shadow !== undefined &&
      (muted || shadow < min || shadow > max || shadow === v)
    ) {
      clearTimeout(timeout.current);
      set(undefined);
    }
  }, [v, shadow, min, max, muted]);
  const fraction = (shown - min) / (max - min);
  const value =
    units === "color"
      ? Math.abs(shown) < 0.005
        ? "DRY"
        : (shown < 0 ? "−" : "+") + Math.round(100 * Math.abs(shown))
      : units === "db"
        ? shown === 0
          ? "KILL"
          : db(shown).replace(" dB", "")
        : units === "pitch"
          ? (shown > 0 ? "+" : "") + shown.toFixed(2) + "%"
          : units === "cross"
            ? Math.abs(shown) < 0.005
              ? "Mid"
              : (shown < 0 ? "L " : "R ") + Math.round(Math.abs(shown) * 100)
            : units === "blend"
              ? shown === 0
                ? "Cue"
                : shown === 1
                  ? "MST"
                  : Math.round(100 * shown) + "%"
              : Math.round(100 * shown) + "%";
  const explain =
    name +
    " · " +
    value +
    (units === "db" && shown !== 0 ? " dB" : "") +
    (hint ? " · " + hint : "");
  function change(raw: number) {
    if (muted) return;
    const n = Number(
      Math.min(max, Math.max(min, Math.round(raw / step) * step)).toFixed(5),
    );
    hold(n);
    on(n);
  }
  /** Shows a value until the desk does, at most this long. */
  function hold(n: number, ms = 310) {
    set(n);
    clearTimeout(timeout.current);
    timeout.current = window.setTimeout(() => set(undefined), ms);
  }
  const attr = {
    "data-signal": signal,
    "data-midi":
      signal &&
      (/^[0-7]\./.test(signal)
        ? "abcdefgh"[Number(signal[0])] + signal.slice(1)
        : "mix." + (signal === "level" ? "phones" : signal)),
    "data-shown": shown,
    "data-hint":
      signal === "master"
        ? "Master level"
        : signal === "level"
          ? "Headphone level"
          : name,
    "aria-description": hint,
  };
  return {
    min,
    max,
    zero,
    step,
    shown,
    fraction,
    value,
    explain,
    change,
    hold,
    attr,
  };
}

// The dispatch target can change on a new load even if the displayed
// value stayed the same. Keep the controls still on unrelated desk ticks.
function useControlAction<T extends unknown[]>(action?: (...args: T) => void) {
  const handler = useRef(action);
  useLayoutEffect(() => {
    handler.current = action;
  }, [action]);
  return useCallback((...args: T) => handler.current?.(...args), []);
}
export function Dial({ on, ...props }: Props) {
  const move = useControlAction(on);
  return <Knob {...props} on={move} />;
}
// A single accessible control works with vertical drag, horizontal drag,
// keyboard steps and a fine adjustment modifier.
const Knob = memo(function Knob(props: Props) {
  const { name } = props;
  const {
    min,
    max,
    zero,
    step,
    shown,
    fraction,
    value,
    explain,
    change,
    attr,
  } = useGesture(props);
  const { ghost, locked, hint, pickup } = usePhysical(
    attr["data-midi"],
    fraction,
  );
  const muted = props.muted || locked;
  const from = useRef({ x: 0, y: 0, v: 0 });
  const end = 134 * (fraction * 2 - 1);
  const angle = (x: number) => ((x - 90) * Math.PI) / 180;
  const pt = (x: number) =>
    [22 + 19 * Math.cos(angle(x)), 22 + 19 * Math.sin(angle(x))].join(" ");
  const arc = (a: number, b: number) =>
    "M" + pt(a) + " A19 19 0 " + (b - a > 180 ? 1 : 0) + " 1 " + pt(b);
  const origin = (((zero - min) / (max - min)) * 2 - 1) * 134;
  return (
    <div
      className="dial"
      {...attr}
      data-disabled={muted || undefined}
      data-hint={hint || attr["data-hint"]}
      data-offset={ghost != null || undefined}
      data-pickup={pickup}
    >
      <div
        className="rotor"
        tabIndex={muted ? -1 : 0}
        role="slider"
        aria-disabled={muted}
        aria-label={name}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={shown}
        aria-valuetext={explain}
        aria-description={hint || undefined}
        onPointerDown={(e) => {
          if (muted || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          from.current = { x: e.clientX, y: e.clientY, v: shown };
        }}
        onPointerMove={(e) => {
          if (!muted && e.currentTarget.hasPointerCapture(e.pointerId)) {
            const a = from.current;
            const next =
              a.v +
              ((a.y - e.clientY + e.clientX - a.x) * (max - min)) /
                (e.shiftKey ? 640 : 148);
            // The mouse gets a center detent, like the two central MIDI values.
            change(
              props.units === "color" && !e.shiftKey && Math.abs(next) < 0.025
                ? 0
                : next,
            );
          }
        }}
        onDoubleClick={() => !muted && change(zero)}
        onKeyDown={(e) => {
          if (muted) return;
          const n = e.shiftKey ? step : step * 4;
          const keys: Record<string, number> = {
            ArrowDown: shown - n,
            ArrowLeft: shown - n,
            ArrowUp: shown + n,
            ArrowRight: shown + n,
            Home: min,
            End: max,
            Enter: zero,
          };
          if (e.key in keys) {
            e.stopPropagation();
            e.preventDefault();
            change(keys[e.key]);
          }
        }}
      >
        <svg viewBox="0 0 44 44" aria-hidden="true" fill="none">
          <path d={arc(-134, 134)} stroke="#080b0f" strokeWidth={4} />
          <path d={arc(-134, 134)} stroke="#444c56" strokeWidth={2} />
          {end !== origin && (
            <path
              d={arc(Math.min(origin, end), Math.max(origin, end))}
              stroke="currentColor"
              strokeWidth={2.7}
              strokeLinecap="round"
            />
          )}
          <path d="M22 0V4" stroke="#d7e1ea" strokeWidth="1.4" />
        </svg>
        <i />
        <b style={{ transform: "rotate(" + end + "deg)" }} />
        {ghost != null && (
          <b
            aria-hidden="true"
            className="ghostPointer"
            style={{ transform: "rotate(" + 134 * (ghost * 2 - 1) + "deg)" }}
          />
        )}
      </div>
      <div className="dialTitle">
        <span>{props.face ?? name}</span>
        <output>{value}</output>
      </div>
    </div>
  );
});

type FaderProps = Props & {
  curve?: ResponseCurve;
  readout?: string;
  onReset?: () => void;
  pickup?: number;
  parked?: boolean;
  vertical?: boolean;
  pitch?: boolean;
  small?: boolean;
};
export function Fader({ on, onReset, ...props }: FaderProps) {
  const move = useControlAction(on);
  const reset = useControlAction(onReset);
  if (props.curve) {
    const { curve, v, min = 0, max = 1 } = props;
    const range = max - min;
    return (
      <Rail
        {...props}
        v={min + response((v - min) / range, curve, true) * range}
        on={(x) => move(min + response((x - min) / range, curve) * range)}
        onReset={onReset && reset}
      />
    );
  }
  return <Rail {...props} on={move} onReset={onReset && reset} />;
}
function railClass({ vertical, pitch, small }: FaderProps) {
  return (
    "rail " +
    (vertical ? "vertical " : "horizontal ") +
    (pitch ? "pitch " : "") +
    (small ? "small " : "")
  );
}

function capStyle(fraction: number, pitch?: boolean) {
  return {
    "--fill": 100 * (pitch ? 1 - fraction : fraction) + "%",
  } as CSSProperties;
}
const Rail = memo(function Rail(props: FaderProps) {
  const { pitch, name, vertical } = props;
  const {
    min,
    max,
    zero,
    step,
    shown,
    fraction,
    value,
    change,
    hold,
    explain,
    attr,
  } = useGesture(props);
  // A press on the tempo rail takes hold of the fader where it is. It never
  // pulls it to the pointer, so a click beside the cap changes no tempo.
  const grip = useRef<{
    id: number;
    y: number;
    start: number;
    slack: number;
    scale: number;
  } | null>(null);
  const { ghost, locked, hint, pickup } = usePhysical(
    attr["data-midi"],
    fraction,
    props.parked,
    props.curve,
  );
  const muted = props.muted || locked;
  const reset = () => {
    if (muted) return;
    if (props.onReset) {
      hold(zero, 1000);
      props.onReset();
    } else change(zero);
  };
  return (
    <label
      className={railClass(props)}
      {...attr}
      data-disabled={muted || undefined}
      data-hint={
        [props.hint, hint].filter(Boolean).join(" · ") || attr["data-hint"]
      }
      data-offset={ghost != null || undefined}
      data-pickup={pickup}
      aria-description={
        pitch && !muted
          ? (props.pickup != null && props.pickup >= min && props.pickup <= max
              ? "Move to the amber mark to pick up the tempo. "
              : "") + "Shift + drag for fine tempo."
          : attr["aria-description"]
      }
    >
      <span>{props.face ?? name}</span>
      <output>{props.readout ?? value}</output>
      <div className="railBase">
        <i className="scale" />
        <i className="track" />
        <b className="cap" style={capStyle(fraction, pitch)} />
        {props.pickup != null && (
          // Where the tempo really is, at the end of the rail if it is beyond.
          <b
            aria-hidden="true"
            className="cap effectiveCap"
            style={capStyle(
              Math.min(1, Math.max(0, (props.pickup - min) / (max - min))),
              pitch,
            )}
          />
        )}
        {ghost != null && (
          <b
            aria-hidden="true"
            className="cap ghostCap"
            style={capStyle(ghost, pitch)}
          />
        )}
        <input
          type="range"
          disabled={muted}
          step={step}
          value={shown}
          min={min}
          max={max}
          aria-label={name}
          aria-valuetext={explain}
          aria-description={hint || undefined}
          aria-orientation={vertical ? "vertical" : "horizontal"}
          onPointerDown={(e) => {
            if (!pitch || muted || e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            const rail = e.currentTarget.parentElement!;
            const { height } = rail
              .querySelector(".track")!
              .getBoundingClientRect();
            grip.current = {
              id: e.pointerId,
              y: e.clientY,
              start: shown,
              slack: e.shiftKey ? 0 : 3,
              scale: e.shiftKey ? step : (max - min) / height,
            };
          }}
          onPointerMove={(e) => {
            const drag = grip.current;
            if (
              !muted &&
              drag &&
              drag.id === e.pointerId &&
              e.currentTarget.hasPointerCapture(e.pointerId)
            ) {
              e.preventDefault();
              const moved = e.clientY - drag.y;
              // The hand trembles in a double click.
              if (Math.abs(moved) < drag.slack) return;
              if (drag.slack) drag.y += Math.sign(moved) * (drag.slack - 1);
              drag.slack = 0;
              change(drag.start + (e.clientY - drag.y) * drag.scale);
            }
          }}
          onLostPointerCapture={() => {
            grip.current = null;
          }}
          onChange={(e) => {
            if (!muted && !grip.current) change(+e.target.value);
          }}
          onDoubleClick={reset}
          onKeyDown={(e) => {
            if (e.key === "Enter") reset();
          }}
        />
      </div>
    </label>
  );
});
