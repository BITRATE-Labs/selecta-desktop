import type { Deck, Side } from "./api";
import { playlistPositions } from "./playlist-additions.ts";

type Row = { id: string; listRow?: { row: string; index: number } };
/** A row of a list in its own order that a controller sends to a deck. */
export type Taken = { pane: number; rows: Row[]; at: number };
type Load = Taken & {
  side: Side;
  before: number;
  /** The file, once known. It can differ from the id of its row. */
  id?: string;
  /** When to give up on a deck that never answers. */
  until: number;
};

/** The file of a row that was found on this computer after the press. */
type File = (id: string) => string;
const same: File = (id) => id;

// Where each row was when the list was loaded from. A track in it twice counts
// by position. Nothing if the list is the same.
function before(old: Row[], rows: Row[], file: File) {
  if (old === rows) return;
  if (old[0]?.listRow && rows[0]?.listRow) {
    const then = new Map(old.map((t, i) => [t.listRow?.row, i]));
    return rows.map((t) => then.get(t.listRow?.row) ?? -1);
  }
  return playlistPositions(
    old.map((t) => file(t.id)),
    rows,
  );
}
/** The row after the loaded one in the list as it is now, or -1. */
export function rowAfter({ rows: old, at }: Taken, rows: Row[], file = same) {
  const was = before(old, rows, file);
  const own = was ? was.indexOf(at) : at;
  if (own >= 0) return own + 1 < rows.length ? own + 1 : -1;
  // The loaded row is gone. The one that followed it is next.
  let next = -1;
  was?.forEach((n, i) => {
    if (n > at && (next < 0 || n < was[next])) next = i;
  });
  return next;
}

/** Controller loads on their way to a deck. The selection moves on only when
 *  the deck has the track, so a second Load before that counts ahead here. */
export function loadQueue() {
  const pressed = new Map<Side, Taken>();
  let loads: Load[] = [];
  const done = (t: Taken) => {
    const passed = (l: Taken) => l.pane === t.pane && l.at <= t.at;
    loads = loads.filter((l) => !passed(l));
    for (const [side, l] of pressed) if (passed(l)) pressed.delete(side);
  };
  return {
    /** The row this press takes: the selected one, or the first after it that
     *  is not on its way to another deck. */
    press(side: Side, pane: number, rows: Row[], cursor: number, file = same) {
      const away = new Set<number>();
      let again = -1;
      for (const l of loads) {
        if (l.pane !== pane) continue;
        const was = before(l.rows, rows, file);
        const own = was ? was.indexOf(l.at) : l.at;
        if (l.side === side) again = own;
        away.add(own);
      }
      let at = again < 0 ? cursor : again;
      // The last row stays.
      while (again < 0 && away.has(at) && at + 1 < rows.length) at++;
      pressed.set(side, { pane, rows, at });
      return at;
    },
    /** A press that is not for a list in its own order. */
    skip(side: Side) {
      pressed.delete(side);
    },
    /** The desk was asked for it. Until then it may wait for the DJ. */
    sent(side: Side, before: number): Load | undefined {
      const taken = pressed.get(side);
      if (!taken) return;
      pressed.delete(side);
      const load = { ...taken, side, before, until: Infinity };
      loads.push(load);
      return load;
    },
    /** The desk took the request, or refused it if there is no file. */
    answered(load: Load, id: string | undefined, now = performance.now()) {
      if (!id) loads = loads.filter((l) => l !== load);
      load.id = id;
      load.until = now + 12000;
    },
    /** The DJ chose a row, list or order. */
    moved(pane: number) {
      loads = loads.filter((l) => l.pane !== pane);
      for (const [side, t] of pressed)
        if (t.pane === pane) pressed.delete(side);
    },
    clear() {
      loads = [];
      pressed.clear();
    },
    /** The loads whose deck now has the track, the furthest of each list. */
    settle(
      decks: Pick<Deck, "id" | "length" | "rev">[],
      failed: (side: Side) => boolean,
      now = performance.now(),
    ) {
      const landed: Taken[] = [];
      for (const l of loads.toSorted((a, b) => b.at - a.at)) {
        if (!l.id || !loads.includes(l)) continue;
        const deck = decks[l.side];
        const taken = deck.rev > l.before;
        if (taken ? deck.id !== l.id || failed(l.side) : now > l.until)
          loads = loads.filter((x) => x !== l);
        else if (taken && deck.length > 0) {
          landed.push(l);
          done(l);
        }
      }
      return landed;
    },
  };
}
export const controllerLoads = loadQueue();
