import { heldKey, type Activation, type Binding } from "./keyboard-bindings.ts";

export type Activate = (style: Activation) => void | (() => void);
/** The gesture belongs to the assignment that began it. Key repeat, a
 * modifier coming up first and a new binding must never produce extra taps. */
export class ShortcutPress {
  private key = "";
  private physical?: string;
  private finish?: () => void;
  down(
    b: Pick<Binding, "key" | "style">,
    activate: Activate,
    physical?: string,
  ) {
    if (this.key || !b.key || !b.style) return;
    this.key = b.key;
    this.physical = physical;
    const finish = activate(b.style);
    if (b.style === "hold" && finish) this.finish = finish;
  }
  up(e: Parameters<typeof heldKey>[1]) {
    if (
      !this.key ||
      !((this.physical && this.physical === e.code) || heldKey(this.key, e))
    )
      return false;
    this.cancel();
    return true;
  }
  cancel() {
    const finish = this.finish;
    this.key = "";
    this.finish = undefined;
    finish?.();
  }
}

/** Keyboard control shares the footer's live input. It can only release
 * a hold it began. Off cancels the native open ticket immediately. */
export class AudienceSwitch {
  private next = 0;
  private pending?: { live: boolean; sent: boolean };
  private set: (mode: number) => Promise<unknown>;
  private report: (error: unknown) => void;
  constructor(
    set: (mode: number) => Promise<unknown>,
    report: (error: unknown) => void,
  ) {
    this.set = set;
    this.report = report;
  }
  sync(live: boolean) {
    if (this.pending?.sent && this.pending.live === live)
      this.pending = undefined;
  }
  press(style: Activation, live: boolean, mode: number) {
    const on = this.pending?.live ?? live;
    if (on && style === "hold") return;
    const id = this.change(on ? 0 : mode);
    if (style === "hold")
      return () => {
        if (id === this.next) this.change(0);
      };
  }
  private change(value: number) {
    const id = ++this.next;
    const request = { live: value > 0, sent: false };
    this.pending = request;
    this.set(value).then(
      () => {
        request.sent = true;
        // IPC can complete out of order when a driver takes time to open.
        // A later on always wins over a stale release.
        if (value && id !== this.next && this.pending?.live === false)
          this.change(0);
      },
      (error) => {
        if (this.pending === request) {
          this.pending = undefined;
          this.report(error);
        }
      },
    );
    return id;
  }
}
