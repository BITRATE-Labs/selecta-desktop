import { SnapLine } from "./snap-line";
import { defaultValue } from "./settings-values";
import { waveformObservers } from "./enrichment-data";
import { MixContext } from "./mix-context";
import { useTextScale } from "./display";
import { useScrub } from "./wave-gesture";
import { EmptyWave, OverviewRegions, WaveHint } from "./wave-overlays";
import { StemCoverage } from "./track-parts";
import { usePartLayer } from "./stem-wave";
import { AlignWave } from "./align-wave";
import { Screen } from "./wave-screen";
import { centerCard, placeCard } from "./deck-hints";
import { landmarks, snapAcrossDecks } from "./smart-snap";
import {
  waveStart,
  playheadPercent,
  waveClick,
  wavePoints,
  waveNotes,
  waveSections,
  mixHint,
  nearestNote,
  nearestSection,
} from "./wave-markers";
import { sections as songSections } from "./anatomy";
import { newMarker } from "./marker-edits";
import { cues } from "./markers";
import { useAnatomy } from "./use-anatomy";
import { invoke } from "@tauri-apps/api/core";
import type { Bands } from "./wave-painter";
import { waveCache } from "./wave-cache";
import { current, listen } from "./motion";
import { atScreen, now } from "./transport-view";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type PointerEvent,
} from "react";
import type { Layout } from "./layout";
import { deckColor, vocalHues } from "./room-colors";
import { colorValue } from "./color-value";
import { useRoomPalette } from "./theme-session";
import { Icon } from "./icons";
import {
  type Loading,
  type Role,
  type Board,
  type Deck,
  type Song,
  type StemProgress,
  type Side,
  HZ,
  complain,
  send,
  letter,
  clock,
} from "./api";

const silent: Bands = new Uint8Array();
export const { binsFor, watchBins } = waveCache(
  (id) => invoke<ArrayBuffer>("waveform", { id, detailed: true }),
  (id, bins) => {
    for (const observe of waveformObservers) observe(id, bins);
  },
);

type Picture = { id: string; data: Bands };

function wavePlayback(
  d: Deck,
  picture: Picture | undefined,
  preview: number | undefined,
  preparing: boolean,
  readonly: boolean,
) {
  const ready = !!d.length;
  const peaks =
    picture?.id === d.id && !preparing && d.length ? picture.data : silent;
  const drag = readonly ? undefined : preview;
  const pos = drag ?? d.pos;
  const fixed = drag !== undefined || preparing || !ready;
  return { ready, peaks, drag, pos, fixed };
}

function useWaveMarkers(
  d: Deck,
  song: Song | undefined,
  view: Layout,
  bounds: number[],
  overview: boolean,
  preparing: boolean,
) {
  const { rows } = useAnatomy(
    song,
    d,
    !preparing && (view.trackPhrases || view.autoCues),
  );
  const points = useMemo(
    () => wavePoints(song?.mine, song?.source),
    [song?.mine, song?.source],
  );
  const beat = (HZ * 60) / d.marks.bpm;
  const span = overview ? d.length : beat * view.zoom;
  const sections = useMemo(
    () =>
      waveSections(
        rows,
        view.autoCues,
        view.trackPhrases && !overview,
        songSections(rows, d.length, beat),
      ),
    [rows, view.autoCues, view.trackPhrases, overview, d.length, beat],
  );
  const { mine, source, notes: privateNotes } = song ?? {};
  const notes = useMemo(
    () =>
      view.markers
        ? waveNotes(
            { mine, source, notes: privateNotes },
            bounds[0],
            bounds[1],
            span,
            overview,
          )
        : [],
    [mine, source, privateNotes, bounds, span, overview, view.markers],
  );
  // Keep the original, possibly long, text out of the animation messages.
  const tagsToPaint = useMemo(
    () =>
      notes.map((n) => ({
        at: n.at,
        end: n.end,
        hot: n.hot,
        bottom: n.bottom,
        place: n.place,
        art: n.art,
        name: n.name,
        note: n.note,
        head: n.head,
        width: n.width,
      })),
    [notes],
  );
  return { beat, span, points, sections, notes, tagsToPaint };
}

function useWaveHint<T>(
  mixTags: T,
  node: React.RefObject<HTMLDivElement | null>,
  notes: ReturnType<typeof useWaveMarkers>["notes"],
) {
  const tip = useRef<HTMLDivElement>(null);
  const tipX = useRef(0);
  const [hint, show] = useState<{
    notes: typeof notes;
    tags: typeof mixTags;
    heading: string;
    body: string;
  }>();
  const hover =
    hint?.notes === notes && hint?.tags === mixTags ? hint : undefined;
  useLayoutEffect(() => {
    if (tip.current && node.current)
      placeCard(
        tip.current,
        node.current.closest<HTMLElement>(".stacked") ?? node.current,
        tipX.current,
      );
  }, [hover, node]);
  return { tip, tipX, hover, show };
}

function useVocalRegions(
  d: Deck,
  overview: boolean,
  stems?: StemProgress | null,
) {
  const regions =
    !overview && stems?.id === d.id && stems.rev === d.rev
      ? stems.vocals
      : undefined;
  return useMemo(
    () =>
      regions?.map(([start, end]): [number, number] => [
        (start * HZ) / 2,
        Math.min(d.length, (end * HZ) / 2),
      ]),
    [regions, d.length],
  );
}
function useWaveColors(view: Layout, i: Side) {
  const palette = useRoomPalette();
  const vocalColor = palette?.vocal ?? colorValue(view.vocalColor, vocalHues);
  const color = palette?.decks[i] ?? deckColor(view, i);
  return { vocalColor, color };
}

export function Wave({
  board,
  songs,
  d,
  song,
  i,
  view,
  overview = false,
  stems,
  transfer,
  role,
  preparing = false,
  readonly,
  error,
  load,
  stacked = false,
  playhead = overview ? 0.5 : view.playhead / 100,
}: {
  board?: Board;
  songs?: (Song | undefined)[];
  d: Deck;
  song?: Song;
  i: Side;
  view: Layout;
  overview?: boolean;
  stems?: StemProgress | null;
  transfer?: Loading | null;
  role?: Role;
  preparing?: boolean;
  readonly: boolean;
  error?: string;
  load?: () => void;
  stacked?: boolean;
  playhead?: number;
}) {
  const node = useRef<HTMLDivElement>(null);
  const startPos = useRef(0);
  const screen = useRef<Screen | null>(null);
  const [picture, setPicture] = useState<Picture>();
  const [preview, move] = useState<number>();
  const [bounds, size] = useState([0, 0]);
  const { ready, peaks, drag, pos, fixed } = wavePlayback(
    d,
    picture,
    preview,
    preparing,
    readonly,
  );
  const { grid, cue } = d.marks;
  const { beat, span, points, sections, notes, tagsToPaint } = useWaveMarkers(
    d,
    song,
    view,
    bounds,
    overview,
    preparing,
  );
  const { tags } = useContext(MixContext);
  const mixTags = tags.get(d.id);
  const { tip, tipX, hover, show } = useWaveHint(mixTags, node, notes);
  const layer = usePartLayer(d, peaks, span, stacked && !preparing, playhead);
  const vocals = useVocalRegions(d, overview, stems);
  const { vocalColor, color } = useWaveColors(view, i);
  const { active, grab } = useScrub(
    i,
    d,
    overview,
    preparing,
    readonly || !ready,
  );
  useEffect(() => {
    const id = d.id;
    if (ready && !preparing)
      return watchBins(id, (data) => setPicture({ id, data }), complain);
  }, [ready, d.id, preparing]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      size([entry.contentRect.width, entry.contentRect.height]),
    );
    observer.observe(node.current!);
    return () => observer.disconnect();
  }, []);
  const { waveColor, fitQuiet } = view;
  // A BPM alone says nothing about where the beats are.
  const ruler = view.ruler && d.has_grid !== false;
  const text = useTextScale();
  const scale = window.devicePixelRatio || 1;
  const fallback = overview ? 0 : pos;
  const past = useRef<HTMLSpanElement>(null);
  const needle = useRef<HTMLSpanElement>(null);
  const marks = useRef<HTMLCanvasElement>(null);
  const length = d.length,
    id = d.id,
    rev = d.rev;
  // Keep the same pixel cache and transport subscription when a slower
  // snapshot advances the fallback position within the same track.
  const cursor = useRef<{ pos: number; paint?: () => void }>({ pos });
  useLayoutEffect(() => {
    if (!overview) return;
    cursor.current.pos = pos;
    cursor.current.paint?.();
  }, [overview, pos]);
  useLayoutEffect(() => {
    if (!overview || !length || !bounds[0]) return;
    const line = needle.current,
      shade = past.current;
    if (!line || !shade) return;
    const state = cursor.current;
    const wave = { side: i, length, id, rev, pos: state.pos, fixed };
    let last = -1;
    state.paint = () => {
      wave.pos = state.pos;
      const at = atScreen(current(), wave, now()) / length;
      // Whole screen pixels only. A playing track crosses a few a second, and
      // each move makes the window lay out its layers again.
      const x = Math.round(at * bounds[0] * scale) / scale;
      if (x === last) return;
      last = x;
      line.style.transform = "translate3d(" + (x - 1) + "px,0,0)";
      shade.style.transform = "scaleX(" + x / bounds[0] + ")";
    };
    const stop = listen(state.paint);
    return () => {
      stop();
      state.paint = undefined;
    };
  }, [overview, length, id, rev, fixed, i, bounds, scale]);
  useLayoutEffect(() => {
    const s = new Screen(node.current!, marks.current);
    screen.current = s;
    return () => {
      s.close();
      screen.current = null;
    };
  }, [overview]);
  useLayoutEffect(() => {
    screen.current?.set(
      {
        side: i,
        id: d.id,
        rev: d.rev,
        length: d.length,
        pos: overview ? 0 : fallback,
        fixed,
        w: bounds[0],
        h: bounds[1],
        scale,
        text,
        beat,
        playhead,
        span,
        grid,
        color,
        cue,
        markers: view.markers,
        half: overview || view.half,
        sections,
        points,
        notes: tagsToPaint,
        vocals,
        vocalColor,
        mixTags,
        ruler,
        waveColor,
        fitQuiet,
        split: layer !== peaks,
        loopPin: d.jog?.pin,
        loop_in: d.loop_in,
        loop_out: d.loop_out,
        overview,
      },
      layer,
    );
  }, [
    fixed,
    fallback,
    i,
    d.id,
    d.rev,
    d.length,
    bounds,
    scale,
    text,
    beat,
    playhead,
    span,
    grid,
    color,
    cue,
    view.markers,
    view.half,
    sections,
    points,
    tagsToPaint,
    vocals,
    vocalColor,
    mixTags,
    ruler,
    waveColor,
    fitQuiet,
    d.jog?.pin,
    d.loop_in,
    d.loop_out,
    overview,
    layer,
    peaks,
  ]);
  const targetRaw = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect(),
      u = (e.clientX - box.x) / box.width;
    const raw = overview
      ? u * d.length
      : waveStart(startPos.current, span, playhead) + u * span;
    return Math.max(0, Math.min(d.length - 1, Math.round(raw)));
  };
  const target = (e: PointerEvent<HTMLDivElement>) => {
    const raw = targetRaw(e);
    const at = e.shiftKey ? raw : grid + Math.round((raw - grid) / beat) * beat;
    return Math.min(d.length - 1, Math.max(0, Math.round(at)));
  };
  const clickTarget = (e: PointerEvent<HTMLDivElement>) => {
    if (preparing) return target(e);
    const box = e.currentTarget.getBoundingClientRect();
    if (
      !e.shiftKey &&
      overview &&
      board &&
      songs &&
      d.loop_out <= d.loop_in &&
      !d.holding
    ) {
      const frame = current(),
        time = now();
      const decks = board.decks.map((ref, n) => {
        if (n === i) return d;
        if (!ref.playing) return ref;
        const pos = atScreen(
          frame,
          {
            side: n as Side,
            id: ref.id,
            rev: ref.rev,
            length: ref.length,
            pos: ref.pos,
            fixed: false,
          },
          time,
        );
        return { ...ref, pos };
      });
      const snap = snapAcrossDecks(
        decks,
        board.tempo_master,
        i,
        (side) =>
          side === i
            ? landmarks(d, song, true, mixTags)
            : landmarks(
                decks[side],
                songs[side],
                true,
                tags.get(decks[side].id),
              ),
        HZ,
        { at: targetRaw(e), tolerance: Math.min(beat, (8 * span) / box.width) },
      );
      if (snap) return Math.round(snap.destination);
    }
    return waveClick(
      {
        points,
        cue,
        sections,
        markers: view.markers,
        overview,
        span,
        length,
        w: box.width,
        h: box.height,
      },
      overview ? 0 : waveStart(startPos.current, span, playhead),
      e.clientX - box.left,
      e.clientY - box.top,
      e.shiftKey,
      overview ? target(e) : undefined,
    );
  };
  function inspect(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const at = atScreen(
      current(),
      { side: i, id, rev, length, pos, fixed },
      now(),
    );
    const origin = overview ? 0 : waveStart(at, span, playhead);
    const x = (frame: number) => ((frame - origin) * bounds[0]) / span;
    const pointer = e.clientX - box.left - e.currentTarget.clientLeft;
    const y =
      e.clientY -
      box.top -
      e.currentTarget.clientTop -
      (node.current?.offsetTop ?? 0);
    const nearest =
      mixHint(
        view.markers ? mixTags : undefined,
        x,
        bounds,
        overview,
        pointer,
        y,
      ) ??
      nearestNote(notes, x, pointer, y, bounds[1]) ??
      nearestSection(
        { points, sections, markers: view.markers, cue, w: box.width },
        x,
        pointer,
      );
    if (!nearest) {
      if (hover) show(undefined);
      return;
    }
    const [name, ...lines] = nearest.hint.split("\n");
    const heading = name + " · " + clock(nearest.at, true);
    const body = lines.join("\n");
    // Stay under the pointer even within a single marker's hit area. Moving
    // across the same label does not need to render the waveform again.
    tipX.current = e.clientX;
    if (heading !== hover?.heading || body !== hover.body)
      show({ notes, tags: mixTags, heading, body });
    else if (tip.current) centerCard(tip.current, e.clientX);
  }

  function description() {
    if (readonly) return "Read only";
    if (!ready) return load ? "Select a track to load" : undefined;
    return overview
      ? "Drag to scrub, click to line up cues, Shift-click to seek"
      : "Scroll to zoom, drag to scratch";
  }

  function surfaceAttributes() {
    return {
      "data-point": (stacked ? "wave" : overview ? "overview" : "detail") + i,
      "data-preparing": preparing || undefined,
      "data-loaded-id": d.id,
      "data-layer": layer !== peaks ? "stems" : undefined,
      "data-bins": peaks.length / 4 || undefined,
      "data-beats": overview ? undefined : Math.round(span / beat),
      className:
        "wave " +
        (overview ? "overview" : "detail") +
        (stacked ? " wideWave" : "") +
        (readonly ? " locked" : "") +
        (ready ? " loaded" : ""),
      "data-playing": stacked && view.playingEdge ? d.playing : undefined,
      "aria-disabled": readonly || undefined,
      "aria-description": description(),
      "aria-label": letter(i) + (overview ? " track overview" : " beat detail"),
    };
  }

  function identity() {
    const visible = view.waveNames && !preparing && song?.id === d.id;
    return (
      <WaveIdentity
        i={i}
        playhead={playhead}
        back={view.trackOffset}
        song={visible ? song : undefined}
      />
    );
  }

  function indicators() {
    if (!ready)
      return (
        !overview && (
          <EmptyWave
            id={d.id}
            i={i}
            stacked={stacked}
            readonly={readonly}
            load={load}
            error={error}
          />
        )
      );
    return (
      <>
        {overview && (
          <OverviewRegions
            d={d}
            i={i}
            transfer={transfer}
            role={role}
            readonly={readonly}
            preparing={preparing}
          />
        )}
        {!overview && (
          <span className="past" style={{ width: playhead * 100 + "%" }} />
        )}
        {!readonly && !fixed && (
          <SnapLine
            side={i}
            overview={overview}
            width={bounds[0]}
            span={overview ? length : span}
            playhead={playhead}
          />
        )}
        <span
          ref={needle}
          style={{ left: overview ? 0 : playhead * 100 + "%" }}
          className="needle"
        />
        {overview && <StemCoverage d={d} p={stems} compact />}
        {!readonly && !preparing && (
          <AlignWave
            wave={{ side: i, id, rev, length, pos, fixed }}
            width={bounds[0]}
            overview={overview}
            playhead={playhead}
            span={span}
          />
        )}
        {stacked && identity()}
        {drag != null && <output>{clock(drag)}</output>}
      </>
    );
  }

  function overlays() {
    return (
      <>
        {hover && ready && (
          <WaveHint tip={tip} heading={hover.heading} body={hover.body} />
        )}
        {overview && ready && <span ref={past} className="past" />}
        {overview && <canvas ref={marks} />}
        {indicators()}
        {readonly && d.owner && (
          <span className="waveLock" aria-hidden="true">
            <Icon name="lock" size={13} />
          </span>
        )}
      </>
    );
  }

  return (
    <div
      {...surfaceAttributes()}
      onPointerLeave={() => show(undefined)}
      onWheel={() => show(undefined)}
      onContextMenu={(e) => {
        if (
          !overview ||
          readonly ||
          !ready ||
          preparing ||
          song?.remote ||
          !view.autoCues
        )
          return;
        const box = e.currentTarget.getBoundingClientRect();
        const pointer = e.clientX - box.left;
        const nearest = nearestSection(
          { points, sections, markers: view.markers, cue, w: box.width },
          (at) => (at * box.width) / d.length,
          pointer,
        );
        if (!nearest) return;
        e.preventDefault();
        e.stopPropagation();
        if (cues(song).some((m) => m.memory && m.at === nearest.at)) {
          complain("Memory cue already saved · " + clock(nearest.at));
          return;
        }
        void send("cues", {
          action: "put",
          side: i,
          id: d.id,
          rev: d.rev,
          puts: [newMarker(nearest.at)],
        })
          .then(() => complain("Memory cue saved · " + clock(nearest.at)))
          .catch(complain);
      }}
      onPointerDown={(e) => {
        show(undefined);
        if (readonly || !ready || e.button !== 0 || active.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        startPos.current = atScreen(
          current(),
          {
            side: i,
            id: d.id,
            rev: d.rev,
            length: d.length,
            pos: d.pos,
            fixed,
          },
          now(),
        );
        grab(
          e.pointerId,
          e.clientX,
          span / e.currentTarget.getBoundingClientRect().width,
          startPos.current,
        );
        if (preparing) move(target(e));
      }}
      onPointerMove={(e) => {
        if (
          !active.current &&
          ready &&
          span &&
          !e.buttons &&
          e.pointerType !== "touch"
        )
          inspect(e);
        if (active.current?.pointer !== e.pointerId) return;
        active.current.move(e.clientX, overview ? targetRaw(e) : 0);
        if (preparing) move(target(e));
      }}
      onPointerUp={(e) => {
        if (active.current?.pointer !== e.pointerId) return;
        active.current.end(
          !readonly && ready ? () => clickTarget(e) : undefined,
          e.clientX,
          overview ? targetRaw(e) : undefined,
        );
        move(undefined);
      }}
      onPointerCancel={(e) => {
        if (active.current?.pointer === e.pointerId) active.current.end();
        move(undefined);
      }}
      onLostPointerCapture={(e) => {
        if (active.current?.pointer === e.pointerId) active.current.end();
        move(undefined);
      }}
    >
      <div className="waveSurface" ref={node} />
      {overlays()}
    </div>
  );
}

export function PlayheadGrip({
  value,
  preview,
  commit,
}: {
  value: number;
  preview: (value?: number) => void;
  commit: (value: number) => void;
}) {
  const drag = useRef<{
    x: number;
    width: number;
    initial: number;
    next: number;
  } | null>(null);
  return (
    <div
      className="playheadGrip"
      role="slider"
      tabIndex={0}
      aria-label="Stacked waveform playhead position"
      aria-valuenow={value}
      aria-valuetext={value + "%"}
      aria-valuemin={10}
      aria-valuemax={90}
      data-hint="Playhead · Double-click to center"
      style={{ left: value + "%" }}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return;
        e.stopPropagation();
        const width = e.currentTarget.parentElement!.clientWidth;
        drag.current = { x: e.clientX, width, initial: value, next: value };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        d.next = playheadPercent(
          d.initial + (100 * (e.clientX - d.x)) / d.width,
        );
        preview(d.next);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        if (d.next !== d.initial) commit(d.next);
        drag.current = null;
        preview();
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        preview();
      }}
      onDoubleClick={() => commit(Number(defaultValue("view.playhead")))}
      onKeyDown={(e) => {
        if (
          ![
            "ArrowLeft",
            "ArrowRight",
            "ArrowDown",
            "ArrowUp",
            "Home",
            "End",
          ].includes(e.key)
        )
          return;
        e.preventDefault();
        e.stopPropagation();
        commit(
          playheadPercent(
            e.key === "Home"
              ? 10
              : e.key === "End"
                ? 90
                : value +
                  (e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 1),
          ),
        );
      }}
    />
  );
}

function WaveIdentity({
  i,
  song,
  playhead,
  back,
}: {
  i: Side;
  song?: Song;
  playhead: number;
  back: number;
}) {
  return (
    <span
      className="waveIdentity"
      style={
        {
          "--head": playhead * 100 + "%",
          "--back": back / 100,
        } as React.CSSProperties
      }
    >
      {song?.title && (
        <span className="waveName" aria-hidden>
          <strong dir="auto">{song.title}</strong>
          {song.artist && <span dir="auto">{song.artist}</span>}
        </span>
      )}
      <b className="waveId">{letter(i)}</b>
    </span>
  );
}
