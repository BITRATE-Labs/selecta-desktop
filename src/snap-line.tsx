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
import type { Landing } from "./snap-overview";
import { MixContext } from "./mix-context";
import { listen, current } from "./motion";
import { now } from "./transport-view";
import { SnapGuide } from "./snap-guide";
import { NavigationHints, type Targets } from "./navigation-hints";
import { roomInterruption } from "./room-control";

type Line = {
  side: Side;
  width: number;
  span: number;
  playhead: number;
  overview: boolean;
  pointer?: RefObject<OverviewPointer | null>;
};
type Click = number | { at: number; done: Promise<true | void> };
export type OverviewPointer = {
  move: (at?: number, shift?: boolean) => void;
  seek: (at: number) => number | undefined;
  click: (at: number) => Click | undefined;
};
type Paint = (
  position?: number,
  head?: number,
  back?: number,
  next?: number,
) => void;
type Register = (paint: Paint, side: Side) => () => void;
type Guides = {
  register: Register;
  near: (i: Side, at: number, width: number) => Landing | undefined;
  click: (i: Side, pick: Landing) => Click;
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
        guide.call(i, false),
        guide.call(i, true),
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
    near(i, at, width) {
      const { s } = latest.current;
      const board = s.view.board;
      if (
        !snapping.current ||
        !mayUse(board.decks[i], s) ||
        (s.plan && !sameTracks(board, s.plan))
      )
        return;
      return guide.near(i, at, width, s.checking);
    },
    click(side, pick) {
      const { s, autoMix } = latest.current;
      const d = s.view.board.decks[side];
      const at = Math.min(d.length - 1, Math.round(pick.destination));
      const { live, muted } = snapStart(s, side, autoMix);
      if (!d.playing && !live) return at;
      const leader = pick.side,
        ref = s.view.board.decks[leader];
      const done = issue("control", {
        catch: muted,
        change: {
          side,
          id: d.id,
          rev: d.rev,
          op: "align_point",
          overview_snap: d.playing ? "playing" : "paused",
          mute_on_load: muted,
          value: pick.targetAt,
          align: { leader, id: ref.id, rev: ref.rev, at: pick.at },
        },
      });
      return { at, done };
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
}: Line) {
  const guides = useContext(Guides);
  const ref = useRef<HTMLSpanElement>(null);
  const hover = useRef<HTMLSpanElement>(null);
  const previous = useRef<HTMLSpanElement>(null);
  const following = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (
      !guides ||
      !element ||
      !previous.current ||
      !following.current ||
      !width ||
      !(span > 0)
    )
      return;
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
      back = line(previous.current),
      next = line(following.current);
    const preview = hover.current && line(hover.current, true);
    let cursor: number | undefined,
      bypass = false;
    let shown: Landing | undefined;
    const pick = (at: number) =>
      at === cursor && !bypass ? shown : guides.near(side, at, width);
    const redraw = () => {
      if (!preview) return;
      shown =
        bypass || cursor == null ? undefined : guides.near(side, cursor, width);
      preview(shown?.destination, 0);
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
    const paint: Paint = (position, head = 0, before, after) => {
      const x = snap(position, head);
      back(before, head, x < 0 ? undefined : x);
      next(after, head, x < 0 ? undefined : x);
      redraw();
    };
    const unregister = guides.register(paint, side);
    return () => {
      unregister();
      if (!pointer) return;
      pointer.current = null;
      window.removeEventListener("blur", clear);
      window.removeEventListener("keydown", shift);
      window.removeEventListener("keyup", shift);
    };
  }, [guides, side, width, span, playhead, overview, pointer]);
  return guides && width > 0 && span > 0 ? (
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
      <span className="snapLanding" aria-hidden="true" hidden ref={ref} />
      {pointer && (
        <span
          className="snapLanding overviewSnap"
          style={{ zIndex: 1 }}
          aria-hidden="true"
          hidden
          ref={hover}
        />
      )}
    </>
  ) : null;
}
