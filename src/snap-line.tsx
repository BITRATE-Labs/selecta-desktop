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
import { HZ, type Side, type Snapshot, type Song } from "./api";
import { MixContext } from "./mix-context";
import { listen, current } from "./motion";
import { now, type Anchor } from "./transport-view";
import { SnapGuide } from "./snap-guide";
import { roomInterruption } from "./room-control";

type Line = {
  side: Side;
  width: number;
  span: number;
  playhead: number;
  overview: boolean;
};
type Paint = (position?: number, head?: number) => void;
type Register = (paint: Paint, side: Side) => () => void;
const Guides = createContext<Register | null>(null);

export function SnapLines({
  s,
  songs,
  gesture,
  children,
}: {
  s: Snapshot;
  gesture: RefObject<SnapGesture | undefined>;
  songs: (Song | undefined)[];
  children: ReactNode;
}) {
  const { tags } = useContext(MixContext);
  const [lines] = useState(() => new Map<Paint, Side>());
  const [guide] = useState(() => new SnapGuide(HZ));
  const checking = useRef(s.checking);
  const board = s.view.board;
  const enabled =
    !s.review &&
    s.room?.online &&
    !roomInterruption(s.room) &&
    board.decks.filter((d) => d.length).length > 1;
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
  const moving = enabled && board.decks.some((d) => d.playing);
  const [draw] = useState(() => (frame?: Anchor) => {
    guide.advance(frame, now());
    for (const [paint, i] of lines) {
      if (checking.current?.[i]) paint();
      else paint(guide.destination(i), guide.head(i));
    }
  });
  // Lanes also mount or resize independently while both decks are paused.
  const [register] = useState<Register>(() => (paint: Paint, side: Side) => {
    lines.set(paint, side);
    if (!checking.current?.[side])
      paint(guide.destination(side), guide.head(side));
    return () => {
      lines.delete(paint);
    };
  });
  useLayoutEffect(() => {
    checking.current = s.checking;
    if (!enabled) return;
    guide.update(board, songs, tags);
    draw(moving ? current() : undefined);
  });
  useLayoutEffect(() => {
    if (moving) return listen(draw);
  }, [moving, draw]);
  return (
    <Guides.Provider value={enabled ? register : null}>
      {children}
    </Guides.Provider>
  );
}

export function SnapLine({ side, width, span, playhead, overview }: Line) {
  const register = useContext(Guides);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!register || !element || !width || !(span > 0)) return;
    const scale = window.devicePixelRatio || 1;
    let last: number | undefined;
    const paint: Paint = (position, head = 0) => {
      const fraction =
        position == null
          ? -1
          : overview
            ? position / span
            : playhead + (position - head) / span;
      const x =
        fraction < 0 || fraction >= 1
          ? -1
          : Math.round(fraction * width * scale) / scale;
      if (last === x) return;
      last = x;
      element.hidden = x < 0;
      if (x >= 0) element.style.transform = "translate3d(" + x + "px,0,0)";
    };
    return register(paint, side);
  }, [register, side, width, span, playhead, overview]);
  return register && width > 0 && span > 0 ? (
    <span className="snapLanding" aria-hidden="true" hidden ref={ref} />
  ) : null;
}
