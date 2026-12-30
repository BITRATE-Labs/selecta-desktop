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

function audible(d: Deck, p: Packet) {
  return d.level > 0.02 && (p.master ?? 1) > 0.0001;
}

function barDuration(bpm: number) {
  return bpm >= 40 && bpm <= 300 ? 240000 / bpm : 2000;
}

function creditTime(row: Heard, d: Deck, at: number) {
  if (row.last !== undefined && at - row.last <= 500)
    row.elapsed += at - row.last;
  row.last = at;
  row.credit.title = d.title;
  row.credit.artist = d.artist ?? "";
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

  function retire(p: Packet) {
    for (const [i, row] of heard) {
      const d = i < p.count ? p.decks[i] : undefined;
      // A change in visibility can also replace a browser's local token.
      if (d?.id && d.private !== false) heard.delete(i);
      else if (d?.id !== row.id || !onAir(d, p.cross)) leave(i, row);
      // Breakdowns don't end the track. Only a measured run on Master counts.
      else if (!audible(d, p)) row.last = undefined;
    }
  }

  function listen(p: Packet, at: number) {
    for (let i = 0; i < p.count; i++) {
      const d = p.decks[i];
      if (!d?.id) continue;
      if (d.private !== false) {
        if (previous?.id === d.id) previous = undefined;
        continue;
      }
      if (!onAir(d, p.cross) || !audible(d, p)) continue;
      const row = heard.get(i);
      if (row) creditTime(row, d, at);
      else {
        heard.set(i, {
          id: d.id,
          credit: { title: d.title, artist: d.artist ?? "" },
          elapsed: 0,
          mayCredit: guard?.(d.id),
          last: at,
          bar: barDuration(d.bpm),
        });
      }
    }
  }

  return (p: Packet): LastTrack | undefined => {
    const at = p.at / 48;
    const live = p.count > 0 && p.review === undefined && Number.isFinite(at);
    if (!live || at < through || at - through > 15000) {
      heard.clear();
      previous = undefined;
    }
    through = at;
    if (!live) return;
    retire(p);
    listen(p, at);
    if (previous?.mayCredit && !previous.mayCredit()) previous = undefined;
    if (previous)
      for (const row of heard.values()) if (row.id === previous.id) return;
    return previous?.credit;
  };
}
