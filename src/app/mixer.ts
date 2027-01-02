import { blocked } from "../control-choices";
import { pressAll, pressOn, pressPlay } from "../play-press";
import { useAutoMix } from "../use-auto-mix";
import {
  sides,
  blank,
  type Side,
  type Snapshot,
  act,
  issue,
  mayUse,
  external,
} from "../api";

function paused(s: Snapshot, i: Side) {
  const d = s.view.board.decks[i];
  const planned = s.plan?.decks[i] ?? d;
  return (
    d.id !== blank &&
    d.id === planned.id &&
    d.rev === planned.rev &&
    [d, planned].every(
      (deck) =>
        deck.owner === s.room?.role &&
        deck.length &&
        !deck.playing &&
        !deck.holding &&
        !deck.offered &&
        !deck.jog?.touch &&
        !deck.jog?.frames &&
        !deck.jog?.reverse,
    ) &&
    !s.checking?.[i] &&
    !s.copying?.[i] &&
    !external(s.audio, i) &&
    !blocked("control", { change: { side: i, op: "play" } })
  );
}

export function mixerCommands(
  s: Snapshot | undefined,
  pair: [Side, Side],
  q: (side: Side) => boolean,
  autoMix: ReturnType<typeof useAutoMix>,
  cancelStarts: (unload: boolean) => void,
) {
  const phone = (op: "blend" | "level" | "master", value = 0) => {
    if (s && !s.review)
      issue(
        "phones",
        { op, value },
        op === "master" ? undefined : "phones." + op,
      );
  };
  const cue = (i: Side) => {
    if (s && !s.review) issue("phones", { op: "cue", side: i });
  };
  function bass() {
    if (!s || s.review) return;
    const [a, b] = pair.map((i) => s.view.board.decks[i]);
    const mine = pair.filter((i) => {
      const d = s.view.board.decks[i];
      return d.length && mayUse(d, s);
    });
    if (mine.length === 2) {
      void issue("mix_pair", {
        action: "bass",
        decks: mine.map((side) => {
          const d = s.view.board.decks[side];
          return [side, d.id, d.rev];
        }),
        on: a.low >= b.low ? pair[1] : pair[0],
        next_beat: mine.some(q),
      });
    } else if (mine.length === 1) {
      const i = mine[0];
      const d = s.view.board.decks[i];
      act(i, d, "low", Number(d.low === 0), q(i));
    }
  }

  function stopAll(unload = false) {
    if (!s || s.review) return;
    cancelStarts(unload);
    // Also a track chosen a moment ago, which a room only plans yet.
    const b = s.plan ?? s.view.board;
    if (autoMix.on) autoMix.toggle();
    const sampler = !unload && !!b.sampler?.mask;
    const decks = sides.flatMap((side) => {
      const { id, owner, rev } = b.decks[side];
      if (id === blank) return [];
      if (owner !== s.room?.role) {
        // Another DJ's deck plays on. This DJ's start on it does not come.
        if (pressOn(side)?.playing) pressPlay(s, side, false);
        return [];
      }
      return [[side, id, rev]];
    });
    if (!decks.length && !sampler) return;
    const done = issue("stop_all", { decks, sampler, unload });
    const stopped = decks.map(([side]) => side as Side);
    pressAll(s, stopped, false, done);
  }
  const playAll =
    s && !s.review && sides.some((i) => paused(s, i))
      ? () => {
          const start = sides.filter((i) => paused(s, i));
          const decks = start.map((i) => {
            const d = s.view.board.decks[i];
            return [i, d.id, d.rev];
          });
          if (!decks.length) return;
          if (autoMix.on) autoMix.toggle();
          pressAll(s, start, true, issue("play_all", { decks }));
        }
      : undefined;
  return { phone, cue, bass, playAll, stopAll };
}
