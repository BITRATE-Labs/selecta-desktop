import type { Board, Deck, Side } from "./api";

export const queueKey = "mine-queue";
export function loadedPick(
  pick: { id: string; before: number },
  deck: Pick<Deck, "id" | "length" | "rev">,
) {
  return deck.length > 0 && deck.rev !== pick.before && deck.id === pick.id;
}

const safe = (d: Deck, muted: boolean) =>
  d.length > 0 &&
  !d.holding &&
  !d.offered &&
  !d.jog?.touch &&
  !d.jog?.frames &&
  !d.jog?.reverse &&
  (!d.playing || (muted && d.fader === 0));

// One record per channel, for the current load only. Count mixer frames,
// not wall time, so a paused audio clock cannot age a track.
export class MixHistory {
  private rows: {
    id: string;
    rev: number;
    since: number;
    mixed: number;
    live: boolean;
  }[] = [];
  private at = 0;

  observe(board: Board, at: number) {
    this.rows.length = board.decks.length;
    board.decks.forEach((d, i) => {
      let r = this.rows[i];
      if (!r || r.id !== d.id || r.rev !== d.rev || at < this.at)
        r = this.rows[i] = {
          id: d.id,
          rev: d.rev,
          since: at,
          mixed: 0,
          live: false,
        };
      if (r.live) r.mixed += at - this.at;
      r.live =
        d.playing &&
        d.fader > 0 &&
        d.trim !== 0 &&
        board.master > 0 &&
        board.cross * d.assign > -1;
    });
    this.at = at;
  }

  choose(
    board: Board,
    plan: Board,
    eligible: (i: Side) => boolean,
    muted: boolean,
  ): Side | undefined {
    const choices = board.decks
      .map((_, i) => i as Side)
      .filter((i) => {
        const d = board.decks[i],
          p = plan.decks[i];
        return (
          !!p &&
          d.rev === p.rev &&
          d.id === p.id &&
          safe(d, muted) &&
          safe(p, muted) &&
          eligible(i)
        );
      });
    return choices.sort(
      (a, b) =>
        Number(plan.decks[b].playing) - Number(plan.decks[a].playing) ||
        (this.rows[b]?.mixed ?? 0) - (this.rows[a]?.mixed ?? 0) ||
        (this.rows[a]?.since ?? 0) - (this.rows[b]?.since ?? 0) ||
        a - b,
    )[0];
  }
}
