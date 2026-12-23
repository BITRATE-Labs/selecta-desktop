import { waveformObservers } from "./enrichment-data";
import { MixContext } from "./mix-context";
import { useTextScale } from "./display";
import { useScrub } from "./wave-gesture";
import { overviewBuffer } from "./overview-buffer";
import { StemCoverage } from "./track-parts";
import { usePartLayer } from "./stem-wave";
import { AlignWave } from "./align-wave";
import { Screen } from "./wave-screen";
import { landmarks, smartSnap } from "./smart-snap";
import { waveClick } from "./wave-markers";
import { useAnatomy } from "./use-anatomy";
import { phraseLabels } from "./anatomy-edits";
import { invoke } from "@tauri-apps/api/core";
import type { Bands } from "./wave-painter";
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
  bpm as deckBpm,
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
      .then((raw) => {
        if (!raw.byteLength || raw.byteLength % 4 !== 0)
          throw Error("This waveform could not be read.");
        const bins = new Uint8Array(raw);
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
    drop,
    cue,
    bar_offset: barOffset = 0,
    phrase_offset: phraseOffset = 0,
  } = d.marks;
  const { tags } = useContext(MixContext);
  const mixTags = tags.get(d.id);
  const { rows } = useAnatomy(
    song,
    d,
    stacked && !overview && !preparing && view.trackPhrases,
  );
  const sections = useMemo(
    () => (rows.length ? phraseLabels(rows) : undefined),
    [rows],
  );
  const points = useMemo(() => {
    const mine = song?.mine?.cues ?? [];
    const hidden = new Set(song?.mine?.hidden);
    const used = new Set(mine.flatMap((c) => (c.slot == null ? [] : [c.slot])));
    const external = (song?.source?.cues ?? []).filter(
      (c) => !hidden.has(c.key) && (c.slot == null || !used.has(c.slot)),
    );
    const saved = [...mine, ...external].map((c) => ({
      at: c.at,
      hot: c.slot != null,
      art: song?.mine?.styles?.[c.key],
    }));
    const suggested = view.autoCues
      ? (song?.suggestions ?? []).flatMap(({ at, bass_at }) =>
          (bass_at == null ? [at] : [at, bass_at]).map((frame) => ({
            at: frame,
            hot: false,
            auto: true,
          })),
        )
      : [];
    return [...saved, ...suggested].sort((a, b) => a.at - b.at);
  }, [song?.mine, song?.source, song?.suggestions, view.autoCues]);
  const beat = (HZ * 60) / bpm,
    pos = drag ?? d.pos;
  const span = overview ? d.length : beat * view.zoom;
  const layer = usePartLayer(d, peaks, span, stacked && !preparing);
  const from = overview ? 0 : pos - span / 2;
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
  const { frequency, ruler, fitQuiet } = view;
  const text = useTextScale();
  const scale = window.devicePixelRatio || 1;
  const fixed = drag !== undefined || preparing || !ready;
  const fallback = overview ? 0 : pos;
  const past = useRef<HTMLSpanElement>(null);
  const needle = useRef<HTMLSpanElement>(null);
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
      const p = atScreen(frame, wave, now());
      if (p === last) return;
      last = p;
      const at = p / length;
      line.style.transform = "translate3d(" + (at * bounds[0] - 1) + "px,0,0)";
      shade.style.transform = "scaleX(" + at + ")";
    });
  }, [overview, length, id, rev, pos, fixed, i, bounds]);
  useLayoutEffect(() => {
    const s = new Screen(node.current!, overview);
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
        span,
        grid,
        color,
        cue,
        drop,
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
        frequency,
        fitQuiet,
        split: layer !== peaks,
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
    span,
    grid,
    color,
    cue,
    drop,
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
    frequency,
    fitQuiet,
    d.loop_in,
    d.loop_out,
    overview,
    layer,
    peaks,
  ]);
  const targetRaw = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect(),
      u = (e.clientX - box.x) / box.width;
    const raw = overview ? u * d.length : startPos.current + (u - 0.5) * span;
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
      const candidates = board.decks.flatMap((ref, n) =>
        n !== i &&
        ref.length &&
        ref.playing &&
        !ref.holding &&
        ref.loop_out <= ref.loop_in
          ? [n as Side]
          : [],
      );
      const leader =
        candidates.find((n) => n === board.tempo_master) ??
        (candidates.length === 1 ? candidates[0] : undefined);
      if (leader != null) {
        const ref = board.decks[leader];
        const pos = atScreen(
          current(),
          {
            side: leader,
            id: ref.id,
            rev: ref.rev,
            length: ref.length,
            pos: ref.pos,
            fixed: false,
          },
          now(),
        );
        const snap = smartSnap(
          [
            landmarks(ref, songs[leader], true, tags.get(ref.id)),
            landmarks(d, song, true, mixTags),
          ],
          { ...ref, pos },
          d,
          deckBpm(board, leader),
          deckBpm(board, i),
          HZ,
          {
            at: targetRaw(e),
            tolerance: Math.min(beat, (8 * span) / box.width),
          },
        );
        if (snap) return Math.round(snap.destination);
      }
    }
    return waveClick(
      {
        points,
        cue,
        drop,
        markers: view.markers,
        overview,
        span,
        length,
        w: box.width,
        h: box.height,
      },
      overview ? 0 : startPos.current - span / 2,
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
              ? "Drag to scrub. Click to line up upcoming cues with the playing deck. Shift-click to seek freely. Right-click an auto cue to save it."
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
          !view.markers ||
          !view.autoCues
        )
          return;
        const box = e.currentTarget.getBoundingClientRect();
        const pointer = e.clientX - box.left;
        const nearest = points
          .filter((p) => "auto" in p && p.auto)
          .map((p) => ({
            at: p.at,
            px: Math.abs((p.at / d.length) * box.width - pointer),
          }))
          .sort((a, b) => a.px - b.px)[0];
        if (!nearest || nearest.px > 9) return;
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
        if (active.current?.pointer !== e.pointerId) return;
        active.current.move(e.clientX, targetRaw(e));
        if (preparing) move(target(e));
      }}
      onPointerUp={(e) => {
        if (active.current?.pointer !== e.pointerId) return;
        active.current.end(
          !readonly && ready ? () => clickTarget(e) : undefined,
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
          <span
            ref={past}
            className="past"
            style={{ width: overview ? "100%" : "50%" }}
          />
          <span
            ref={needle}
            style={{ left: overview ? 0 : "50%" }}
            className="needle"
          />
          {overview && <StemCoverage d={d} p={stems} compact />}
          {!readonly && !preparing && (
            <AlignWave
              wave={{ side: i, id, rev, length, pos, fixed }}
              width={bounds[0]}
              overview={overview}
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
