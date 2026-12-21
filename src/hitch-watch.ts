// Sample on the existing transport poll. Never log deck contents or labels.
export class HitchWatch {
  private previous?: number;
  private reported = -Infinity;
  private lastAlt = -Infinity;
  alt(at: number) {
    this.lastAlt = at;
  }
  sample(end: number, reply: number, watching: boolean) {
    const gap = end - (this.previous ?? end);
    this.previous = watching ? end : undefined;
    if (!watching || gap < 180 || end - this.reported < 10000) return;
    this.reported = end;
    const alt = this.lastAlt >= end - gap && this.lastAlt <= end;
    return `UI gap ${Math.round(gap)} ms, transport reply ${Math.round(reply)} ms${alt ? ", Alt during gap" : ""}`;
  }
}
