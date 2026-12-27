import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { HZ, clock, send, type Marks } from "./api";
import { Navigator } from "./audio-window";
import { visibleBeats, zoomAround, type AudioWindow } from "./visible-audio";
import { Icon } from "./icons";
type Peak = [number, number, number, number];
export type Sound = {
  id: string;
  title: string;
  artist: string;
  marks: Marks;
  frames: number;
  limit: number;
  private: boolean;
  overview: Peak[];
  flags?: number[];
  beatgrid?: boolean;
  set?: boolean;
};
type Edge = "start" | "end";
const steps = [64, 16, 4, 1] as const;
export type Range = {
  start: number;
  end: number;
  edge: Edge;
  zoom: number;
  width: number;
  center: number;
  free: boolean;
};
const bound = (x: number, min: number, max: number) =>
  Math.max(min, Math.min(x, max));
const beat = (t: Sound) =>
  t.beatgrid === false ? HZ : (HZ * 60) / t.marks.bpm;
export function onGrid(t: Sound, frame: number, step: number) {
  const size = beat(t) * step;
  const grid = t.marks.grid;
  // Always round the absolute grid position. Adding rounded beat lengths
  // repeatedly drifts away from a fractional grid at 174 BPM.
  return bound(
    Math.round(grid + Math.round((frame - grid) / size) * size),
    0,
    t.frames,
  );
}
export function readout(t: Sound, frame: number) {
  if (t.beatgrid !== undefined) return clock(frame, true);
  const n = Math.round((frame - t.marks.grid) / beat(t));
  if (Math.abs(t.marks.grid + n * beat(t) - frame) > 0.501)
    return clock(frame, true);
  return Math.floor(n / 4) + 1 + "." + ((((n % 4) + 4) % 4) + 1);
}
export function initialRange(
  t: Sound,
  position?: number,
  existing?: { start: number; end: number },
): Range {
  const beats = t.frames / beat(t);
  const zoom = beats >= 128 ? 0 : beats >= 32 ? 1 : beats >= 8 ? 2 : 3;
  const unit = steps[zoom];
  let start = onGrid(t, position ?? t.marks.cue, unit);
  if (start >= t.frames) start = onGrid(t, t.frames - beat(t) * unit, unit);
  let end = onGrid(t, start + beat(t) * unit, unit);
  if (beats < 4 || end <= start) {
    start = 0;
    end = t.frames;
  }
  if (existing && existing.start < existing.end && existing.end <= t.frames) {
    start = existing.start;
    end = existing.end;
  }
  return {
    start,
    end,
    edge: "start",
    zoom,
    width: preset(t, zoom),
    center: (start + end) / 2,
    free: false,
  };
}
function preset(t: Sound, i: number) {
  return Math.min(t.frames, Math.round(beat(t) * steps[i] * (i === 3 ? 8 : 5)));
}
export function viewport(t: Sound, r: Range) {
  const step = steps[r.zoom];
  const width = r.width;
  const start = bound(Math.round(r.center - width / 2), 0, t.frames - width);
  return { start, end: start + width, width, step };
}
export function revise(t: Sound, r: Range, edge: Edge, frame: number): Range {
  const unit = steps[r.zoom];
  const pos = r.free
    ? bound(Math.round(frame), 0, t.frames)
    : onGrid(t, frame, unit);
  const span = r.free ? 1 : unit * beat(t);
  let start = edge === "start" ? pos : r.start;
  let end = edge === "end" ? pos : r.end;
  // A dragged edge pushes the other edge by a whole visible division.
  if (start >= end) {
    if (edge === "start")
      end = r.free
        ? Math.min(t.frames, start + 1)
        : onGrid(t, start + span, unit);
    else start = r.free ? Math.max(0, end - 1) : onGrid(t, end - span, unit);
  }
  if (start >= end) return r;
  return { ...r, start, end, edge };
}
function moveEdge(t: Sound, r: Range, delta: number) {
  const step = steps[r.zoom];
  const next = r.free
    ? r[r.edge] + delta
    : t.marks.grid +
      (Math.round((r[r.edge] - t.marks.grid) / (step * beat(t))) + delta) *
        step *
        beat(t);
  const changed = revise(t, r, r.edge, next);
  const window = viewport(t, r);
  if (changed[r.edge] < window.start || changed[r.edge] > window.end)
    return { ...changed, center: changed[r.edge] };
  return changed;
}

const Bars = memo(function Bars({ bins }: { bins: Peak[] }) {
  const node = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const el = node.current!;
    const draw = () => {
      const scale = Math.min(devicePixelRatio || 1, 3);
      const w = Math.round(el.clientWidth * scale),
        h = Math.round(el.clientHeight * scale);
      if (!w || !h) return;
      el.width = w;
      el.height = h;
      const ctx = el.getContext("2d")!;
      for (let x = 0; x < w; x++) {
        const left = Math.floor((x * bins.length) / w);
        const stop = Math.ceil(((x + 1) * bins.length) / w);
        let p = 0,
          b = 0,
          m = 0,
          t = 0;
        for (let i = left; i < stop; i++) {
          const v = bins[i];
          if (!v) continue;
          p = Math.max(p, v[0]);
          b = Math.max(b, v[1]);
          m = Math.max(m, v[2]);
          t = Math.max(t, v[3]);
        }
        const total = Math.max(1, b + m + t);
        const amp = (p / 255) * h * 0.48;
        const band = (a: number, color: string) => {
          ctx.fillStyle = color;
          ctx.fillRect(x, h / 2 - a, 1, 2 * a);
        };
        band(amp, "#459cf5");
        band((amp * (m + t)) / total, "#fca560");
        band((amp * t) / total, "#f2f7ff");
      }
    };
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    draw();
    return () => observer.disconnect();
  }, [bins]);
  return <canvas aria-hidden="true" ref={node} />;
});

type GridProps = {
  track: Sound;
  range: Range;
  update: (x: Range) => void;
  position?: number | null;
  playFrom?: (frame: number) => void;
  fades?: { fade_in: number; fade_out: number; curve: string };
};

type WindowBounds = ReturnType<typeof viewport>;
type Ruler = { width: number; em: number };

function useWave(t: Sound, { start, end }: WindowBounds, recording: boolean) {
  const [wave, paint] = useState<{
    id: string;
    from: number;
    to: number;
    bins: Peak[];
  }>();
  const whole = start === 0 && end === t.frames;
  useEffect(() => {
    if (whole) return;
    let keep = true;
    const timer = setTimeout(() => {
      void send<Peak[]>(recording ? "clip_wave" : "sample_wave", {
        id: t.id,
        set: t.set,
        start,
        end,
      })
        .then((bins) => {
          if (keep) paint({ id: t.id, from: start, to: end, bins });
        })
        .catch(() => {
          if (keep) paint(undefined);
        });
    }, 45);
    return () => {
      clearTimeout(timer);
      keep = false;
    };
  }, [start, end, t.id, t.set, whole, recording]);
  const detailed = wave?.id === t.id && wave.from === start && wave.to === end;
  const fallback = useMemo(
    () =>
      whole
        ? t.overview
        : t.overview.slice(
            Math.floor((t.overview.length * start) / t.frames),
            Math.ceil((t.overview.length * end) / t.frames),
          ),
    [whole, t, start, end],
  );
  return detailed ? wave.bins : fallback;
}

// The playback cursor moves on every callback. Grid labels only move with
// the viewport, the selection or a resize.
function layoutTicks(
  t: Sound,
  r: Range,
  { start, end, width, step }: WindowBounds,
  ruler: Ruler,
  recording: boolean,
) {
  const pct = (n: number) => (100 * (n - start)) / width;
  const ticks = [];
  const spacing = beat(t) * step;
  const x = (frame: number) => (pct(frame) * ruler.width) / (100 * ruler.em);
  const right = ruler.width / ruler.em;
  const flag = x(r.start);
  const flipStart = flag > right - 4;
  const flipEnd = x(r.end) < 5;
  const labelWidth = recording ? 8.6 : 5;
  let last = -Infinity;
  for (
    let n = Math.ceil((start - t.marks.grid) / spacing);
    n * spacing + t.marks.grid <= end;
    n++
  ) {
    const frame = n * spacing + t.marks.grid;
    const left = x(frame);
    const clear =
      flag < 0 ||
      flag > right ||
      left + labelWidth < flag - (flipStart ? 4 : 0) ||
      left > flag + (flipStart ? 0 : 4);
    const label =
      clear && left + labelWidth <= right && left >= last + labelWidth;
    if (label) last = left;
    ticks.push(
      <span className="cutTick" key={n} style={{ left: pct(frame) + "%" }}>
        {label && <b>{readout(t, frame)}</b>}
      </span>,
    );
  }
  return { ticks, flipStart, flipEnd };
}

function GridBar({
  track: t,
  range: r,
  update,
  bounds: { step, width },
  minimum,
  setZoom,
}: Pick<GridProps, "track" | "range" | "update"> & {
  bounds: WindowBounds;
  minimum: number;
  setZoom: (factor: number) => void;
}) {
  const timeOnly = t.beatgrid === false;
  const n = (r.end - r.start) / beat(t);
  const aligned = Math.abs(n - Math.round(n)) < 0.0002;
  return (
    <div className="cutBar">
      <button
        aria-pressed={!r.free}
        data-id="cut-snap"
        onClick={() =>
          update(
            r.free
              ? revise(t, { ...r, free: false }, r.edge, r[r.edge])
              : { ...r, free: true },
          )
        }
      >
        <Icon name="snap" size={15} />
        {r.free ? "Free" : "Snap"}
      </button>
      <div className="cutSteps" role="group" aria-label="Grid detail">
        {steps.map((size, i) => (
          <button
            key={size}
            data-id={"cut-step-" + size}
            aria-pressed={step === size}
            onClick={() =>
              update({
                ...r,
                zoom: i,
                width: preset(t, i),
                center: r[r.edge],
              })
            }
            data-hint={
              timeOnly
                ? size + " seconds per division"
                : size + (size === 1 ? " beat" : " beats") + " per division"
            }
          >
            {size}
            {timeOnly ? "s" : ""}
          </button>
        ))}
      </div>
      <div className="zoom" role="group" aria-label="Waveform zoom">
        <Icon name="waves" size={16} />
        <button
          data-id="cut-minus"
          aria-label="Zoom out"
          disabled={width >= t.frames}
          onClick={() => setZoom(2)}
        >
          <Icon name="minus" size={14} />
        </button>
        <span
          className="zoomCount"
          data-hint={
            timeOnly || width < beat(t) ? "Time visible" : "Beats visible"
          }
        >
          {width < beat(t)
            ? Math.round((width / HZ) * 1000) + " ms"
            : timeOnly
              ? Number((width / HZ).toFixed(1)) + "s"
              : visibleBeats(width / beat(t))}
        </span>
        <button
          data-id="cut-plus"
          aria-label="Zoom in"
          disabled={width <= minimum}
          onClick={() => setZoom(0.5)}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
      <span className="cutDuration">
        {aligned && !timeOnly
          ? Math.round(n) + (Math.round(n) === 1 ? " beat" : " beats") + " · "
          : ""}
        {((r.end - r.start) / HZ).toFixed(2)} s
      </span>
    </div>
  );
}

export function SampleGrid({
  track: t,
  range: r,
  update,
  position,
  playFrom,
  fades,
}: GridProps) {
  const recording = !!fades;
  const bounds = useMemo(() => viewport(t, r), [t, r]);
  const { start, width, step, end } = bounds;
  const bins = useWave(t, bounds, recording);
  const pad = useRef<HTMLDivElement>(null);
  const [ruler, measure] = useState({ width: 900, em: 10 });
  useLayoutEffect(() => {
    const el = pad.current!;
    const observer = new ResizeObserver(() => {
      measure({
        width: el.clientWidth,
        em: parseFloat(getComputedStyle(document.documentElement).fontSize),
      });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const drag = useRef<Edge | undefined>(undefined);
  const pan = useRef<{ x: number; center: number } | undefined>(undefined);
  const pct = (n: number) => (100 * (n - start)) / width;
  const within = (n: number) => bound(pct(n), 0, 100);
  const minimum = Math.min(
    t.frames,
    Math.max(1, Math.round(recording ? HZ / 100 : beat(t))),
  );
  const view = { start, span: width };
  function applyView(next: AudioWindow) {
    const beats = next.span / beat(t);
    const zoom =
      next.span === width
        ? r.zoom
        : beats >= 128
          ? 0
          : beats >= 32
            ? 1
            : beats >= 12
              ? 2
              : 3;
    update({
      ...r,
      center: next.start + next.span / 2,
      width: next.span,
      zoom,
    });
  }
  function setZoom(factor: number, anchor = bound(pct(r[r.edge]) / 100, 0, 1)) {
    const next = zoomAround(view, t.frames, minimum, width * factor, anchor);
    if (next !== view) applyView(next);
  }
  const current = useRef(setZoom);
  useLayoutEffect(() => {
    current.current = setZoom;
  });
  useEffect(() => {
    const el = pad.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!e.deltaY) return;
      const rect = el.getBoundingClientRect();
      const delta =
        e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 120 : 1);
      current.current(
        2 ** (bound(delta, -120, 120) / 240),
        (e.clientX - rect.left) / rect.width,
      );
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  const locate = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return bound((e.clientX - box.left) / box.width, 0, 1);
  };
  function point(e: PointerEvent<HTMLDivElement>) {
    if (pan.current) {
      const dx = (pan.current.x - e.clientX) / e.currentTarget.clientWidth;
      update({
        ...r,
        center: bound(pan.current.center + dx * width, 0, t.frames),
      });
    } else if (drag.current)
      update(revise(t, r, drag.current, start + width * locate(e)));
  }
  function focus(edge: Edge) {
    update({ ...r, edge, center: r[edge] });
  }
  const { ticks, flipStart, flipEnd } = useMemo(
    () => layoutTicks(t, r, bounds, ruler, recording),
    [t, r, bounds, ruler, recording],
  );
  return (
    <div
      className="cutGrid"
      data-id="cut-grid"
      data-step={step}
      data-start={r.start}
      data-end={r.end}
      data-origin={start}
      data-width={width}
      data-grid={t.marks.grid}
      data-beat={beat(t)}
    >
      <GridBar
        track={t}
        range={r}
        update={update}
        bounds={bounds}
        minimum={minimum}
        setZoom={setZoom}
      />
      <div
        ref={pad}
        className="cutWave"
        data-id="cut-wave"
        role="slider"
        aria-label={
          (recording ? "Clip" : "Sample") +
          (r.edge === "start" ? " start" : " end")
        }
        tabIndex={0}
        aria-valuemin={0}
        aria-valuemax={t.frames}
        aria-valuenow={r[r.edge]}
        aria-valuetext={readout(t, r[r.edge])}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          if (e.shiftKey) {
            pan.current = { x: e.clientX, center: start + width / 2 };
            return;
          }
          const x = locate(e) * 100;
          const a = Math.abs(pct(r.start) - x),
            b = Math.abs(pct(r.end) - x);
          drag.current =
            Math.min(a, b) * e.currentTarget.clientWidth < 1900
              ? a <= b
                ? "start"
                : "end"
              : r.edge;
          point(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) point(e);
        }}
        onLostPointerCapture={() => {
          drag.current = undefined;
          pan.current = undefined;
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            update(moveEdge(t, r, e.key === "ArrowLeft" ? -1 : 1));
          }
          if (e.key === "+" || e.key === "-") setZoom(e.key === "+" ? 0.5 : 2);
        }}
      >
        <div className="cutSignal">
          <Bars bins={bins} />
        </div>
        {ticks}
        <div
          className="cutShade"
          style={{
            left: within(r.start) + "%",
            width: within(r.end) - within(r.start) + "%",
          }}
        />
        {fades && (
          <svg
            className="fadeEnvelope"
            aria-hidden="true"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            {(["start", "end"] as const).map((edge) => {
              const len = edge === "start" ? fades.fade_in : fades.fade_out;
              if (!len) return null;
              const points = Array.from({ length: 33 }, (_, k) => {
                const t = k / 32;
                const g =
                  fades.curve === "smooth"
                    ? t * t * (3 - 2 * t)
                    : fades.curve === "equal_power"
                      ? Math.sin((t * Math.PI) / 2)
                      : t;
                return (
                  pct(r[edge] + (edge === "start" ? 1 : -1) * len * t) +
                  "," +
                  (96 - 92 * g)
                );
              });
              return (
                <polyline
                  key={edge}
                  className={edge}
                  points={points.join(" ")}
                />
              );
            })}
          </svg>
        )}
        {(["start", "end"] as Edge[]).map(
          (edge) =>
            pct(r[edge]) >= 0 &&
            pct(r[edge]) <= 100 && (
              <i
                key={edge}
                className={
                  "cutHandle " +
                  edge +
                  (r.edge === edge ? " active" : "") +
                  ((edge === "start" ? flipStart : flipEnd) ? " flip" : "")
                }
                style={{ left: pct(r[edge]) + "%" }}
              >
                <b>{edge === "start" ? "IN" : "OUT"}</b>
              </i>
            ),
        )}
        {t.flags?.map(
          (frame) =>
            frame >= start &&
            frame <= end && (
              <span
                key={frame}
                className={pct(frame) > 96 ? "clipMark nearEnd" : "clipMark"}
                aria-hidden
                style={{ left: pct(frame) + "%" }}
              >
                <Icon name="checkpoint" size={13} fill />
              </span>
            ),
        )}
        {position != null && (
          <i className="cutCursor" style={{ left: pct(position) + "%" }} />
        )}
        {playFrom && (
          <div
            className="cutPlay"
            data-id="cut-play"
            data-hint="Play from here"
            style={{
              left: `calc(${within(r.start)}% + ${pct(r.start) < 0 ? 0 : 4}rem)`,
              right: `calc(${100 - within(r.end)}% + ${pct(r.end) > 100 ? 0 : 2}rem)`,
            }}
            onPointerDown={(e) => {
              if (e.button !== 0 || e.shiftKey) return;
              e.stopPropagation();
              const box = pad.current!.getBoundingClientRect();
              playFrom(
                Math.round(
                  start + (width * (e.clientX - box.left)) / box.width,
                ),
              );
            }}
          />
        )}
      </div>
      <div
        className="cutOverview"
        data-id="cut-overview"
        role="slider"
        tabIndex={0}
        aria-label="Move visible section"
        aria-valuemin={0}
        aria-valuemax={t.frames}
        aria-valuenow={Math.round(start + width / 2)}
        onPointerDown={(e) => {
          if (e.button === 0) {
            e.currentTarget.setPointerCapture(e.pointerId);
            update({ ...r, center: locate(e) * t.frames });
          }
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            update({ ...r, center: locate(e) * t.frames });
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            update({
              ...r,
              center: bound(
                start +
                  width / 2 +
                  (e.key === "ArrowLeft" ? -1 : 1) * width * 0.6,
                0,
                t.frames,
              ),
            });
          }
        }}
      >
        <Bars bins={t.overview} />
        <i
          style={{
            left: (100 * r.start) / t.frames + "%",
            width: (100 * (r.end - r.start)) / t.frames + "%",
          }}
        />
        {t.flags?.map((frame) => (
          <span
            key={frame}
            className="clipMark"
            aria-hidden
            style={{ left: (100 * frame) / t.frames + "%" }}
          />
        ))}
        {position != null && (
          <span
            className="cutCursor"
            style={{ left: (100 * position) / t.frames + "%" }}
          />
        )}
        <Navigator
          view={view}
          length={t.frames}
          minimum={minimum}
          onChange={applyView}
        />
      </div>
      <div className="cutLocations">
        {(["start", "end"] as Edge[]).map((edge) => (
          <button
            data-id={"cut-" + edge}
            key={edge}
            onClick={() => focus(edge)}
            aria-pressed={edge === r.edge}
            data-hint={clock(r[edge], true)}
          >
            <span>{edge === "start" ? "In" : "Out"}</span>
            <b>{readout(t, r[edge])}</b>
          </button>
        ))}
        <button
          aria-label="Move selected edge earlier"
          data-id="cut-earlier"
          onClick={() => update(moveEdge(t, r, -1))}
        >
          <Icon name="jump" reverse size={14} />
        </button>
        <button
          aria-label="Move selected edge later"
          data-id="cut-later"
          onClick={() => update(moveEdge(t, r, 1))}
        >
          <Icon name="jump" size={14} />
        </button>
        <button
          className="bare"
          data-id="cut-all"
          onClick={() =>
            update({ ...r, start: 0, end: t.frames, center: t.frames / 2 })
          }
        >
          {recording ? "Whole recording" : "Whole file"}
        </button>
        <small>Drag up to zoom in or pull either edge</small>
      </div>
    </div>
  );
}
