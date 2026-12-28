import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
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
import {
  edgeOf,
  keepInView,
  nearestMarker,
  reveal,
  visibleBeats,
  type AudioWindow,
  zoomAround,
} from "./visible-audio";
import { useTextScale } from "./display";
import { cueColors } from "./cue-art";
import { sections as trackSections } from "./anatomy";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import { watchBins } from "./waves";
import { drawWave } from "./wave-painter";
import {
  atFrame,
  barBeat,
  cursorFrame,
  barsBeforeReference,
  openingSlack,
  stepBeat,
} from "./editor-time";
import { current } from "./motion";
import { atScreen, now } from "./transport-view";
import "./editor.css";
import { waveSections, waveNotes, type WaveNote } from "./wave-markers";

export type EditorProps = {
  i: Side;
  library?: boolean;
  d: Deck;
  song: Song;
  close: () => void;
};

export function EditorWindow({
  i,
  library,
  song,
  title,
  close,
  children,
}: Omit<EditorProps, "d"> & { title: string; children: ReactNode }) {
  const track = [song.title, song.artist].filter(Boolean).join(" · ");
  return (
    <Pop
      dismissal="explicit"
      title={library ? title : "Deck " + letter(i) + " · " + title}
      close={close}
      heading={
        <div className={"editorHeading " + cssSide(i)}>
          {!library && <b aria-label={"Deck " + letter(i)}>{letter(i)}</b>}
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
// can change the live deck.
export function useCursor(d: Deck, initial?: number, library = false) {
  const [spot, select] = useState<{ at: number; end?: number | null } | null>(
    initial == null ? null : { at: initial },
  );
  return {
    at: spot?.at ?? atFrame(d.pos, d.length),
    // Of a loop chosen in a list, until the view moves by hand.
    end: spot?.end ?? undefined,
    following: !library && !spot,
    follow: () => select(null),
    move: (frame: number, end?: number | null) =>
      select({ at: atFrame(frame, d.length), end }),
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
  if (!on && pos !== d.pos) show(d.pos);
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
  type: "hot" | "memory" | "start" | "first" | "place";
  note?: WaveNote;
  label: string;
};

function visiblePin(
  { at, end }: Pin,
  start: number,
  span: number,
  length: number,
) {
  return !(
    at >= length ||
    at > start + span ||
    (end ?? at) < start ||
    (end && end > length)
  );
}

function pins(notes: WaveNote[], grid: number, cue: number): Pin[] {
  const hints = new Map<number, string>();
  for (const { at, hint } of notes) {
    const previous = hints.get(at);
    hints.set(at, previous ? previous + "\n" + hint : hint);
  }
  return [
    { at: grid, type: "first", label: "Downbeat reference" },
    { at: cue, type: "start", label: "Start cue" },
    ...notes.map((note): Pin => ({
      at: note.at,
      end: note.end,
      note,
      type: note.hot ? "hot" : note.place ? "place" : "memory",
      label: hints.get(note.at)!,
    })),
  ];
}

function Plot({
  raw,
  range,
  length,
  marks,
  beats,
  overview,
}: {
  raw?: Uint8Array;
  range: AudioWindow;
  length: number;
  marks: Marks;
  beats: boolean;
  overview: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { start, span } = range;
  const { grid, bpm } = marks;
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
      const inset = !overview && h >= 50 ? 12 : 0;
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
          h - inset,
          "#53aaff",
          "3band",
          overview,
        );
      ctx.restore();
      ctx.fillStyle = "#04091388";
      ctx.fillRect(0, (h + inset) / 2, w, 1);
      if (overview || !beats) return;
      const priorBars = barsBeforeReference(grid, beat);
      const first = Math.ceil(
        (start - grid - (start === 0 ? openingSlack(beat) : 0.5)) / beat,
      );
      const last = Math.floor((start + span - grid) / beat);
      ctx.font = "600 " + Math.min(11, text * 11) + "px Segoe UI";
      for (let n = first; n <= last; n++) {
        const x = Math.round(
          ((Math.max(0, grid + n * beat) - start) / span) * w,
        );
        const bar = n % 4 === 0;
        ctx.fillStyle = bar ? "#eeeffa" : "#8e9db4";
        ctx.globalAlpha = bar ? 0.45 : 0.18;
        ctx.fillRect(x, 0, 1, h);
        ctx.globalAlpha = 1;
        const tick = bar ? 8 : 4;
        ctx.fillRect(x, 0, 1, tick);
        ctx.fillRect(x, h - tick, 1, tick);
        if (bar && n >= -4 * priorBars && (beat * w) / span > 13 * text)
          ctx.fillText(String(priorBars + n / 4 + 1), x + 5, h - 4);
      }
    }
    const observer = new ResizeObserver(paint);
    observer.observe(el);
    paint();
    return () => observer.disconnect();
  }, [raw, start, span, length, overview, grid, bpm, text, beats]);
  return <canvas ref={canvas} aria-hidden="true" />;
}

export function EditorWave({
  i,
  library,
  d,
  song,
  marks,
  cursor,
  anatomy,
  selectMarker,
  selectedMarker,
  previewAt,
  beats,
  children,
}: Pick<EditorProps, "i" | "d" | "song" | "library"> & {
  anatomy?: PhraseMarker[];
  previewAt?: number | null;
  /** Whether `marks` holds a tempo to draw. */
  beats: boolean;
  selectedMarker?: string;
  selectMarker?: (key: string) => void;
  marks: Marks;
  cursor: Cursor;
  children?: ReactNode;
}) {
  const [raw, setRaw] = useState<Uint8Array>();
  const [error, warn] = useState("");
  const plot = useRef<HTMLDivElement>(null);
  const strips = useRef<(HTMLDivElement | null)[]>([]);
  const grab = useRef({ x: 0, moved: false });
  const { length, id } = d;
  const { move } = cursor;
  const head = usePlayhead(i, d, cursor.following);
  const at = cursor.following ? head : cursor.at;
  const beat = (HZ * 60) / marks.bpm;
  const position =
    (beats && barBeat(head, marks.grid, beat)) || clock(head, true);
  const minimum = Math.min(length, Math.max(1, Math.round(beat)));
  // In frames, so a new tempo leaves the picture where it is.
  const [seen, show] = useState<AudioWindow>(() => {
    const span = Math.max(1, Math.round(Math.min(length, beat * 32)));
    return { start: Math.round(at - span / 2), span };
  });
  const { span } = seen;
  // A playing deck is followed with half a view ahead of it.
  const ahead = cursor.following && d.playing ? span >> 1 : 0;
  const start = reveal(seen, at, length, cursor.end);
  const view = { start: keepInView(start, span, at, length, ahead), span };
  if (view.start !== seen.start) show(view);
  const [box, resize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      resize({ width, height });
    });
    observer.observe(strips.current[0]!);
    return () => observer.disconnect();
  }, []);
  const notes = useMemo(
    () => waveNotes(song, box.width, box.height, span),
    [song, box, span],
  );
  const points = useMemo(
    () => pins(notes, marks.grid, marks.cue),
    [notes, marks.grid, marks.cue],
  );
  const sections = useMemo(() => {
    const rows = anatomy ?? [];
    const labels = waveSections(
      rows,
      true,
      true,
      trackSections(rows, length, beat),
    );
    const x = (frame: number) => (frame * box.width) / span;
    let next = 0;
    return labels.map((p, index) => {
      const left = x(p.at);
      while (notes[next] && x(notes[next].at) + notes[next].width + 6 < left)
        next++;
      // A phrase label gives way to any nearby marker, even just off screen.
      const room =
        Math.min(
          x(notes[next]?.at ?? Infinity),
          x(labels[index + 1]?.at ?? Infinity),
        ) - left;
      return { ...p, fit: room > 100 };
    });
  }, [anatomy, length, beat, notes, span, box]);
  const changeView = (next: AudioWindow) => {
    show(next);
    const carried = edgeOf(next, at);
    if (cursor.following || cursor.end || carried !== at) move(carried);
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
    const { start, span } = next;
    show({ start: keepInView(start, span, at, length), span });
    if (cursor.end) move(at);
  };
  useEffect(() => {
    if (length)
      return watchBins(id, setRaw, () => warn("Waveform unavailable"));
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

  function strip(overview: boolean, range: AudioWindow) {
    const { start, span } = range;
    const x = (frame: number) => ((frame - start) / span) * 100 + "%";
    const markers = [...points, ...sections]
      .map((p) => p.at)
      .filter((n) => n >= start && n < Math.min(start + span, length));
    const frameAt = (e: PointerEvent) => {
      const box = strips.current[+overview]!.getBoundingClientRect();
      const ratio = (e.clientX - box.left) / box.width;
      return {
        frame: start + Math.max(0, Math.min(1, ratio)) * span,
        perPixel: span / box.width,
      };
    };
    // The line within a few pixels, a chevron or a label. Alt places freely.
    function hit(e: PointerEvent) {
      if (e.altKey) return;
      const top = document.elementFromPoint(e.clientX, e.clientY);
      const pin = top?.closest<HTMLElement>("[data-pin]");
      const own = pin ? [Number(pin.dataset.pin)] : [];
      if (pin && top?.closest(".editorTag, .sectionPin strong")) return own[0];
      const { frame, perPixel } = frameAt(e);
      const reach = pin && pin === top ? 9 : 5;
      return (
        nearestMarker([...markers, ...own], frame, perPixel, reach, at) ??
        own[0]
      );
    }
    // Zoomed in, a click this far from any beat was meant for its own place.
    const place = (e: PointerEvent, frame = frameAt(e).frame) => {
      const reach = e.altKey ? -1 : 24 * frameAt(e).perPixel;
      move(cursorFrame(frame, marks.grid, beat, length, reach));
    };
    function press(e: PointerEvent, frame?: number) {
      const marker = hit(e);
      if (marker == null) return place(e, frame);
      const pin = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest<HTMLElement>("[data-pin]");
      const direct = Number(pin?.dataset.pin) === marker && pin?.dataset.marker;
      const note = notes.find((n) => n.at === marker);
      const phrase = sections.find(
        (p) => p.at === marker || p.bass_at === marker,
      );
      const key =
        direct ||
        (note && "cue:" + note.key) ||
        (phrase && "phrase:" + phrase.at);
      if (key) selectMarker?.(key);
      move(marker, key?.startsWith("cue:") ? note?.end : undefined);
    }
    return (
      <div
        className={
          "editorStrip " + (overview ? "editorOverview" : "editorDetail")
        }
        ref={(node) => {
          strips.current[+overview] = node;
        }}
        data-id={overview ? "editor-overview" : "editor-wave"}
        role="slider"
        tabIndex={0}
        aria-label={overview ? "Full track" : "Selected position"}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, length - 1)}
        aria-valuenow={at}
        aria-valuetext={clock(at, true)}
        onKeyDown={key}
        onPointerDownCapture={(e) =>
          e.currentTarget.removeAttribute("data-hit")
        }
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          // A marker drawn on the window does not keep it from sliding.
          const box = document
            .elementsFromPoint(e.clientX, e.clientY)
            .find((n) => n.closest(".audioWindow"));
          if (box) {
            box.dispatchEvent(new window.PointerEvent(e.type, e.nativeEvent));
            return;
          }
          e.currentTarget.focus({ preventScroll: true });
          e.currentTarget.setPointerCapture(e.pointerId);
          grab.current = { x: e.clientX, moved: false };
          press(e);
        }}
        onPointerMove={(e) => {
          const { x, moved } = grab.current;
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
            if (!e.buttons)
              e.currentTarget.toggleAttribute("data-hit", hit(e) != null);
          } else if (moved || Math.abs(e.clientX - x) >= 4) {
            grab.current.moved = true;
            place(e);
          }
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
          beats={beats}
          overview={overview}
        />
        {overview && length > 0 && (
          <Navigator
            view={view}
            length={length}
            minimum={minimum}
            onChange={changeView}
            // An end is there to be pulled. Only a marker on it takes a click.
            onTap={(frame, e, grip) => {
              if (grip === "body" || hit(e) != null) press(e, frame);
            }}
          />
        )}
        {points.map((pin, index) => {
          if (!visiblePin(pin, start, span, length)) return null;
          const { at: frame, type, label, end, note } = pin;
          return (
            <span
              key={index}
              className={"editorPin " + type}
              data-pin={frame}
              data-agent-secret={note ? true : undefined}
              data-marker={note && "cue:" + note.key}
              data-selected={
                (note && selectedMarker === "cue:" + note.key) || undefined
              }
              data-loop={end != null || undefined}
              data-hint={label + " · " + clock(frame, true)}
              style={{
                left: x(frame),
                color: note ? cueColors[note.art.ink] : undefined,
                width: end ? ((end - frame) / span) * 100 + "%" : undefined,
              }}
            >
              {!overview && note && note.width > 0 && (
                <b className="editorTag" style={{ width: note.width }}>
                  <i
                    style={{
                      width: note.head,
                      backgroundColor: cueColors[note.art.ink],
                    }}
                  >
                    <Icon name={note.art.icon} size={15} />
                    {note.name}
                  </i>
                  {note.note}
                </b>
              )}
            </span>
          );
        })}
        {sections.map((p, index) => (
          <Fragment key={index}>
            {p.at >= start && p.at < start + span && (
              <span
                className="sectionPin"
                data-selected={selectedMarker === "phrase:" + p.at || undefined}
                data-marker={"phrase:" + p.at}
                data-drop={p.kind === "drop"}
                data-origin={p.origin}
                data-pin={p.at}
                data-hint={p.label + " · " + clock(p.at, true)}
                style={{ left: x(p.at) }}
              >
                {!overview && p.fit && <strong>{p.label}</strong>}
              </span>
            )}
            {p.bass_at != null &&
              p.bass_at >= start &&
              p.bass_at < start + span && (
                <span
                  className="sectionBass"
                  data-pin={p.bass_at}
                  data-marker={"phrase:" + p.at}
                  data-hint={
                    "Bass · " + p.label + " · " + clock(p.bass_at, true)
                  }
                  style={{ left: x(p.bass_at) }}
                />
              )}
          </Fragment>
        ))}
        {!cursor.following && (
          <span
            className="editorNeedle"
            style={{ left: `clamp(1px, ${x(at)}, 100% - 1px)` }}
          />
        )}
        {!library && length > 0 && head >= start && head <= start + span && (
          <span
            className="editorDeckPosition"
            aria-hidden="true"
            style={{ left: `clamp(1px, ${x(head)}, 100% - 2px)` }}
          >
            <b className={head > start + span * 0.8 ? "before" : undefined}>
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
        {strip(false, view)}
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
        {children}
        <button
          type="button"
          aria-pressed={library ? undefined : cursor.following}
          onClick={cursor.follow}
        >
          <Icon name="center" />
          {library ? "Find start cue" : "Find playhead"}
        </button>
        <small>
          <kbd>Alt</kbd> + click · Exact
        </small>
      </div>
    </div>
  );
}
