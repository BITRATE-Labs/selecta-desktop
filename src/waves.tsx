import { creditOf } from "./display-credits";
import { here } from "./crate";
import { OpenDeck, TrackHandle } from "./track-handle";
import { SnapLine, type OverviewPointer } from "./snap-line";
import type { DetailCalls } from "./call-positions";
import { defaultValue } from "./settings-values";
import { waveformObservers } from "./enrichment-data";
import { MixContext } from "./mix-context";
import { useTextScale } from "./display";
import { useHoverTarget } from "./navigation-hints";
import { useScrub } from "./wave-gesture";
import { EmptyWave, OverviewRegions, WaveHint } from "./wave-overlays";
import { StemCoverage } from "./track-parts";
import { usePartLayer } from "./stem-wave";
import { AlignWave } from "./align-wave";
import { Screen } from "./wave-screen";
import { centerCard, placeCard } from "./deck-hints";
import {
  waveStart,
  playheadPercent,
  waveClick,
  wavePoints,
  waveNotes,
  waveSections,
  dropStarts,
  mixHint,
  type MixMark,
  nearestNote,
  nearestSection,
} from "./wave-markers";
import { sections as songSections } from "./anatomy";
import { OpenCueMenu } from "./deck-cue-menu";
import { useAnatomy } from "./use-anatomy";
import { invoke } from "@tauri-apps/api/core";
import type { Bands } from "./wave-painter";
import { waveCache } from "./wave-cache";
import { current } from "./motion";
import { glide } from "./glide";
import { waveFrame, listenWaves } from "./wave-follow";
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
import { deckColor, vocalHues, rulerHues } from "./room-colors";
import { colorValue } from "./color-value";
import { markVars, roles, whole } from "./indicators";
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
  letter,
  clock,
} from "./api";

const silent: Bands = new Uint8Array();
const { binsFor, watchBins, peekBins, waveProgress } = waveCache(
  (id, detailed) => invoke<ArrayBuffer>("waveform", { id, detailed }),
  (id, bins) => {
    for (const observe of waveformObservers) observe(id, bins);
  },
);
export { binsFor, watchBins };

type Picture = { id: string; data: Bands };

function wavePlayback(
  d: Deck,
  picture: Picture | undefined,
  preview: number | undefined,
  preparing: boolean,
  readonly: boolean,
) {
  const ready = !!d.length;
  // A new transport revision can still be the exact same recording. Only
  // borrow the picture. The provisional length never unlocks the transport.
  const peaks = !ready
    ? silent
    : (peekBins(d.id) ?? (picture?.id === d.id ? picture.data : silent));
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
    (!preparing || song?.id === d.id) && (view.trackPhrases || view.autoCues),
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
  // Compare the places, not the list. A new list alone keeps the hint open.
  const drops = overview ? "" : dropStarts(sections).join();
  const notes = useMemo(
    () =>
      view.markers
        ? waveNotes(
            { mine, source, notes: privateNotes },
            bounds[0],
            bounds[1],
            span,
            overview,
            undefined,
            drops ? drops.split(",").map(Number) : [],
          )
        : [],
    [mine, source, privateNotes, bounds, span, overview, view.markers, drops],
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
        left: n.left,
        role: n.role,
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
    at: number;
    raw: string;
    heading: string;
    body: string;
    mark?: MixMark;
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
  function describe(
    nearest: { at: number; hint: string } | undefined,
    mark: MixMark | undefined,
    clientX: number,
  ) {
    if (!nearest) {
      if (hover) show(undefined);
      return;
    }
    // Reposition a card without reformatting the time and text on every move.
    tipX.current = clientX;
    if (
      hover &&
      nearest.at === hover.at &&
      nearest.hint === hover.raw &&
      mark?.mix === hover.mark?.mix
    ) {
      if (tip.current) centerCard(tip.current, clientX);
      return;
    }
    const [name, ...lines] = nearest.hint.split("\n");
    const heading = name + " · " + clock(nearest.at);
    const body = lines.join("\n");
    show({
      notes,
      tags: mixTags,
      at: nearest.at,
      raw: nearest.hint,
      heading,
      body,
      mark,
    });
  }
  return { tip, hover, show, describe };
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
function useWaveColors(view: Layout, i: Side, d: Deck, overview: boolean) {
  const palette = useRoomPalette();
  const vocalColor = palette?.vocal ?? colorValue(view.vocalColor, vocalHues);
  const color = palette?.decks[i] ?? deckColor(view, i);
  // A BPM alone says nothing about where the beats are.
  const ruler = view.ruler && d.has_grid !== false;
  const barColor =
    !overview && ruler && view.barColor && view.barColor !== "White"
      ? colorValue(view.barColor, rulerHues)
      : undefined;
  const needleColor = colorValue(view.needleColor ?? "White", rulerHues);
  return { vocalColor, color, ruler, barColor, needleColor };
}

function useWaveProgress(id: string, transfer?: Loading | null) {
  const prepared = transfer?.id === id ? transfer.prepared : undefined;
  useEffect(() => {
    if (prepared != null) waveProgress(id);
  }, [id, prepared]);
}

export function Wave({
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
  const snapPointer = useRef<OverviewPointer>(null);
  const openCueMenu = useContext(OpenCueMenu);
  const openDeck = useContext(OpenDeck);
  const startPos = useRef(0);
  const screen = useRef<Screen | null>(null);
  const [calls, setCalls] = useState<DetailCalls>();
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
  const { tip, describe, hover, show } = useWaveHint(mixTags, node, notes);
  const hintHover = useHoverTarget(i, d.id, d.rev);
  const layer = usePartLayer(d, peaks, span, stacked && !preparing, playhead);
  const vocals = useVocalRegions(d, overview, stems);
  const { vocalColor, color, ruler, barColor, needleColor } = useWaveColors(
    view,
    i,
    d,
    overview,
  );
  const { active, grab } = useScrub(
    i,
    d,
    overview,
    preparing,
    readonly || !ready,
  );
  // The canvas belongs to the deck. A scrub preview or marker hint belongs
  // to one load, even when the next load is the same recording.
  useLayoutEffect(() => {
    move(undefined);
    snapPointer.current?.move();
    show(undefined);
  }, [i, d.id, d.rev, preparing, readonly, ready, show]);
  const detailed =
    !overview && (view.waveColor === "rgb" || view.waveColor === "deck");
  useLayoutEffect(() => {
    const id = d.id;
    if (ready && !preparing)
      return watchBins(
        id,
        (data) =>
          setPicture((before) =>
            before?.id === id && before.data === data ? before : { id, data },
          ),
        complain,
        detailed,
      );
    if (!ready) setPicture(undefined);
  }, [ready, d.id, preparing, detailed]);
  useWaveProgress(d.id, transfer);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      size([entry.contentRect.width, entry.contentRect.height]),
    );
    observer.observe(node.current!);
    return () => observer.disconnect();
  }, []);
  const { waveColor, fitQuiet } = view;

  const text = useTextScale();
  const scale = window.devicePixelRatio || 1;
  // The needle stands on a whole pixel, the one the painter gives it.
  const half = (whole(roles.needle.width, scale) >> 1) / scale;
  const headLeft = Math.round(bounds[0] * playhead * scale) / scale - half;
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
    const lineAt = glide(
      line,
      `translateX(${-half}px)`,
      `translateX(${bounds[0] - half}px)`,
    );
    const shadeAt = glide(shade, "scaleX(0)", "scaleX(1)");
    let last = -1;
    state.paint = () => {
      wave.pos = state.pos;
      const at = atScreen(waveFrame(), wave, now()) / length;
      // Whole screen pixels only. A playing track crosses a few a second.
      const x = Math.round(at * bounds[0] * scale) / scale;
      if (x === last) return;
      last = x;
      lineAt.to(x / bounds[0]);
      shadeAt.to(x / bounds[0]);
    };
    const stop = listenWaves(state.paint);
    return () => {
      stop();
      state.paint = undefined;
      lineAt.stop();
      shadeAt.stop();
    };
  }, [overview, length, id, rev, fixed, i, bounds, scale, half]);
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
        pos,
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
        calls: readonly || fixed ? undefined : calls,
        markers: view.markers,
        half: overview || view.half,
        sections,
        points,
        notes: tagsToPaint,
        vocals,
        vocalColor,
        barColor,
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
    pos,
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
    calls,
    readonly,
    view.markers,
    view.half,
    sections,
    points,
    tagsToPaint,
    vocals,
    vocalColor,
    barColor,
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
  const targetRaw = (
    e: PointerEvent<HTMLDivElement>,
    box = e.currentTarget.getBoundingClientRect(),
  ) => {
    const u = (e.clientX - box.x) / box.width;
    const raw = overview
      ? u * d.length
      : waveStart(startPos.current, span, playhead) + u * span;
    return Math.max(0, Math.min(d.length - 1, Math.round(raw)));
  };
  const target = (raw: number, exact: boolean) => {
    const at = exact ? raw : grid + Math.round((raw - grid) / beat) * beat;
    return Math.min(d.length - 1, Math.max(0, Math.round(at)));
  };
  const clickTarget = (
    e: PointerEvent<HTMLDivElement>,
    playing: boolean,
    box = e.currentTarget.getBoundingClientRect(),
    raw = targetRaw(e, box),
  ) => {
    if (preparing) return target(raw, e.shiftKey);
    if (!e.shiftKey && playing === d.playing) {
      const snap = snapPointer.current?.click(raw);
      if (snap !== undefined) return snap;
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
      overview ? target(raw, e.shiftKey) : undefined,
    );
  };
  function pointerLocation(
    e: Pick<
      PointerEvent<HTMLDivElement>,
      "clientX" | "clientY" | "currentTarget"
    >,
    box: DOMRect,
  ) {
    const origin = overview
      ? 0
      : waveStart(
          atScreen(current(), { side: i, id, rev, length, pos, fixed }, now()),
          span,
          playhead,
        );
    const x = (frame: number) => ((frame - origin) * bounds[0]) / span;
    const pointer = e.clientX - box.left - e.currentTarget.clientLeft;
    const y =
      e.clientY -
      box.top -
      e.currentTarget.clientTop -
      (node.current?.offsetTop ?? 0);
    return { origin, x, pointer, y };
  }
  function inspect(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    snapPointer.current?.move(targetRaw(e, box), e.shiftKey);
    const { origin, x, pointer, y } = pointerLocation(e, box);
    if (!readonly && bounds[0] > 0)
      hintHover(
        Math.max(
          0,
          Math.min(
            length - 1,
            Math.round(origin + (pointer * span) / bounds[0]),
          ),
        ),
      );

    const mix = mixHint(
      view.markers ? mixTags : undefined,
      x,
      bounds,
      overview,
      pointer,
      y,
    );
    const nearest =
      mix ??
      nearestNote(notes, x, pointer, y, bounds[1]) ??
      nearestSection(
        { points, sections, markers: view.markers, cue, w: box.width },
        x,
        pointer,
      );
    describe(nearest, mix?.mark, e.clientX);
  }

  function description() {
    if (readonly) return "Read only";
    if (!ready) return load ? "Select a track to load" : undefined;
    return overview
      ? "Drag to seek, click a blue guide to align, Shift-click for an exact position"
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
    const visible = view.waveNames && song?.id === d.id;
    return (
      <WaveIdentity
        i={i}
        playhead={playhead}
        back={view.trackOffset}
        song={visible ? song : undefined}
        locked={readonly || preparing}
      />
    );
  }

  function snapGuide() {
    if (readonly || fixed) return null;
    return (
      <SnapLine
        side={i}
        pointer={overview ? snapPointer : undefined}
        publish={setCalls}
        overview={overview}
        width={bounds[0]}
        span={overview ? length : span}
        playhead={playhead}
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
            preparing={preparing && !peaks.length}
          />
        )}
        {!overview && (
          <span className="past" style={{ width: playhead * 100 + "%" }} />
        )}
        {snapGuide()}
        <span
          ref={needle}
          style={{
            left: overview ? 0 : headLeft,
            color: needleColor,
          }}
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
          <WaveHint
            tip={tip}
            heading={hover.heading}
            body={hover.body}
            mark={hover.mark}
          />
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
      style={markVars(scale)}
      onPointerLeave={() => {
        hintHover();
        snapPointer.current?.move();
        show(undefined);
      }}
      onWheel={() => show(undefined)}
      onContextMenu={(e) => {
        if (openDeck && (e.target as Element).closest(".waveIdentity"))
          return openDeck({ deck: i, at: here(e) });
        if (
          !openCueMenu ||
          readonly ||
          !ready ||
          preparing ||
          !song ||
          song.remote ||
          "roomGrid" in song
        )
          return;
        const box = e.currentTarget.getBoundingClientRect();
        const { x, pointer, y } = pointerLocation(e, box);
        const note = nearestNote(notes, x, pointer, y, bounds[1]);
        const section = nearestSection(
          { points, sections, markers: view.markers, cue, w: bounds[0] },
          x,
          pointer,
        );
        if (!note && !section) return;
        show(undefined);
        e.preventDefault();
        e.stopPropagation();
        openCueMenu({
          side: i,
          id: song.id,
          rev,
          hit: {
            x: e.clientX,
            y: e.clientY,
            cue: note?.at,
            section: section?.at,
          },
        });
      }}
      onPointerDown={(e) => {
        hintHover();
        show(undefined);
        if (readonly || !ready || e.button !== 0 || active.current) return;
        const box = e.currentTarget.getBoundingClientRect();
        snapPointer.current?.move(targetRaw(e, box), e.shiftKey);
        e.currentTarget.setPointerCapture(e.pointerId);
        startPos.current = atScreen(
          waveFrame(),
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
        grab(e, span / box.width, startPos.current);
        if (preparing) move(target(targetRaw(e, box), e.shiftKey));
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
        const at = overview ? targetRaw(e) : 0;
        snapPointer.current?.move(
          active.current.fine ? undefined : at,
          e.shiftKey,
        );
        active.current.move(e, at);
        if (preparing) move(target(overview ? at : targetRaw(e), e.shiftKey));
      }}
      onPointerUp={(e) => {
        if (active.current?.pointer !== e.pointerId) return;
        const box = overview
          ? e.currentTarget.getBoundingClientRect()
          : undefined;
        const raw = box ? targetRaw(e, box) : undefined;
        active.current.end(
          !readonly && ready
            ? (playing) => clickTarget(e, playing, box, raw)
            : undefined,
          e,
          raw,
          e.shiftKey ? undefined : snapPointer.current?.seek,
        );
        if (e.pointerType === "touch") snapPointer.current?.move();
        move(undefined);
      }}
      onPointerCancel={(e) => {
        hintHover();
        snapPointer.current?.move();
        if (active.current?.pointer === e.pointerId) active.current.end();
        move(undefined);
      }}
      onLostPointerCapture={(e) => {
        if (active.current?.pointer === e.pointerId) {
          snapPointer.current?.move();
          active.current.end();
        }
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
  locked,
}: {
  i: Side;
  song?: Song;
  locked: boolean;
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
      {song && creditOf(song).title && (
        <TrackHandle
          className="waveName"
          deck={i}
          song={song}
          locked={locked}
        />
      )}
      <b className="waveId">{letter(i)}</b>
    </span>
  );
}
