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
import {
  meterHeight,
  markerPosition,
  peakColor,
  meterBands,
} from "./level-scale";
import { db, letter, meterLevel, type Side, type Snapshot } from "./api";
import { watchMeter, type Bus } from "./motion";
import { Icon } from "./icons";

import { bars, logoPulse } from "./logo-bars";
export function Logo({ levels }: { levels?: Snapshot["view"]["levels"] }) {
  const group = useRef<SVGGElement>(null);
  const input = useRef(levels);
  useLayoutEffect(() => {
    input.current = levels;
  }, [levels]);
  useLayoutEffect(() => {
    const g = group.current;
    if (!g || !input.current) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const pulse = logoPulse("header");
    let frame = 0;
    const paint = (time: number) => {
      const l = input.current;
      const motion = !reduced.matches;
      const state = pulse(time, l?.master ?? 0, l?.band_peaks?.[0]?.[3] ?? 0);
      state.forEach(({ height, y }, i) => {
        const bar = g.children[i];
        bar.setAttribute("height", String(motion ? height : bars[i][1]));
        bar.setAttribute("y", String(motion ? y : 12 - bars[i][1] / 2));
      });
      const light = state[0].glow;
      g.style.filter =
        motion && light > 0.01
          ? "brightness(" +
            (1 + light) +
            ") drop-shadow(0 0 2px rgba(150,120,255," +
            light +
            "))"
          : "none";
      if (motion) frame = requestAnimationFrame(paint);
    };
    const restart = () => {
      cancelAnimationFrame(frame);
      paint(performance.now());
    };
    reduced.addEventListener("change", restart);
    restart();
    return () => {
      cancelAnimationFrame(frame);
      reduced.removeEventListener("change", restart);
    };
  }, []);
  return (
    <svg className="logo" aria-hidden="true" viewBox="-4 -8 41 40">
      <g ref={group} transform="translate(3.8 0) skewX(-16)">
        {bars.map(([x, h, color]) => (
          <rect
            key={x}
            x={x}
            width={4}
            y={12 - h / 2}
            height={h}
            rx={0.85}
            fill={color}
          />
        ))}
      </g>
    </svg>
  );
}
/** Scrolls to a control, focuses it and outlines it for a moment. */
export function pointOut(spot: HTMLElement) {
  spot.scrollIntoView({ block: "center" });
  spot.querySelector<HTMLElement>("input,select,button,summary")?.focus();
  spot.classList.add("found");
  setTimeout(() => spot.classList.remove("found"), 1600);
}
export function Pop({
  closeId,
  dismissOutside = false,
  title,
  heading,
  close,
  children,
}: {
  title: string;
  heading?: ReactNode;
  closeId?: string;
  dismissOutside?: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const r = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);
  const outside = (target: EventTarget, x: number, y: number) => {
    if (!r.current || target !== r.current) return false;
    const b = r.current.getBoundingClientRect();
    return x < b.left || x >= b.right || y < b.top || y >= b.bottom;
  };
  useEffect(() => {
    const el = r.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={r}
      // React also reports the Escape that closes a dialog inside this one.
      onCancel={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      aria-label={title}
      onPointerDownCapture={(e) => {
        pressedOutside.current =
          dismissOutside &&
          e.button === 0 &&
          outside(e.target, e.clientX, e.clientY);
      }}
      onClick={(e) => {
        if (
          pressedOutside.current &&
          dismissOutside &&
          outside(e.target, e.clientX, e.clientY)
        )
          close();
        pressedOutside.current = false;
      }}
    >
      <div className="popHead">
        {heading ?? <h2>{title}</h2>}
        <button data-id={closeId} onClick={close} aria-label="Close">
          <Icon name="close" size={19} />
        </button>
      </div>
      {children}
    </dialog>
  );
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

function bands(channel: boolean) {
  return meterBands(channel).map((band, i) => (
    <span key={i} style={{ flex: band.size, backgroundColor: band.color }} />
  ));
}
const inputBands = bands(true),
  outputBands = bands(false);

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
  const ref = useRef<HTMLElement>(null);
  const tick = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (bus != null && ref.current && tick.current)
      return watchMeter(bus, ref.current, tick.current, horizontal);
  }, [bus, horizontal]);
  const pct = meterHeight(rms ?? v, channel) * 100;
  const peak = meterHeight(v, channel);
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
      <i aria-hidden="true">{channel ? inputBands : outputBands}</i>
      <b
        key={bus ?? "offline"}
        ref={ref}
        style={{
          transform:
            (horizontal ? "scaleX(" : "scaleY(") +
            (bus != null ? 1 : 1 - pct / 100) +
            ")",
        }}
      />
      <span
        ref={tick}
        className="peakMark"
        aria-hidden="true"
        key={"mark" + (bus ?? "offline")}
        style={{
          transform: markerPosition(bus == null ? peak : 0, horizontal),
          color: peakColor(bus == null ? peak : 0, channel),
        }}
      />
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
    set(n);
    on(n);
    clearTimeout(timeout.current);
    timeout.current = window.setTimeout(() => set(undefined), 310);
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
    attr,
  };
}

// A single accessible control works with vertical drag, horizontal drag,
// keyboard steps and a fine adjustment modifier.
export function Dial(props: Props) {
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
  const { ghost, locked, hint } = usePhysical(attr["data-midi"], fraction);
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
}

type FaderProps = Props & {
  onReset?: () => void;
  pickup?: number;
  parked?: boolean;
  vertical?: boolean;
  pitch?: boolean;
  small?: boolean;
};
// Keep the native range untouched when only the mixer clock or another
// channel changed. The dispatch target can change on a new load even if
// the displayed value stayed the same.
export function Fader({ on, ...props }: FaderProps) {
  const handler = useRef(on);
  useLayoutEffect(() => {
    handler.current = on;
  }, [on]);
  const move = useCallback((n: number) => handler.current(n), []);
  return <Rail {...props} on={move} />;
}
const Rail = memo(function Rail(props: FaderProps) {
  const { vertical, pitch, name, small } = props;
  const {
    min,
    max,
    zero,
    step,
    shown,
    fraction,
    value,
    change,
    explain,
    attr,
  } = useGesture(props);
  const fine = useRef<{ id: number; y: number; start: number } | null>(null);
  const { ghost, locked, hint } = usePhysical(
    attr["data-midi"],
    fraction,
    !!pitch && (props.pickup != null || !!props.parked),
  );
  const muted = props.muted || locked;
  const reset = () => {
    if (muted) return;
    if (props.onReset) props.onReset();
    else change(zero);
  };
  const fill = 100 * (pitch ? 1 - fraction : fraction);
  const style = { "--fill": fill + "%" } as CSSProperties;
  return (
    <label
      className={
        "rail " +
        (vertical ? "vertical " : "horizontal ") +
        (pitch ? "pitch " : "") +
        (small ? "small " : "")
      }
      {...attr}
      data-disabled={muted || undefined}
      data-hint={hint || attr["data-hint"]}
      data-offset={ghost != null || undefined}
      aria-description={
        pitch && !muted
          ? (props.pickup != null
              ? "Move to the amber mark to pick up the tempo. "
              : "") + "Shift + drag for fine tempo."
          : attr["aria-description"]
      }
    >
      <span>{props.face ?? name}</span>
      <output>{value}</output>
      <div className="railBase">
        <i className="scale" />
        <i className="track" />
        {props.pickup != null && (
          <i
            className="pickup"
            style={{
              top:
                Math.min(
                  99,
                  Math.max(1, ((props.pickup - min) / (max - min)) * 100),
                ) + "%",
            }}
          />
        )}
        <b className="cap" style={style} />
        {ghost != null && (
          <b
            aria-hidden="true"
            className="cap ghostCap"
            style={
              {
                "--fill": 100 * (pitch ? 1 - ghost : ghost) + "%",
              } as CSSProperties
            }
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
          aria-orientation={vertical ? "vertical" : "horizontal"}
          onPointerDown={(e) => {
            if (!pitch || muted || e.button !== 0 || !e.shiftKey) return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            fine.current = { id: e.pointerId, y: e.clientY, start: shown };
          }}
          onPointerMove={(e) => {
            const drag = fine.current;
            if (
              !muted &&
              drag &&
              drag.id === e.pointerId &&
              e.currentTarget.hasPointerCapture(e.pointerId)
            ) {
              e.preventDefault();
              change(drag.start + (e.clientY - drag.y) * step);
            }
          }}
          onLostPointerCapture={() => {
            fine.current = null;
          }}
          onChange={(e) => {
            if (!muted && !fine.current) change(+e.target.value);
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
