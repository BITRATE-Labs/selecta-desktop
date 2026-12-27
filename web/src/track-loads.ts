/** Deck and sample loads need the same audio. Grid detection can use the
 * analysis from that decode instead of opening another copy of the file. */
export class TrackLoads {
  private pending = new Map<string, Promise<unknown>>();
  private load: (id: string) => Promise<unknown>;
  constructor(load: (id: string) => Promise<unknown>) {
    this.load = load;
  }

  request(id: string) {
    if (!this.pending.has(id)) void this.prepare(id).catch(() => {});
  }

  prepare(id: string) {
    const pending = this.pending.get(id);
    if (pending) return pending;
    const load = this.load(id).finally(() => this.pending.delete(id));
    this.pending.set(id, load);
    return load;
  }

  measure(id: string, measure: (id: string) => Promise<unknown>) {
    return this.pending.get(id) ?? measure(id);
  }
}
