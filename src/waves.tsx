import { waveformObservers } from "./enrichment-data";
import { MixContext } from "./mix-context";
import { useTextScale } from "./display";
import { useScrub } from "./wave-gesture";
import { overviewBuffer } from "./overview-buffer";
import { StemCoverage } from "./track-parts";
import { usePartLayer } from "./stem-wave";
import { AlignWave } from "./align-wave";
import { Screen } from "./wave-screen";
import { landmarks, snapAcrossDecks } from "./smart-snap";
import {
  waveStart,
  playheadPercent,
  waveClick,
  wavePoints,
  waveSections,
  nearestSection,
} from "./wave-markers";
import { useAnatomy } from "./use-anatomy";
import { invoke } from "@tauri-apps/api/core";
import { keepSwings, type Bands } from "./wave-painter";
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
import { type Layout, hues } from "./layout";
import { Icon } from "./icons";
import {
  act,
  type Loading,
  type Role,
  type Board,
  type Deck,
  type Song,
  type StemProgress,
  type Side,
  blank,
  HZ,
  complain,
  send,
  letter,
  clock,
} from "./api";

// Duplicated views of the same clip share a single read. Keep the JS cache bounded.
const silent: Bands = new Uint8Array();
const cache = new Map<string, Promise<Bands>>();
export function binsFor(id: string) {
  let rows = cache.get(id);
  if (!rows) {
    rows = invoke<ArrayBuffer>("waveform", { id })
      .then(async (raw) => {
        if (!raw.byteLength || raw.byteLength % 4 !== 0)
          throw Error("This waveform could not be read.");
        const bins = new Uint8Array(raw);
        // The browser version has none. Every look also draws without them.
        const swings = await invoke<ArrayBuffer>("wave_swings", { id }).catch(
          () => undefined,
        );
        if (swings) keepSwings(bins, new Uint8Array(swings));
        for (const observe of waveformObservers) observe(id, bins);
        return bins;
      })
      .catch((e) => {
        if (cache.get(id) === rows) cache.delete(id);
        throw e;
      });
    if (cache.size >= 10) cache.delete(cache.keys().next().value!);
    cache.set(id, rows);
  }
  return rows;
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
  playhead = 0.5,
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
  const [picture, setPicture] = useState<{ id: string; data: Bands }>();
  const peaks =
    picture?.id === d.id && !preparing && d.length ? picture.data : silent;
  const [preview, move] = useState<number>();
  const drag = readonly ? undefined : preview;
  const [bounds, size] = useState([0, 0]);
  const {
    grid,
    bpm,
    cue,
    bar_offset: barOffset = 0,
    phrase_offset: phraseOffset = 0,
  } = d.marks;
  const { tags } = useContext(MixContext);
  const mixTags = tags.get(d.id);
  const { rows } = useAnatomy(
    song,
    d,
    !preparing && (view.trackPhrases || view.autoCues),
  );
  const sections = useMemo(
    () => waveSections(rows, view.autoCues, view.trackPhrases && !overview),
    [rows, view.autoCues, view.trackPhrases, overview],
  );
  const points = useMemo(
    () => wavePoints(song?.mine, song?.source),
    [song?.mine, song?.source],
  );
  const beat = (HZ * 60) / bpm,
    pos = drag ?? d.pos;
  const span = overview ? d.length : beat * view.zoom;
  const layer = usePartLayer(d, peaks, span, stacked && !preparing, playhead);
  const from = overview ? 0 : waveStart(pos, span, playhead);
  const color =
    hues[
      [
        view.colorA,
        view.colorB,
        view.colorC,
        view.colorD,
        view.colorE,
        view.colorF,
        view.colorG,
        view.colorH,
      ][i]
    ];
  const ready = !!d.length;
  const { active, grab } = useScrub(
    i,
    d,
    overview,
    preparing,
    readonly || !ready,
  );
  useEffect(() => {
    let active = true;
    const id = d.id;
    if (ready && !preparing)
      binsFor(id)
        .then((rows) => {
          if (active) setPicture({ id, data: rows });
        })
        .catch((e) => {
          if (active) complain(e);
        });
    return () => {
      active = false;
    };
  }, [ready, d.id, preparing]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      size([entry.contentRect.width, entry.contentRect.height]),
    );
    observer.observe(node.current!);
    return () => observer.disconnect();
  }, []);
  const { waveColor, ruler, fitQuiet } = view;
  const text = useTextScale();
  const scale = window.devicePixelRatio || 1;
  const fixed = drag !== undefined || preparing || !ready;
  const fallback = overview ? 0 : pos;
  const past = useRef<HTMLSpanElement>(null);
  const needle = useRef<HTMLSpanElement>(null);
  const marks = useRef<HTMLCanvasElement>(null);
  const length = d.length,
    id = d.id,
    rev = d.rev;
  // The overview moves by a small fraction of a pixel per update. Keep its
  // extent and cursor on the same clock as the detail, without layout reads.
  useLayoutEffect(() => {
    if (!overview || !length || !bounds[0]) return;
    const line = needle.current,
      shade = past.current;
    if (!line || !shade) return;
    const wave = { side: i, length, id, rev, pos, fixed };
    let last = -1;
    return listen((frame) => {
      const at = atScreen(frame, wave, now()) / length;
      // Whole screen pixels only. A playing track crosses a few a second, and
      // each move makes the window lay out its layers again.
      const x = Math.round(at * bounds[0] * scale) / scale;
      if (x === last) return;
      last = x;
      line.style.transform = "translate3d(" + (x - 1) + "px,0,0)";
      shade.style.transform = "scaleX(" + x / bounds[0] + ")";
    });
  }, [overview, length, id, rev, pos, fixed, i, bounds, scale]);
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
        longBars: view.longBars,
        phrases: view.phrases,
        half: overview || view.half,
        barOffset,
        phraseOffset,
        sections,
        points,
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
    view.longBars,
    view.phrases,
    view.half,
    barOffset,
    phraseOffset,
    sections,
    points,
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
  const buffer = overview ? overviewBuffer(d, transfer, role) : undefined;
  const retry = buffer?.retry;
  const left = (t: number) => ((t - from) / span) * 100 + "%";
  return (
    <div
      data-point={(stacked ? "wave" : overview ? "overview" : "detail") + i}
      data-preparing={preparing || undefined}
      data-loaded-id={d.id}
      data-layer={layer !== peaks ? "stems" : undefined}
      data-bins={peaks.length / 4 || undefined}
      data-beats={overview ? undefined : Math.round(span / beat)}
      className={
        "wave " +
        (overview ? "overview" : "detail") +
        (stacked ? " wideWave" : "") +
        (readonly ? " locked" : "") +
        (ready ? " loaded" : "")
      }
      aria-disabled={readonly || undefined}
      aria-description={
        readonly
          ? "Read only"
          : ready
            ? overview
              ? "Drag to scrub. Click to line up upcoming cues with the playing deck. Shift-click to seek freely. Right-click a phrase marker to save a memory cue."
              : "Scroll to zoom. Drag to scratch. Click a marker flag to seek."
            : load
              ? "Select a track to load"
              : undefined
      }
      aria-label={letter(i) + (overview ? " track overview" : " beat detail")}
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
        void send("cues", {
          action: "store",
          side: i,
          id: d.id,
          rev: d.rev,
          at: nearest.at,
          name: "",
        })
          .then(() => complain("Memory cue saved · " + clock(nearest.at)))
          .catch(complain);
      }}
      onPointerDown={(e) => {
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
        if (!active.current && ready && span) {
          const box = e.currentTarget.getBoundingClientRect();
          const nearest = nearestSection(
            { points, sections, markers: view.markers, cue, w: box.width },
            (at) => ((at - from) * box.width) / span,
            e.clientX - box.left,
          );
          e.currentTarget.title = nearest
            ? nearest.hint + " · " + clock(nearest.at, true)
            : "";
        }
        if (active.current?.pointer !== e.pointerId) return;
        active.current.move(e.clientX, overview ? targetRaw(e) : 0);
        if (preparing) move(target(e));
      }}
      onPointerUp={(e) => {
        if (active.current?.pointer !== e.pointerId) return;
        active.current.end(
          !readonly && ready ? () => clickTarget(e) : undefined,
          e.clientX,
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
      {overview && ready && <span ref={past} className="past" />}
      {overview && <canvas ref={marks} />}
      {ready ? (
        <>
          {!readonly && preparing && overview && (
            <span className="seeking">Choose a starting beat</span>
          )}
          {overview &&
            d.loop_out > d.loop_in &&
            d.loop_out > from &&
            d.loop_in < from + span && (
              <span
                className="loopRegion"
                style={{
                  left: left(Math.max(d.loop_in, from)),
                  right:
                    (1 - Math.min(1, (d.loop_out - from) / span)) * 100 + "%",
                }}
              />
            )}
          {buffer && (
            <span
              className="roomCoverage"
              role="img"
              aria-label={
                buffer.ranges
                  .map(
                    ([a, b]) =>
                      "Room audio ready from " + clock(a) + " to " + clock(b),
                  )
                  .join(", ") || "Room audio loading"
              }
            >
              {buffer.ranges.map(([a, b]) => (
                <span
                  className="roomRange"
                  key={a}
                  style={{
                    left: left(a),
                    width: ((b - a) / d.length) * 100 + "%",
                  }}
                />
              ))}
            </span>
          )}
          {buffer?.ghost && (!readonly || buffer.ghost.automatic) && (
            <span
              className="seekGhost"
              style={{ left: left(buffer.ghost.at) }}
              role="img"
              aria-label={
                (buffer.ghost.automatic
                  ? "Preparing jump to "
                  : "Jump waiting for confirmation at ") +
                clock(buffer.ghost.at)
              }
            />
          )}
          {retry != null && !readonly && !preparing && (
            <button
              type="button"
              className="seekRetry"
              data-ready={buffer?.ghost?.ready}
              aria-label={
                (buffer?.ghost?.ready ? "Jump to " : "Retry jump to ") +
                clock(retry)
              }
              style={{
                left:
                  "clamp(0px, calc(" + left(retry) + " - 11px), 100% - 22px)",
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                void act(i, d, "seek", retry);
              }}
            >
              <Icon name="jump" size={14} />
            </button>
          )}
          {!overview && (
            <span className="past" style={{ width: playhead * 100 + "%" }} />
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
          {stacked && <b className="waveId">{letter(i)}</b>}
          {drag != null && <output>{clock(drag)}</output>}
        </>
      ) : (
        !overview && (
          <div className="emptyWave">
            {stacked && <b className="waveId">{letter(i)}</b>}
            {d.id === blank ? (
              load && !readonly ? (
                <button
                  className="loadTarget"
                  aria-label={"Load on deck " + letter(i)}
                  onClick={load}
                >
                  <Icon name="song" size={18} />
                  Load selection <kbd>{i + 1}</kbd>
                </button>
              ) : (
                <span>Empty</span>
              )
            ) : (
              <span className={error ? "bad" : ""}>
                {error || "Preparing audio…"}
              </span>
            )}
          </div>
        )
      )}
      {readonly && d.owner && (
        <span className="waveLock" aria-hidden="true">
          <Icon name="lock" size={13} />
        </span>
      )}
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
      data-hint="Drag to move the playhead. Double-click to center."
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
      onDoubleClick={() => commit(50)}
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
