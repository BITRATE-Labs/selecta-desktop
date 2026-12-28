import { useCallback, useLayoutEffect, useRef } from "react";
import { type Board, type Side, type Snapshot, external, issue } from "./api";
import { softwareFader } from "./control-choices";
import { useSetting } from "./settings-store";
import type { useDropAlign } from "./use-drop-align";

export function autoplayBlock(
  s: Snapshot,
  performance: boolean,
  autoMix: boolean,
) {
  if (performance || s.room?.role !== "solo" || s.room.group)
    return "Available when practicing alone";
  if (!s.deck_settings.smart_load)
    return "Turn on Smart deck loading to use Autoplay";
  if (autoMix) return "Paused by Auto Mix";
}

function idle(b: Board) {
  return (
    !b.mic &&
    !b.sampler?.mask &&
    !b.decks.some(
      (d) =>
        d.playing ||
        d.holding ||
        d.jog?.touch ||
        d.jog?.frames ||
        d.jog?.reverse,
    )
  );
}

function available(s: Snapshot, side: Side) {
  return (
    s.room?.online &&
    !s.review &&
    !s.view.phones.cue[side] &&
    !(side < 4 && s.pads.dual[side & 1]) &&
    idle(s.view.board) &&
    (!s.plan || idle(s.plan)) &&
    !s.view.board.decks.some((_, i) => external(s.audio, i as Side))
  );
}

type Pending = {
  side: Side;
  before: number;
  until: number;
  id?: string;
  rev?: number;
};

// The room can have accepted a newer load or start before it reaches the speakers.
function sameLoad(
  id: string,
  current: Board["decks"][number],
  planned?: Board["decks"][number],
) {
  if (id !== current.id) return false;
  if (!planned) return true;
  return (
    current.rev === planned.rev &&
    current.id === planned.id &&
    !planned.starts &&
    !planned.offered
  );
}

// One double-click owns one possible start. An acknowledgement can arrive
// either side of the first playable frame, including for an imported row.
function advance(s: Snapshot, p: Pending, waitingForPosition: boolean) {
  if (performance.now() > p.until || !available(s, p.side)) return "done";
  const d = s.view.board.decks[p.side];
  if (d.rev === p.before) return;
  p.rev ??= d.rev;
  if (p.rev !== d.rev || d.starts || d.offered || d.owner !== "solo")
    return "done";
  if (!p.id || !d.length || waitingForPosition) return;
  if (!sameLoad(p.id, d, s.plan?.decks[p.side])) return "done";
  void issue("control", {
    change: {
      side: p.side,
      op: "play",
      id: d.id,
      rev: d.rev,
      value: 0,
      play_if_idle: true,
      ...(softwareFader() && { solo_fader: true }),
    },
  });
  return "done";
}

export function useAutoplay(
  s: Snapshot | undefined,
  dropped: ReturnType<typeof useDropAlign>,
  autoMix: boolean,
) {
  const enabled = useSetting("load.practicePlay");
  const performing = useSetting("record.performance");
  const pending = useRef<Pending | undefined>(undefined);
  const latest = useRef<Snapshot | undefined>(undefined);
  const settle = useCallback(() => {
    const p = pending.current,
      now = latest.current;
    if (p && (!now || advance(now, p, dropped.current.has(p.side)) === "done"))
      pending.current = undefined;
  }, [dropped]);
  // useDropAlign queues any chosen start position before this effect.
  useLayoutEffect(() => {
    latest.current =
      s && enabled && !autoplayBlock(s, performing, autoMix) ? s : undefined;
    settle();
  }, [s, enabled, performing, autoMix, settle]);
  useLayoutEffect(
    () => () => {
      pending.current = undefined;
    },
    [],
  );
  return useCallback(
    (side?: Side) => {
      pending.current = undefined;
      const now = latest.current;
      if (side == null || !now || !available(now, side)) return;
      const p: Pending = {
        side,
        before: now.view.board.decks[side].rev,
        until: performance.now() + 12000,
      };
      pending.current = p;
      return (id?: string | null) => {
        if (pending.current !== p) return;
        if (!id) pending.current = undefined;
        else {
          p.id = id;
          settle();
        }
      };
    },
    [settle],
  );
}
