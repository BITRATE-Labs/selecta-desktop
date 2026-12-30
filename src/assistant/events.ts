// Keep the most recent consequences, never an unbounded stream of transport
// ticks. No model call is scheduled by observing the desk.
export type Observation = {
  decks: { id?: string; master: boolean }[];
  room: string;
  auto: boolean;
  lists: Map<string, number>;
  settings: string;
};

function listChanges(
  previous: Observation["lists"],
  next: Observation["lists"],
  events: string[],
) {
  let added = 0,
    removed = 0;
  for (const [key, n] of next) {
    const delta = n - (previous.get(key) ?? 0);
    if (delta > 0) added += delta;
    else removed -= delta;
  }
  for (const [key, n] of previous) if (!next.has(key)) removed += n;
  if (added)
    events.push(
      added === 1
        ? "1 playlist entry added"
        : added + " playlist entries added",
    );
  if (removed)
    events.push(
      removed === 1
        ? "1 playlist entry removed"
        : removed + " playlist entries removed",
    );
  if (previous.size !== next.size) events.push("Playlist collection changed");
}
export class Changes {
  last?: Observation;
  events: string[] = [];
  revision = 0;
  private recent: string[] = [];
  heard = new Set<string>();

  private observeDecks(last: Observation | undefined, next: Observation) {
    for (const [i, d] of next.decks.entries()) {
      const old = last?.decks[i];
      if (last && d.id !== old?.id)
        this.events.push(`Deck ${i + 1} ${d.id ? "loaded" : "ejected"}`);
      if (!d.id || !d.master || this.heard.has(d.id)) continue;
      this.heard.add(d.id);
      if (this.heard.size > 500)
        this.heard.delete(this.heard.values().next().value!);
      if (last) this.events.push(`Deck ${i + 1} first reached master`);
    }
  }
  observe(next: Observation) {
    const last = this.last;
    this.last = next;
    const count = this.events.length;
    this.observeDecks(last, next);
    if (!last) return;
    if (last.room !== next.room)
      this.events.push("Room status changed to " + next.room);
    if (last.auto !== next.auto)
      this.events.push("Auto Mix " + (next.auto ? "on" : "off"));
    if (last.settings !== next.settings)
      this.events.push("Deck settings changed");

    if (last.lists !== next.lists)
      listChanges(last.lists, next.lists, this.events);
    if (this.events.length > count) {
      this.revision += this.events.length - count;
      this.recent.push(...this.events.slice(count));
      this.recent = this.recent.slice(-20);
    }
    if (this.events.length > 20) this.events.splice(0, this.events.length - 20);
  }
  since(revision: number) {
    return this.recent.slice(
      Math.max(0, this.recent.length + revision - this.revision),
    );
  }
  take() {
    return this.events.splice(0);
  }
}
