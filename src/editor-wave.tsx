import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import type { CueHit } from "./cue-menu";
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
import { useEditorWindow } from "./editor-window";
import { useEditorZoom } from "./editor-zoom";
import {
  nearestMarker,
  outside,
  visibleBeats,
  type AudioWindow,
} from "./visible-audio";
import { useTextScale } from "./display";
import { cueColor, cueText } from "./cue-art";
import { paintStacks, roles, stackMarks, type Mark } from "./indicators";
import { phraseSymbols } from "./phrase-symbol";
import { flagsOf } from "./wave-overlay";
import { sections as trackSections } from "./anatomy";
import { Icon } from "./icons";
import { Stepper } from "./marker-controls";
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
import {
  waveSections,
  dropStarts,
  waveNotes,
  sectionHint,
  type WaveNote,
} from "./wave-markers";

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
  track,
  title,
  close,
  children,
}: Pick<EditorProps, "i" | "close" | "library"> & {
  title: string;
  track: ReactNode;
  children: ReactNode;
}) {
  return (
    <Pop
      page
      dismissal="explicit"
      title={library ? title : "Deck " + letter(i) + " · " + title}
      close={close}
      heading={
        <div className={"editorHeading " + cssSide(i)}>
          <button className="bare" data-id="editor-back" onClick={close}>
            ‹ Back to mix
          </button>
          {!library && <b aria-label={"Deck " + letter(i)}>{letter(i)}</b>}
          {track}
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
    spot,
    end: spot?.end ?? undefined,
    following: !library && !spot,
    follow: () => select(null),
    move: (frame: number, end?: number | null) => {
      const point = { at: atFrame(frame, d.length), end };
      select(point);
      return point;
    },
  };
}

type Cursor = ReturnType<typeof useCursor>;

/** The next beat in this direction, or so many milliseconds. */
export function stepFrom(
  at: number,
  { grid, bpm }: Pick<Marks, "grid" | "bpm">,
  length: number,
  count: number,
  fine = false,
) {
  return fine
    ? atFrame(at + (count * HZ) / 1000, length)
    : stepBeat(at, grid, (HZ * 60) / bpm, length, count);
}

/** Where the deck is on the screen at this moment. */
export function deckNow(
  side: Side,
  { id, rev, length, pos }: Pick<Deck, "id" | "rev" | "length" | "pos">,
) {
  const at = { side, id, rev, length, pos, fixed: false };
  return atScreen(current(), at, now());
}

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
      show(deckNow(i, { id, rev, length, pos: fallback.current }));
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

/** Markers can be placed and moved on the waveform. Without this a click only
 * moves the line. */
export type WaveEdit = {
  adding: boolean;
  /** The end of the selected loop. */
  end?: number | null;
  place: () => void;
  /** The line steps away from a marker. */
  leave: () => void;
  drop: (key: string, from: number, to: number) => void;
  /** The pointer let go. */
  done: () => void;
};

type Section = ReturnType<typeof waveSections>[number];

// The marks look exactly as on the decks. Their elements only take the
// pointer and hold the tags.
function Standing({
  range: { start, span },
  points,
  sections,
  needle,
  overview,
}: {
  range: AudioWindow;
  points: Pin[];
  sections: Section[];
  needle?: number;
  overview: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const marks = useMemo(() => {
    const found: Mark[] = [];
    for (const { at, type, note } of points) {
      const role = note?.role ?? (type === "first" ? type : "cue");
      found.push({
        at,
        role,
        ink: note && cueColor(note.art.ink),
        flags: note
          ? flagsOf(note, overview)
          : role === "first"
            ? "top"
            : undefined,
      });
    }
    for (const p of sections) {
      const { role, turn } = phraseSymbols[p.phase];
      found.push({
        at: p.at,
        role,
        turn,
        faint: !turn && p.origin !== "manual",
      });
      if (p.bass_at != null) found.push({ at: p.bass_at, role: "bass" });
    }
    return found;
  }, [points, sections, overview]);
  useLayoutEffect(() => {
    const el = canvas.current!;
    function paint() {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      const scale = window.devicePixelRatio || 1;
      el.width = Math.round(w * scale);
      el.height = Math.round(h * scale);
      const ctx = el.getContext("2d")!;
      ctx.scale(scale, scale);
      const perFrame = (w * scale) / span;
      paintStacks(
        ctx,
        stackMarks(marks, perFrame),
        Math.round(start * perFrame),
        { w, h, scale, overview },
        needle == null ? undefined : Math.round(needle * perFrame),
      );
    }
    const observer = new ResizeObserver(paint);
    observer.observe(el);
    paint();
    return () => observer.disconnect();
  }, [marks, start, span, overview, needle]);
  return <canvas ref={canvas} aria-hidden="true" className="editorMarks" />;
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
  openMenu,
  selectedMarker,
  previewAt,
  beats,
  edit,
  hidden,
  children,
}: Pick<EditorProps, "i" | "d" | "song" | "library"> & {
  edit?: WaveEdit;
  hidden?: boolean;
  anatomy?: PhraseMarker[];
  previewAt?: number | null;
  /** Whether `marks` holds a tempo to draw. */
  beats: boolean;
  selectedMarker?: string;
  selectMarker?: (key: string) => void;
  openMenu?: (hit: CueHit) => void;
  marks: Marks;
  cursor: Cursor;
  children?: ReactNode;
}) {
  const [raw, setRaw] = useState<Uint8Array>();
  const [error, warn] = useState("");
  const plot = useRef<HTMLDivElement>(null);
  const strips = useRef<(HTMLDivElement | null)[]>([]);
  const grab = useRef<{
    x: number;
    moved: boolean;
    key?: string;
    from: number;
  }>({ x: 0, moved: false, from: 0 });
  const [drag, carry] = useState<{ key: string; from: number; at: number }>();
  const { length, id } = d;
  const { move } = cursor;
  const head = usePlayhead(i, d, cursor.following);
  const at = cursor.following ? head : cursor.at;
  const beat = (HZ * 60) / marks.bpm;
  const position =
    (beats && barBeat(head, marks.grid, beat)) || clock(head, true);
  const { view, minimum, changeView, changeZoom, away, findSelection } =
    useEditorWindow(d, cursor, at, beat);
  const { span } = view;
  useEditorZoom(plot, { view, minimum, length, changeView });
  const [box, resize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      resize({ width, height });
    });
    observer.observe(strips.current[0]!);
    return () => observer.disconnect();
  }, []);
  const labels = useMemo(() => {
    const rows = anatomy ?? [];
    return waveSections(rows, true, true, trackSections(rows, length, beat));
  }, [anatomy, length, beat]);
  const notes = useMemo(
    () =>
      waveNotes(
        song,
        box.width,
        box.height,
        span,
        false,
        undefined,
        dropStarts(labels),
      ),
    [song, box, span, labels],
  );
  const points = useMemo(
    () => pins(notes, marks.grid, marks.cue),
    [notes, marks.grid, marks.cue],
  );
  const sections = useMemo(() => {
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
  }, [labels, notes, span, box]);
  useEffect(() => {
    if (length)
      return watchBins(id, setRaw, () => warn("Waveform unavailable"));
  }, [id, length]);
  const step = (n: number, fine = false) => {
    edit?.leave();
    move(stepFrom(at, marks, length, n, fine));
  };
  const line = drag?.at ?? at;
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
    const inView = (frame: number | null | undefined): frame is number =>
      frame != null && frame >= start && frame < start + span;
    const x = (frame: number) => ((frame - start) / span) * 100 + "%";
    const markers = [...points, ...sections]
      .map((p) => p.at)
      .filter((n) => n >= start && n < Math.min(start + span, length));
    const frameAt = (e: MouseEvent) => {
      const box = strips.current[+overview]!.getBoundingClientRect();
      const ratio = (e.clientX - box.left) / box.width;
      return {
        frame: start + Math.max(0, Math.min(1, ratio)) * span,
        perPixel: span / box.width,
      };
    };
    // The line within a few pixels, a chevron or a label. Alt places freely.
    function hit(e: MouseEvent) {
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
    const spot = (e: PointerEvent, frame = frameAt(e).frame) => {
      const reach = e.altKey
        ? -1
        : Math.max(24 * frameAt(e).perPixel, span / 48);
      return cursorFrame(frame, marks.grid, beat, length, reach);
    };
    function press(e: PointerEvent, frame?: number) {
      const marker = hit(e);
      if (marker == null) {
        edit?.place();
        return move(spot(e, frame));
      }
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
      else edit?.place();
      if (edit && !overview) grab.current.key = key;
      grab.current.from = marker;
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
        onContextMenu={(e) => {
          if (!openMenu || song.remote || "roomGrid" in song) return;
          const frame = hit(e);
          if (frame == null) return;
          const cue = notes.find((n) => n.at === frame);
          const section = sections.find(
            (p) => p.at === frame || p.bass_at === frame,
          );
          if (!cue && !section) return;
          e.preventDefault();
          e.stopPropagation();
          openMenu({
            x: e.clientX,
            y: e.clientY,
            parent: e.currentTarget.closest("dialog"),
            cue: cue?.at,
            section: section && frame,
          });
        }}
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
          grab.current = { x: e.clientX, moved: false, from: 0 };
          press(e);
        }}
        onPointerMove={(e) => {
          const { x, moved, key, from } = grab.current;
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
            if (!e.buttons)
              e.currentTarget.toggleAttribute("data-hit", hit(e) != null);
          } else if (moved || Math.abs(e.clientX - x) >= 4) {
            grab.current.moved = true;
            if (key) carry({ key, from, at: spot(e) });
            else move(spot(e));
          }
        }}
        onPointerUp={() => {
          if (drag) edit?.drop(drag.key, drag.from, drag.at);
          edit?.done();
        }}
        onLostPointerCapture={() => carry(undefined)}
      >
        {inView(previewAt) && (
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
        <Standing
          range={range}
          points={points}
          sections={sections}
          needle={cursor.following ? undefined : line}
          overview={overview}
        />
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
              data-hint={label + " · " + clock(frame)}
              style={{
                left: x(frame),
                color: note ? cueColor(note.art.ink) : undefined,
                width: end ? ((end - frame) / span) * 100 + "%" : undefined,
              }}
            >
              {!overview && note && note.width > 0 && (
                <b
                  className="editorTag"
                  data-left={note.left || undefined}
                  style={{ width: note.width }}
                >
                  <i
                    style={{
                      width: note.head,
                      backgroundColor: cueColor(note.art.ink),
                      color: cueText(note.art.ink),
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
            {inView(p.at) && (
              <span
                className="sectionPin"
                data-selected={selectedMarker === "phrase:" + p.at || undefined}
                data-marker={"phrase:" + p.at}
                data-phase={p.phase}
                data-origin={p.origin}
                data-pin={p.at}
                data-hint={sectionHint(p) + " · " + clock(p.at)}
                style={{
                  left: x(p.at),
                  color: roles[phraseSymbols[p.phase].role].ink,
                }}
              >
                {!overview && p.fit && <strong>{p.label}</strong>}
              </span>
            )}
            {inView(p.bass_at) && (
              <span
                className="sectionBass"
                data-pin={p.bass_at}
                data-marker={"phrase:" + p.at}
                data-hint={"Bass · " + p.label + " · " + clock(p.bass_at)}
                style={{ left: x(p.bass_at) }}
              />
            )}
          </Fragment>
        ))}
        {!overview && edit?.end != null && inView(edit.end) && (
          <span
            className="editorLoopEnd"
            data-pin={edit.end}
            data-marker={selectedMarker}
            style={{ left: x(edit.end) }}
          />
        )}
        {!cursor.following && !outside(range, line) && (
          <span
            className="editorNeedle"
            data-new={(edit && (edit.adding || !!drag)) || undefined}
            style={{ left: `clamp(1px, ${x(line)}, 100% - 1px)` }}
          >
            {!overview && <b>{clock(line, true)}</b>}
          </span>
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
    <div className="editorWave" hidden={hidden}>
      <div className="editorRail">
        {children}
        <div className="zoomGrid">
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
        <Stepper at={at} step={step} id="editor-position" />
        <button
          type="button"
          data-id="find-playhead"
          aria-pressed={library ? undefined : cursor.following}
          onClick={cursor.follow}
        >
          <Icon name="center" />
          {library ? "Find start cue" : "Find playhead"}
        </button>
      </div>
      <div ref={plot}>
        {strip(true, { start: 0, span: Math.max(length, 1) })}
        <div className="editorFocus">
          {strip(false, view)}
          {away && !cursor.following && (
            <button
              type="button"
              className="findSelection"
              data-id="find-selection"
              data-side={away}
              data-hint={"Return to " + clock(at)}
              onClick={findSelection}
            >
              <Icon name="arrow" reverse={away === "left"} /> Find selection
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
