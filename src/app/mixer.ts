import { blocked } from "../control-choices";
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
    for (const i of mine) {
      const d = s.view.board.decks[i];
      const up =
        mine.length === 1 ? d.low === 0 : (i === pair[1]) === a.low >= b.low;
      act(i, d, "low", Number(up), q(i));
    }
  }

  function stopAll(eject = false) {
    if (!s) return;
    const b = s.view.board;
    if (autoMix.on) autoMix.toggle();
    if (!eject && b.sampler?.mask) act(0, b.decks[0], "sample", 0);
    const mine = sides.filter(
      (i) => b.decks[i].id !== blank && b.decks[i].owner === s.room?.role,
    );
    for (const i of mine) if (b.decks[i].length) act(i, b.decks[i], "pause");
    if (!eject) return;
    for (const i of mine) {
      const { id, rev } = b.decks[i];
      // As in Stop & eject: the desk may not have seen the pause yet.
      void issue("control", {
        change: {
          op: "unload",
          side: i,
          id,
          rev,
          replace_before: rev,
          value: 1,
        },
      });
    }
  }
  const playAll =
    s && !s.review && sides.some((i) => paused(s, i))
      ? () => {
          const decks = sides
            .filter((i) => paused(s, i))
            .map((i) => {
              const d = s.view.board.decks[i];
              return [i, d.id, d.rev];
            });
          if (!decks.length) return;
          if (autoMix.on) autoMix.toggle();
          void issue("play_all", { decks });
        }
      : undefined;
  return { phone, cue, bass, playAll, stopAll };
}
