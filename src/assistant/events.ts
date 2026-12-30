// Keep the most recent consequences, never an unbounded stream of transport
// ticks. No model call is scheduled by observing the desk.
export type Observation = {
  decks: { id?: string; master: boolean }[];
  room: string;
  auto: boolean;
  lists: Map<string, number>;
  settings: string;
};
export class Changes {
  last?: Observation;
  events: string[] = [];
  heard = new Set<string>();
  observe(next: Observation) {
    const last = this.last;
    this.last = next;
    const add = (event: string) => {
      if (last) this.events.push(event);
    };
    for (const [i, d] of next.decks.entries()) {
      const old = last?.decks[i];
      if (d.id !== old?.id) add(`Deck ${i + 1} ${d.id ? "loaded" : "ejected"}`);
      if (d.id && d.master && !this.heard.has(d.id)) {
        this.heard.add(d.id);
        if (this.heard.size > 500)
          this.heard.delete(this.heard.values().next().value!);
        add(`Deck ${i + 1} first reached master`);
      }
    }
    if (last?.room !== next.room) add("Room status changed to " + next.room);
    if (last?.auto !== next.auto) add("Auto Mix " + (next.auto ? "on" : "off"));
    if (last?.settings !== next.settings) add("Deck settings changed");
    if (last && last.lists !== next.lists) {
      let added = 0,
        removed = 0;
      for (const [key, n] of next.lists) {
        const delta = n - (last.lists.get(key) ?? 0);
        if (delta > 0) added += delta;
        else removed -= delta;
      }
      if (added) add(added + " playlist entries added");
      if (removed) add(removed + " playlist entries removed");
      if (last.lists.size !== next.lists.size)
        add("Playlist collection changed");
    }
    if (this.events.length > 20) this.events.splice(0, this.events.length - 20);
  }
  take() {
    return this.events.splice(0);
  }
}
