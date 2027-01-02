// Notices a back-to-back: this DJ and another one both had a deck running for
// a while in the same room. Only DJs who offer their contact count, both ways.
import type { Deck, Room } from "./desk-snapshot";
import { roomContacts, type Contact } from "./share-contacts.ts";

const enough = 60_000;
export class Together {
  private visit = "";
  private readonly first = new Map<string, number>();
  private readonly spans = new Map<string, number>();
  private readonly told = new Set<string>();

  /** The DJs who have just played long enough together with this one. */
  update(
    room: Room | undefined,
    decks: readonly Pick<Deck, "playing" | "owner">[],
    now: number,
  ): Contact[] {
    const visit = room?.online && room.group ? room.invite : "";
    if (visit !== this.visit) {
      this.visit = visit;
      for (const known of [this.first, this.spans, this.told]) known.clear();
    }
    if (!room || !visit) return [];
    for (const { playing, owner } of decks) {
      if (!playing || !owner) continue;
      const since = this.first.get(owner) ?? now;
      this.first.set(owner, since);
      this.spans.set(owner, now - since);
    }
    const played = (role: string) => (this.spans.get(role) ?? 0) >= enough;
    const me = room.group?.people.find((p) => p.role === room.role);
    if (!me?.contact || !played(room.role)) return [];
    const fresh = roomContacts(room).filter(
      ({ role, card }) => played(role) && !this.told.has(card),
    );
    for (const { card } of fresh) this.told.add(card);
    return fresh;
  }
  /** Selecta was out of reach. */
  again(card: string) {
    this.told.delete(card);
  }
}
