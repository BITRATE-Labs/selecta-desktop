import type { Side, Snapshot } from "./desk-snapshot.ts";
import { loadedPick } from "./smart-load.ts";

type Request = {
  side: 0 | 1;
  from: Side;
  deck: Side;
  before: number;
  invite?: string;
  controller?: Snapshot["controller"];
  id?: string;
  until: number;
};

export type SwapAnswer = (id?: string | null) => void;

function handOf(s: Snapshot, deck: Side) {
  const order = s.midi_layout;
  if (!order || !s.midi_sides || s.review || s.controller_aside) return;
  const l = order.left.includes(deck + 1);
  const r = order.right.includes(deck + 1);
  if (l !== r) return l ? 0 : 1;
}

function staleSwap(s: Snapshot, req: Request) {
  const { side, deck, from, id, before } = req;
  const d = s.view.board.decks[deck];
  return (
    s.midi_sides?.[side] !== from ||
    handOf(s, deck) !== side ||
    s.controller !== req.controller ||
    s.room?.invite !== req.invite ||
    performance.now() > req.until ||
    (id && d.rev !== before && d.length && d.id !== id)
  );
}

// Resolve a drop against the local controller, never room deck parity. The
// request can finish before or after the file address is resolved.
export class SmartSwap {
  private pending = new Map<number, Request>();
  begin(s: Snapshot, deck: Side, enabled: boolean): SwapAnswer | undefined {
    const side = handOf(s, deck);
    if (side == null || !s.midi_sides) return;
    this.pending.delete(side);
    const from = s.midi_sides[side];
    if (!enabled || from === deck) return;
    const req: Request = {
      deck,
      side,
      from,
      controller: s.controller,
      invite: s.room?.invite,
      before: (s.plan ?? s.view.board).decks[deck].rev,
      until: performance.now() + 30000,
    };
    this.pending.set(side, req);
    return (id) => {
      if (req !== this.pending.get(side)) return;
      if (id) req.id = id;
      else this.pending.delete(side);
    };
  }
  settle(
    s: Snapshot | undefined,
    enabled: boolean,
    follow: (edit: {
      action: "follow";
      side: number;
      deck: number;
      from: number;
    }) => void,
  ) {
    if (!s || !enabled || s.review || s.controller_aside) {
      this.pending.clear();
      return;
    }
    for (const [side, req] of this.pending) {
      const { deck, from, id, before } = req;
      const d = s.view.board.decks[deck];
      if (staleSwap(s, req)) {
        this.pending.delete(side);
        continue;
      }
      if (!id || !loadedPick({ id, before }, d)) continue;
      this.pending.delete(side);
      const active = s.view.board.decks[from];
      if (active?.holding || active?.jog?.touch) continue;
      follow({ action: "follow", side, deck: deck + 1, from: from + 1 });
    }
  }
}
