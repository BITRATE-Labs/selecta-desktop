import type { Packet } from "./stage-tracks";

export type LastTrack = { title: string; artist: string };
type Heard = {
  id: string;
  credit: LastTrack;
  bar: number;
  elapsed: number;
  last?: number;
  mayCredit?: () => boolean;
};
type Deck = Packet["decks"][number];

function onAir(d: Deck, cross = 0) {
  return d.playing && (d.fader ?? 1) > 0 && (d.assign ?? 0) * cross > -1;
}

// Keep one finished public credit per Stage, shared across both sides of a
// fade. The audio clock excludes repeated paints of the same meter report.
export function lastTrack(guard?: (id: string) => (() => boolean) | undefined) {
  const heard = new Map<number, Heard>();
  let previous: Heard | undefined;
  let through = -1;

  function leave(i: number, row: Heard) {
    if (row.elapsed >= row.bar && row.credit.title.trim()) previous = row;
    heard.delete(i);
  }
  return (p: Packet): LastTrack | undefined => {
    const at = p.at / 48;
    if (
      !p.count ||
      p.review !== undefined ||
      !Number.isFinite(at) ||
      at < through ||
      at - through > 15000
    ) {
      heard.clear();
      previous = undefined;
    }
    through = at;
    if (p.review !== undefined || !p.count || !Number.isFinite(at)) return;

    for (const [i, row] of heard) {
      const d = i < p.count ? p.decks[i] : undefined;
      // A change in visibility can also replace a browser's local token.
      if (d?.id && d.private !== false) heard.delete(i);
      else if (d?.id !== row.id || !onAir(d, p.cross)) leave(i, row);
      // Breakdowns don't end the track. Only a measured run on Master counts.
      else if (d.level <= 0.02 || (p.master ?? 1) <= 0.0001)
        row.last = undefined;
    }
    for (let i = 0; i < p.count; i++) {
      const d = p.decks[i];
      if (!d?.id) continue;
      if (d.private !== false) {
        if (previous?.id === d.id) previous = undefined;
        continue;
      }
      if (
        !onAir(d, p.cross) ||
        !(d.level > 0.02) ||
        !((p.master ?? 1) > 0.0001)
      )
        continue;
      const row = heard.get(i);
      if (row) {
        if (row.last !== undefined && at - row.last <= 500)
          row.elapsed += at - row.last;
        row.last = at;
        row.credit.title = d.title;
        row.credit.artist = d.artist ?? "";
      } else {
        const bar = d.bpm >= 40 && d.bpm <= 300 ? 240000 / d.bpm : 2000;
        heard.set(i, {
          id: d.id,
          credit: { title: d.title, artist: d.artist ?? "" },
          elapsed: 0,
          mayCredit: guard?.(d.id),
          last: at,
          bar,
        });
      }
    }
    if (previous?.mayCredit && !previous.mayCredit()) previous = undefined;
    if (previous)
      for (const row of heard.values()) if (row.id === previous.id) return;
    return previous?.credit;
  };
}
