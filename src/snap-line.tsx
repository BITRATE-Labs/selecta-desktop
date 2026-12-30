import { sameTracks, triggerSnap, type SnapGesture } from "./snap-action";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { HZ, issue, mayUse, type Side, type Snapshot, type Song } from "./api";
import { snapStart } from "./control-choices";
import { callAt, type CallStops, type DetailCalls } from "./call-positions";
import { guideOpacity, previewCount, type Landing } from "./snap-overview";
import { MixContext } from "./mix-context";
import { listen, current } from "./motion";
import { now } from "./transport-view";
import { SnapGuide } from "./snap-guide";
import type { WaveClick } from "./wave-gesture";
import { NavigationHints, type Targets } from "./navigation-hints";
import { roomInterruption } from "./room-control";

type Line = {
  side: Side;
  width: number;
  span: number;
  playhead: number;
  overview: boolean;
  pointer?: RefObject<OverviewPointer | null>;
  detailCalls?: (calls?: DetailCalls) => void;
};
export type OverviewPointer = {
  move: (at?: number, shift?: boolean) => void;
  seek: (at: number) => number | undefined;
  click: (at: number) => WaveClick | undefined;
};
type Paint = (position?: number, head?: number, stops?: CallStops) => void;
type Register = (paint: Paint, side: Side) => () => void;
type Guides = {
  register: Register;
  near: (
    i: Side,
    at: number,
    width: number,
    previews?: number[],
  ) => Landing | undefined;
  click: (i: Side, pick: Landing) => WaveClick;
};
const Guides = createContext<Guides | null>(null);

export function SnapLines({
  s,
  songs,
  gesture,
  autoMix,
  children,
}: {
  s: Snapshot;
  autoMix: boolean;
  gesture: RefObject<SnapGesture | undefined>;
  songs: (Song | undefined)[];
  children: ReactNode;
}) {
  const { tags } = useContext(MixContext);
  const [lines] = useState(() => new Map<Paint, Side>());
  const [guide] = useState(() => new SnapGuide(HZ));
  const latest = useRef({ s, autoMix });
  const checking = useRef(s.checking);
  const [targets] = useState<Targets>(() => ({
    jumps: new Map(),
    hover: new Map(),
    snap: (i: Side) =>
      checking.current?.[i] ? undefined : guide.destination(i),
  }));
  const [padsOnly] = useState(() => ({ ...targets, snap: () => undefined }));
  const board = s.view.board;
  const visible =
    !s.review &&
    (!s.room || !roomInterruption(s.room)) &&
    board.decks.some((d) => d.length);
  const enabled =
    visible && s.room?.online && board.decks.filter((d) => d.length).length > 1;
  const snapping = useRef(enabled);
  useLayoutEffect(() => {
    gesture.current = (next, i, [id, rev]) => {
      const other = next.view.board;
      const d = other.decks[i];
      if (
        !s.deck_settings.snap_cue ||
        next.review ||
        next.checking?.[i] ||
        d?.id !== id ||
        d.rev !== rev ||
        next.room?.invite !== s.room?.invite ||
        !sameTracks(board, other) ||
        (next.plan && !sameTracks(other, next.plan))
      )
        return;
      triggerSnap(other, next.room, i, songs, tags, true);
    };
    return () => {
      gesture.current = undefined;
    };
  }, [s, board, songs, tags, gesture]);
  const moving = visible && board.decks.some((d) => d.playing);
  const [paintSide] = useState(() => (paint: Paint, i: Side) => {
    if (checking.current?.[i]) paint();
    else
      paint(
        snapping.current ? guide.destination(i) : undefined,
        guide.head(i),
        guide.calls(i),
      );
  });
  // Use the same display timestamp as the wave painter. One animation
  // callback serves every guide, even when a packet and a snapshot arrive
  // together. Scoring stays on the guide's cue-change schedule.
  const [draw] = useState(() => {
    let pending = 0;
    function paint(t: number, live: boolean) {
      const moving = guide.advance(live ? current() : undefined, t);
      for (const [paintLine, i] of lines) paintSide(paintLine, i);
      return moving;
    }
    function frame(at: number) {
      pending = 0;
      if (paint(performance.timeOrigin + at, true) && lines.size) queue();
    }
    function queue() {
      if (!pending) pending = requestAnimationFrame(frame);
    }
    function cancel() {
      if (pending) cancelAnimationFrame(pending);
      pending = 0;
    }
    return { queue, cancel, still: () => paint(now(), false) };
  });
  // Lanes also mount or resize independently while both decks are paused.
  const [register] = useState<Register>(() => (paint: Paint, side: Side) => {
    lines.set(paint, side);
    paintSide(paint, side);
    return () => {
      lines.delete(paint);
    };
  });
  const [guides] = useState<Guides>(() => ({
    register,
    near(i, at, width, previews) {
      const { s } = latest.current;
      const board = s.view.board;
      if (
        !snapping.current ||
        !mayUse(board.decks[i], s) ||
        (s.plan && !sameTracks(board, s.plan))
      )
        return;
      return guide.near(i, at, width, s.checking, previews);
    },
    click(side, pick) {
      const { s, autoMix } = latest.current;
      const d = s.view.board.decks[side];
      const at = Math.min(d.length - 1, Math.round(pick.destination));
      const { live, muted } = snapStart(s, side, autoMix);
      if (!d.playing && !live) return at;
      const motion = guide.motion(side, pick);
      // A deck can mount before the first transport packet. Hold the guide
      // at its snapshot position until the audio clock becomes available.
      if (!current())
        motion.fallback = {
          when: now(),
          reach: 0,
          at: s.view.at,
          levels: s.view.levels,
          decks: s.view.board.decks.map(({ id, rev, pos, starts }) => ({
            id,
            rev,
            pos,
            starts,
            speed: 0,
            remaining: 0,
            loop_in: 0,
            loop_out: 0,
          })),
        };
      const done = issue("control", {
        catch: muted,
        change: {
          side,
          id: d.id,
          rev: d.rev,
          op: "align_point",
          overview_snap: d.playing ? "playing" : "paused",
          mute_on_load: muted,
          value: motion.value,
          align: motion.align,
        },
      });
      return { at, done, motion };
    },
  }));
  useLayoutEffect(() => {
    latest.current = { s, autoMix };
    checking.current = s.checking;
    snapping.current = enabled;
    if (!visible) return;
    guide.update(board, songs, tags, s.deck_settings);
    if (moving) draw.queue();
    else draw.still();
  });
  useLayoutEffect(() => {
    if (!moving) return;
    const stop = listen(draw.queue);
    return () => {
      stop();
      draw.cancel();
    };
  }, [moving, draw]);
  return (
    <Guides.Provider value={visible ? guides : null}>
      <NavigationHints.Provider
        value={s.room?.group ? (enabled ? targets : padsOnly) : null}
      >
        {children}
      </NavigationHints.Provider>
    </Guides.Provider>
  );
}

export function SnapLine({
  side,
  width,
  span,
  playhead,
  overview,
  pointer,
  detailCalls,
}: Line) {
  const guides = useContext(Guides);
  const ref = useRef<HTMLSpanElement>(null);
  const hover = useRef<HTMLSpanElement>(null);
  const previous = useRef<HTMLSpanElement>(null);
  const following = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!guides || !element || !width || !(span > 0)) return;
    const scale = window.devicePixelRatio || 1;
    const line = (el: HTMLSpanElement, smooth = false) => {
      let last: number | undefined;
      return (position: number | undefined, head: number, avoid = -4) => {
        const fraction =
          position == null
            ? -1
            : overview
              ? position / span
              : playhead + (position - head) / span;
        const pixel =
          fraction < 0 || fraction >= 1
            ? -1
            : smooth
              ? fraction * width
              : Math.round(fraction * width * scale) / scale;
        const x = Math.abs(pixel - avoid) < 2 ? -1 : pixel;
        if (last === x) return x;
        last = x;
        if (el.hidden !== x < 0) el.hidden = x < 0;
        if (x >= 0) el.style.transform = "translate3d(" + x + "px,0,0)";
        return x;
      };
    };
    const snap = line(element, true),
      back = previous.current && line(previous.current),
      next = following.current && line(following.current);
    const previews =
      hover.current &&
      Array.from(hover.current.children, (el) => {
        const mark = el as HTMLSpanElement;
        const draw = line(mark, true);
        let last: number | undefined;
        return (position: number | undefined, cursor: number | undefined) => {
          const x = draw(position, 0);
          if (x < 0 || cursor == null) return;
          const opacity =
            Math.round(guideOpacity(x - (cursor * width) / span) * 100) / 100;
          if (last !== opacity) mark.style.opacity = String(opacity);
          last = opacity;
        };
      });
    const positions: number[] = [];
    let cursor: number | undefined,
      bypass = false;
    let shown: Landing | undefined;
    const pick = (at: number) =>
      at === cursor && !bypass ? shown : guides.near(side, at, width);
    const redraw = () => {
      if (!previews) return;
      positions.length = 0;
      shown =
        bypass || cursor == null
          ? undefined
          : guides.near(side, cursor, width, positions);
      for (let i = 0; i < previews.length; i++)
        previews[i](positions[i], cursor);
    };
    const move = (at?: number, shift = false) => {
      cursor = at;
      bypass = shift;
      redraw();
    };
    const shift = (e: KeyboardEvent) => {
      if (e.key === "Shift" && cursor != null) move(cursor, e.shiftKey);
    };
    const clear = () => move();
    if (pointer) {
      pointer.current = {
        move,
        seek(at) {
          const result = pick(at);
          if (result) return Math.min(span - 1, Math.round(result.destination));
        },
        click(at) {
          const result = pick(at);
          if (result) return guides.click(side, result);
        },
      };
      window.addEventListener("blur", clear);
      window.addEventListener("keydown", shift);
      window.addEventListener("keyup", shift);
    }
    // A detail lane paints CALL on its own clock. Publish only a new stop
    // list or a change in which marker the blue sync guide covers.
    let last: DetailCalls | undefined;
    const paint: Paint = (position, head = 0, stops) => {
      const x = snap(position, head);
      if (detailCalls) {
        if (!stops) {
          if (last) detailCalls(undefined);
          last = undefined;
          return;
        }
        const covered = (forward: boolean) => {
          if (x < 0 || position == null) return false;
          const at = callAt(stops, head, forward);
          return at != null && Math.abs(at - position) * width < 2 * span;
        };
        const hideBack = covered(false),
          hideNext = covered(true);
        if (
          last?.stops !== stops ||
          last.hideBack !== hideBack ||
          last.hideNext !== hideNext
        ) {
          last = { stops, hideBack, hideNext };
          detailCalls(last);
        }
        return;
      }
      const avoid = x < 0 ? undefined : x;
      back?.(stops && callAt(stops, head, false), head, avoid);
      next?.(stops && callAt(stops, head, true), head, avoid);
      redraw();
    };
    const unregister = guides.register(paint, side);
    return () => {
      unregister();
      if (last) detailCalls?.();
      if (!pointer) return;
      pointer.current = null;
      window.removeEventListener("blur", clear);
      window.removeEventListener("keydown", shift);
      window.removeEventListener("keyup", shift);
    };
  }, [guides, side, width, span, playhead, overview, pointer, detailCalls]);
  return guides && width > 0 && span > 0 ? (
    <>
      {overview && (
        <>
          <span
            className="callLanding previousCall"
            aria-hidden="true"
            hidden
            ref={previous}
          />
          <span
            className="callLanding nextCall"
            aria-hidden="true"
            hidden
            ref={following}
          />
        </>
      )}
      <span className="snapLanding" aria-hidden="true" hidden ref={ref} />
      {pointer && (
        <span ref={hover} aria-hidden="true" style={{ display: "contents" }}>
          {Array.from({ length: previewCount }, (_, n) => (
            <span
              key={n}
              className="snapLanding overviewSnap"
              style={{ zIndex: 1 }}
              hidden
            />
          ))}
        </span>
      )}
    </>
  ) : null;
}
