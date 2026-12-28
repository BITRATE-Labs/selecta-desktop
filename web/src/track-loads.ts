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

/** A pause makes the desk return no track. A resume or import can arrive
 * while that reply is in flight, so remember to ask once more in that case. */
export function gridFiller(
  next: () => Promise<string | null>,
  measure: (id: string) => Promise<void>,
) {
  let filling = false;
  let recheck = false;
  return async () => {
    if (filling) {
      recheck = true;
      return;
    }
    filling = true;
    try {
      for (;;) {
        recheck = false;
        const id = await next();
        if (id) await measure(id);
        else if (!recheck) break;
      }
    } finally {
      filling = false;
    }
  };
}
