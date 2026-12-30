import type { Deck, RoomCard } from "./api";

export type HistoryCredit = Pick<
  RoomCard,
  "title" | "artist" | "key" | "frames" | "masked"
> & {
  dj?: string;
  bpm?: number;
  // A durable playlist reference can differ from an engine's short-lived ID.
  reference?: string;
};
export type SessionTracks = {
  ids: string[];
  details?: Record<number, HistoryCredit>;
};
export type LoadLog = SessionTracks & {
  key: string;
  started: number;
  takes: string[];
};

type LoadedDeck = Pick<Deck, "id" | "rev" | "length" | "playing" | "starts">;
type Observation = {
  id: string;
  rev: number;
  parkedAt?: number;
  row?: number;
  awaiting?: boolean;
};

// A room supplies decks, not the session boundary. Only finishing a session
// should retire its list. File revisions still distinguish intentional reloads.
export class SessionLoads {
  private previous: (Observation | undefined)[] = [];
  private context?: string;
  private finished?: string;
  current?: LoadLog;
  // Opening History before the first load must keep the same selection.
  // Only a real load creates a persisted session.
  private pendingKey?: string;
  get currentKey() {
    return (
      this.current?.key ??
      (this.pendingKey ??= "session:" + crypto.randomUUID())
    );
  }
  reset() {
    this.pendingKey = undefined;
    this.current = undefined;
    this.finished = undefined;
    this.previous = [];
    this.context = undefined;
  }
  // A paused track from the finished set belongs to the next session
  // only if it plays again or the DJ loads it again.
  finish(decks: readonly LoadedDeck[], key?: string) {
    this.reset();
    this.finished = key;
    this.previous = decks.map((d) =>
      d.playing || !d.length || !d.id
        ? undefined
        : { id: d.id, rev: d.rev, parkedAt: d.starts },
    );
  }
  observe(
    decks: readonly LoadedDeck[],
    context: string,
    take?: string,
    credit?: (index: number) => HistoryCredit | undefined,
  ) {
    const changing = this.context !== undefined && context !== this.context;
    this.context = context;
    let next = this.current;
    for (const [index, deck] of decks.entries()) {
      const was = this.previous[index];
      if (!deck.length || !deck.id) {
        if (was) this.previous[index] = undefined;
        continue;
      }
      const same =
        was?.id === deck.id &&
        (was.rev === deck.rev || changing) &&
        (was.parkedAt === undefined ||
          (!deck.playing && was.parkedAt === deck.starts));
      if (same) {
        was.rev = deck.rev;
        if (!was.awaiting || was.row === undefined) continue;
      }
      const detail = credit?.(index);
      // A peer's metadata may arrive one picture after its deck.
      if (same && !detail) continue;
      if (!next)
        next = {
          key: this.currentKey,
          started: Date.now(),
          ids: [],
          takes: [],
        };
      if (next === this.current)
        next = { ...next, ids: next.ids.slice(), details: { ...next.details } };
      const row = same && was.row !== undefined ? was.row : next.ids.length;
      const observation = {
        id: deck.id,
        rev: deck.rev,
        row,
        awaiting: context !== "solo" && !detail,
      };
      this.previous[index] = observation;
      next.ids[row] = detail?.masked
        ? "masked:" + crypto.randomUUID()
        : detail?.reference || deck.id;
      if (detail)
        (next.details ??= {})[row] = detail.masked
          ? {
              title: "Private track",
              artist: "",
              key: "",
              frames: 0,
              masked: true,
              dj: detail.dj,
            }
          : detail;
    }
    this.previous.length = decks.length;
    if (take && next && this.finished !== take && !next.takes.includes(take))
      next = { ...next, takes: [...next.takes, take] };
    if (take !== this.finished) this.finished = undefined;
    if (next === this.current) return;
    this.current = next;
    return next;
  }
}
