import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  clock,
  cssSide,
  HZ,
  letter,
  type Deck,
  type Marks,
  type PhraseMarker,
  type Side,
  type Song,
} from "./api";
import { Navigator } from "./audio-window";
import { visibleBeats, type AudioWindow, zoomAround } from "./visible-audio";
import { useTextScale } from "./display";
import { cueColors, type CueArt } from "./cue-art";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import { binsFor } from "./waves";
import { drawWave } from "./wave-painter";
import { division } from "./wave-envelope";
import {
  atFrame,
  barBeat,
  cursorFrame,
  barsBeforeReference,
  openingSlack,
  stepBeat,
  visibleRange,
} from "./editor-time";
import { current } from "./motion";
import { atScreen, now } from "./transport-view";
import "./editor.css";
import { sectionHint, waveSections } from "./wave-markers";

export type EditorProps = {
  i: Side;
  d: Deck;
  song: Song;
  close: () => void;
  // Phrase lineup: 16- and 64-beat groups from the stored offsets.
  phrases?: boolean;
};

export function EditorWindow({
  i,
  song,
  title,
  close,
  children,
}: Omit<EditorProps, "d"> & { title: string; children: ReactNode }) {
  const track = [song.title, song.artist].filter(Boolean).join(" · ");
  return (
    <Pop
      title={"Deck " + letter(i) + " · " + title}
      close={close}
      heading={
        <div className={"editorHeading " + cssSide(i)}>
          <b aria-label={"Deck " + letter(i)}>{letter(i)}</b>
          <h2>{title}</h2>
          <span data-hint-clip>{track}</span>
        </div>
      }
    >
      {children}
    </Pop>
  );
}

// The editing position is private. Only the cue list's explicit Go command
// can change the live deck. A detail drag keeps its original time scale.
export function useCursor(d: Deck, initial?: number) {
  const [spot, select] = useState<{ at: number; center: number } | undefined>(
    initial == null ? undefined : { at: initial, center: initial },
  );
  const at = spot?.at ?? atFrame(d.pos, d.length);
  return {
    at,
    center: spot?.center ?? at,
    following: !spot,
    follow: () => select(undefined),
    move: (frame: number, center = frame) =>
      select({
        at: atFrame(frame, d.length),
        center: atFrame(center, d.length),
      }),
  };
}

type Cursor = ReturnType<typeof useCursor>;

// Snapshots arrive about 30 times a second with uneven spacing. While the
// editor follows the deck, read the audio clock on every display frame like
// the deck waveforms do. A stopped deck returns the same frame and no render.
function usePlayhead(i: Side, d: Deck, on: boolean) {
  const [pos, show] = useState(d.pos);
  const fallback = useRef(d.pos);
  const { id, rev, length } = d;
  useLayoutEffect(() => {
    fallback.current = d.pos;
  });
  useLayoutEffect(() => {
    if (!on) return;
    let frame = 0;
    const tick = () => {
      show(
        atScreen(
          current(),
          { side: i, id, rev, length, pos: fallback.current, fixed: false },
          now(),
        ),
      );
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [on, i, id, rev, length]);
  return atFrame(pos, length);
}
type Pin = {
  at: number;
  end?: number | null;
  type: "hot" | "memory" | "start" | "first";
  art?: CueArt;
  label: string;
};

function pins(song: Song, marks: Marks): Pin[] {
  const hidden = new Set(song.mine?.hidden);
  const local = song.mine?.cues ?? [];
  const slots = new Set(local.map((c) => c.slot));
  const cues = [
    ...local,
    ...(song.source?.cues ?? []).filter(
      (c) => !hidden.has(c.key) && (c.slot == null || !slots.has(c.slot)),
    ),
  ];
  return [
    { at: marks.grid, type: "first", label: "Downbeat reference" },
    { at: marks.cue, type: "start", label: "Start cue" },
    ...cues.map((c): Pin => ({
      at: c.at,
      end: c.end,
      art: song.mine?.styles?.[c.key] ?? c.art,
      type: c.slot == null ? "memory" : "hot",
      label: c.name || (c.slot == null ? "Memory cue" : "Pad " + (c.slot + 1)),
    })),
  ];
}

type WindowRange = { start: number; span: number };

function Plot({
  raw,
  range,
  length,
  marks,
  overview,
  phrases,
}: {
  raw?: Uint8Array;
  range: WindowRange;
  length: number;
  marks: Marks;
  overview: boolean;
  phrases?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { start, span } = range;
  const { grid, bpm, bar_offset, phrase_offset } = marks;
  const text = useTextScale();
  useLayoutEffect(() => {
    const el = canvas.current!;
    function paint() {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h || !length) return;
      const scale = Math.min(3, window.devicePixelRatio || 1);
      el.width = Math.round(w * scale);
      el.height = Math.round(h * scale);
      const ctx = el.getContext("2d")!;
      ctx.scale(scale, scale);
      const beat = (HZ * 60) / bpm;
      const inset = overview ? 4 : Math.min(16 * text, h / 4);
      ctx.save();
      ctx.translate(0, inset);
      if (raw)
        drawWave(
          ctx,
          raw,
          start,
          span,
          length,
          w,
          h - 2 * inset,
          "#53aaff",
          "3band",
          overview,
        );
      ctx.restore();
      ctx.fillStyle = "#04091388";
      ctx.fillRect(0, h / 2, w, 1);
      const priorBars = barsBeforeReference(grid, beat);
      const first = Math.ceil(
        (start - grid - (start === 0 ? openingSlack(beat) : 0.5)) / beat,
      );
      const last = Math.floor((start + span - grid) / beat);
      const firstGroup = phrases ? (bar_offset ?? 0) * 4 : 0;
      const from = overview
        ? Math.ceil((first - firstGroup) / 16) * 16 + firstGroup
        : first;
      ctx.font = "600 " + Math.min(inset - 2, text * 11) + "px Segoe UI";
      for (let n = from; n <= last; n += overview ? 16 : 1) {
        const x = Math.round(
          ((Math.max(0, grid + n * beat) - start) / span) * w,
        );
        const level = phrases
          ? division(n, bar_offset, phrase_offset)
          : (Math.min(4, division(n)) as 1 | 4);
        const color = {
          1: "#8e9db4",
          4: "#eeeffa",
          16: "#ffd794",
          64: "#79f2df",
        }[level];
        const size = level === 64 ? 3 : level === 16 ? 2 : 1;
        ctx.fillStyle = color;
        if (overview) {
          if (level === 64 || (16 * beat * w) / span >= 5) {
            ctx.globalAlpha = level === 64 ? 0.7 : 0.32;
            ctx.fillRect(x, 0, 1, h);
            ctx.globalAlpha = 1;
            ctx.fillRect(x, 0, 1, level === 64 ? 6 : 3);
          }
          continue;
        }
        ctx.globalAlpha = { 1: 0.18, 4: 0.45, 16: 0.7, 64: 0.9 }[level];
        ctx.fillRect(x, 0, size, h);
        ctx.globalAlpha = 1;
        const tick = { 1: 4, 4: 8, 16: 12, 64: 16 }[level];
        ctx.fillRect(x, 0, size, tick);
        ctx.fillRect(x, h - tick, size, tick);
        if (level === 64) {
          ctx.fillRect(x + 5, 0, 1, 10);
          ctx.fillRect(x + 5, h - 10, 1, 10);
        }
        if (
          n >= -4 * priorBars &&
          level >= 4 &&
          (level >= 16 || (beat * w) / span > 13 * text)
        ) {
          ctx.fillText(
            String(priorBars + n / 4 + 1),
            x + (level === 64 ? 9 : 5),
            inset - 2,
          );
        }
      }
    }
    const observer = new ResizeObserver(paint);
    observer.observe(el);
    paint();
    return () => observer.disconnect();
  }, [
    raw,
    start,
    span,
    length,
    overview,
    grid,
    bpm,
    bar_offset,
    phrase_offset,
    text,
    phrases,
  ]);
  return <canvas ref={canvas} aria-hidden="true" />;
}

export function EditorWave({
  i,
  d,
  song,
  marks,
  cursor,
  phrases,
  anatomy,
  selectMarker,
  selectedMarker,
  previewAt,
}: Pick<EditorProps, "i" | "d" | "song" | "phrases"> & {
  anatomy?: PhraseMarker[];
  previewAt?: number | null;
  selectedMarker?: number;
  selectMarker?: (at: number) => void;
  marks: Marks;
  cursor: Cursor;
}) {
  const [raw, setRaw] = useState<Uint8Array>();
  const [error, warn] = useState("");
  const [windowSize, magnify] = useState(32);
  const plot = useRef<HTMLDivElement>(null);
  const { length, id } = d;
  const { move } = cursor;
  const head = usePlayhead(i, d, cursor.following);
  const at = cursor.following ? head : cursor.at,
    center = cursor.following ? head : cursor.center;
  const beat = (HZ * 60) / marks.bpm;
  const playhead = cursor.following ? head : atFrame(d.pos, length);
  const position = barBeat(playhead, marks.grid, beat) || clock(playhead, true);
  const minimum = Math.min(length, Math.max(1, Math.round(beat)));
  const fixed = visibleRange(center, length, beat, windowSize);
  const detail =
    at < Math.floor(fixed.start) || at > Math.ceil(fixed.start + fixed.span)
      ? visibleRange(at, length, beat, windowSize)
      : fixed;
  const points = anatomy ? [] : pins(song, marks);
  const sections = waveSections(anatomy ?? song.phrases ?? [], true, true);
  const view = {
    start: Math.round(detail.start),
    span: Math.round(detail.span),
  };
  const changeView = (next: AudioWindow) => {
    magnify(next.span / beat);
    move(
      Math.min(
        next.start + next.span - 1,
        Math.max(
          next.start,
          at + next.start + next.span / 2 - (view.start + view.span / 2),
        ),
      ),
      next.start + next.span / 2,
    );
  };
  const changeZoom = (steps: number) => {
    const next = zoomAround(
      view,
      length,
      minimum,
      view.span * 2 ** -steps,
      (at - view.start) / view.span,
    );
    if (next === view) return;
    magnify(next.span / beat);
    if (!cursor.following) move(at, next.start + next.span / 2);
  };
  useEffect(() => {
    if (!length) return;
    let active = true;
    binsFor(id)
      .then((data) => {
        if (active) setRaw(data);
      })
      .catch(() => {
        if (active)
          warn("Waveform unavailable. You can still select a position.");
      });
    return () => {
      active = false;
    };
  }, [id, length]);
  const wheelZoom = useRef(changeZoom);
  useLayoutEffect(() => {
    wheelZoom.current = changeZoom;
  });
  useEffect(() => {
    const node = plot.current!;
    let delta = 0,
      last = 0;
    const wheel = (e: WheelEvent) => {
      if (!e.deltaY || e.buttons || e.ctrlKey) return;
      e.preventDefault();
      if (e.timeStamp - last > 160 || delta * e.deltaY < 0) delta = 0;
      last = e.timeStamp;
      delta +=
        e.deltaY * (e.deltaMode === 1 ? 36 : e.deltaMode === 2 ? 100 : 1);
      if (Math.abs(delta) < 45) return;
      wheelZoom.current(delta < 0 ? 1 : -1);
      delta = 0;
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, []);
  const step = (n: number, fine = false) =>
    move(
      fine ? at + (n * HZ) / 1000 : stepBeat(at, marks.grid, beat, length, n),
    );
  function key(e: KeyboardEvent) {
    switch (e.key) {
      case "ArrowLeft":
      case "ArrowRight":
        step(
          (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 4 : 1),
          e.ctrlKey,
        );
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(length - 1);
        break;
      case "PageUp":
        step(16);
        break;
      case "PageDown":
        step(-16);
        break;
      case "+":
      case "=":
        changeZoom(1);
        break;
      case "-":
        changeZoom(-1);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  function strip(overview: boolean, range: WindowRange) {
    const { start, span } = range;
    const x = (frame: number) => ((frame - start) / span) * 100 + "%";
    function place(e: PointerEvent<HTMLDivElement>) {
      const box = e.currentTarget.getBoundingClientRect();
      const ratio = Math.max(
        0,
        Math.min(1, (e.clientX - box.left) / box.width),
      );
      const target = (e.target as Element).closest<HTMLElement>("[data-pin]");
      const pin = target?.dataset.pin;
      if (!e.altKey && target?.classList.contains("sectionPin"))
        selectMarker?.(Number(pin));
      const frame =
        pin == null || e.altKey
          ? cursorFrame(
              start + ratio * span,
              marks.grid,
              beat,
              length,
              e.altKey,
            )
          : Number(pin);
      move(frame, overview ? frame : center);
    }
    return (
      <div
        className={
          "editorStrip " + (overview ? "editorOverview" : "editorDetail")
        }
        data-id={overview ? "editor-overview" : "editor-wave"}
        role="slider"
        tabIndex={0}
        aria-label={overview ? "Full track" : "Selected position"}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, length - 1)}
        aria-valuenow={at}
        aria-valuetext={clock(at, true)}
        onKeyDown={key}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.focus({ preventScroll: true });
          e.currentTarget.setPointerCapture(e.pointerId);
          place(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) place(e);
        }}
      >
        {previewAt != null &&
          previewAt >= start &&
          previewAt < start + span && (
            <span
              className="editorPreviewNeedle"
              style={{ left: x(previewAt) }}
            />
          )}
        <Plot
          range={range}
          raw={raw}
          length={length}
          marks={marks}
          overview={overview}
          phrases={phrases}
        />
        {overview && length > 0 && (
          <Navigator
            view={view}
            length={length}
            minimum={minimum}
            onChange={changeView}
            onTap={(f, alt) =>
              move(cursorFrame(f, marks.grid, beat, length, alt))
            }
          />
        )}
        {points.map(({ at: frame, type, label, end, art }, index) => {
          if (
            frame >= length ||
            frame > start + span ||
            (end ?? frame) < start ||
            (end && end > length)
          )
            return null;
          return (
            <span
              key={index}
              className={"editorPin " + type}
              data-pin={frame}
              data-loop={end != null || undefined}
              data-hint={label + " · " + clock(frame, true)}
              style={{
                left: x(frame),
                color: art ? cueColors[art.ink] : undefined,
                width: end ? ((end - frame) / span) * 100 + "%" : undefined,
              }}
            >
              {art && <Icon name={art.icon} size={16} />}
            </span>
          );
        })}
        {sections.map((p, index) => (
          <Fragment key={index}>
            {p.at >= start && p.at < start + span && (
              <span
                className="sectionPin"
                data-selected={selectedMarker === p.at || undefined}
                data-drop={p.kind === "drop"}
                data-origin={p.origin}
                data-pin={p.at}
                data-hint={sectionHint(p) + " · " + clock(p.at, true)}
                style={{ left: x(p.at) }}
              >
                {!overview && (
                  <strong>
                    {p.label} · {p.kind}
                  </strong>
                )}
              </span>
            )}
            {p.bass_at != null &&
              p.bass_at >= start &&
              p.bass_at < start + span && (
                <span
                  className="sectionBass"
                  data-pin={p.bass_at}
                  data-hint={
                    "Bass · " + sectionHint(p) + " · " + clock(p.bass_at, true)
                  }
                  style={{ left: x(p.bass_at) }}
                />
              )}
          </Fragment>
        ))}
        {!cursor.following && (
          <span className="editorNeedle" style={{ left: x(at) }} />
        )}
        {length > 0 && playhead >= start && playhead <= start + span && (
          <span
            className="editorDeckPosition"
            aria-hidden="true"
            style={{ left: `clamp(1px, ${x(playhead)}, 100% - 2px)` }}
          >
            <b className={playhead > start + span * 0.8 ? "before" : undefined}>
              {position}
            </b>
          </span>
        )}
        {!overview && !raw && (
          <span className="editorStatus">{error || "Loading waveform…"}</span>
        )}
      </div>
    );
  }
  return (
    <div className="editorWave">
      <div ref={plot}>
        {strip(true, { start: 0, span: Math.max(length, 1) })}
        {strip(false, detail)}
      </div>
      <div className="editorRail">
        <div>
          <button
            type="button"
            aria-label="Zoom out"
            disabled={view.span >= length}
            onClick={() => changeZoom(-1)}
          >
            <Icon name="minus" />
          </button>
          <span className="zoomCount" data-hint="Beats visible">
            {visibleBeats(view.span / beat)}
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={view.span <= minimum}
            onClick={() => changeZoom(1)}
          >
            <Icon name="plus" />
          </button>
        </div>
        <div>
          {([-1, 1] as const).map((direction) => (
            <button
              key={direction}
              type="button"
              aria-label={direction < 0 ? "Previous beat" : "Next beat"}
              data-hint={
                (direction < 0 ? "Previous" : "Next") +
                " beat · Shift for a bar · Ctrl for 1 ms"
              }
              onClick={(e) => step(direction * (e.shiftKey ? 4 : 1), e.ctrlKey)}
            >
              <Icon name="arrow" reverse={direction < 0} />
            </button>
          ))}
          <time data-id="editor-position">{clock(at, true)}</time>
        </div>
        <div>
          <button
            type="button"
            aria-pressed={cursor.following}
            onClick={cursor.follow}
          >
            <Icon name="center" />
            Find playhead
          </button>
          <small>Beat snap · Alt for free placement</small>
        </div>
      </div>
    </div>
  );
}
