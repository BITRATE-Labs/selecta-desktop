import type { Deck, Loading, Side } from "./api";
import type { Targets } from "./navigation-hints";

type Stationary = {
  side: Side;
  id: string;
  rev: number;
  positions: number[];
  first_drop?: [number, number];
  pending?: number;
  share: boolean;
};
type Moving = { snap?: number; jumps?: number[]; hover?: number };

// Updated from desk snapshots, independent of the waveform paint rate. A
// changed track, manual cue, or real seek doesn't wait for a sample tick.
export class HintFeed {
  private fixed?: Stationary;
  private key = "";
  private sent?: string;
  private next = 0;
  private renew = 0;
  private busy = false;
  private hovered = false;

  configure(params: Stationary, room?: string, reconnects?: number) {
    const key = JSON.stringify([params, room, reconnects]);
    if (key === this.key) return;
    this.key = key;
    this.fixed = params;
    this.sent = undefined;
    this.hovered = false;
    this.next = 0;
  }

  sample(
    now: number,
    deck: Pick<Deck, "pos" | "playing" | "length">,
    hz: number,
    live: { targets: Targets; progress: Loading } | undefined,
    send: (hints: Stationary & { navigation?: Moving }) => Promise<unknown>,
  ) {
    if (!this.fixed || this.busy || (!live && this.sent === "")) return;
    let navigation: Moving | undefined;
    let key = "";
    let refresh = false;
    if (live) {
      const { progress, targets } = live;
      const side = this.fixed.side;
      const point = targets.hover?.get(side);
      const hover =
        point &&
        point.id === this.fixed.id &&
        point.rev === this.fixed.rev &&
        now - point.seen < 2000 &&
        point.at >= 0 &&
        point.at < deck.length
          ? Math.floor(point.at)
          : undefined;
      // Give the first hover a sample as soon as it appears, then
      // coalesce pointer travel with the normal four samples a second.
      if (now < this.next && (hover == null || this.hovered)) return;
      this.hovered = hover != null;
      this.next = now + 250;
      // Renew a stationary page at most once a second while the pointer
      // is still active. Both ends expire a missed pointer-leave.
      refresh = hover != null && now >= this.renew;
      const page = (frame: number) => Math.floor(frame / (hz / 4));
      if (!this.fixed.share) {
        // A second DJ may point at a deck, but only its supplier picks
        // cue landmarks. Send no moving guide or pad bank on their behalf.
        key = hover == null ? "" : "pointer:" + page(hover);
        if (hover != null || this.sent?.startsWith("pointer:"))
          navigation = { hover };
      } else {
        const at = targets.snap(side);
        const snap =
          at != null && at >= 0 && at < deck.length
            ? Math.floor(at)
            : undefined;
        const jumps = targets.jumps.get(side);
        key = JSON.stringify([
          page(deck.pos),
          deck.playing,
          snap == null ? null : page(snap),
          hover == null ? null : page(hover),
          jumps,
          progress.prepared,
          progress.pages,
          progress.pending_seek?.at,
          progress.pending_seek?.automatic,
        ]);
        navigation = { snap, jumps };
        if (hover != null) navigation.hover = hover;
      }
    } else if (now < this.next) return;
    if (this.sent === key && !refresh) return;
    const configured = this.key;
    this.busy = true;
    // A busy host can skip these optional hints. Never build a backlog.
    void send({ ...this.fixed, navigation })
      .then(() => {
        if (this.key === configured) {
          this.sent = key;
          this.renew = now + 1000;
        }
      })
      .catch(() => {
        this.next = now + 250;
      })
      .finally(() => {
        this.busy = false;
      });
  }
}
