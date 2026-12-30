import { DEFAULT_DMX, parseDmx, supportsDmx, type DmxState } from "./dmx.ts";
import { parseLayout } from "./stage-layout.ts";
import type { VisualScene } from "./visual-show.ts";

type Send = (values: DmxState | null) => Promise<unknown>;
type Snapshot = { values: DmxState; error?: string };
const leaseMs = 3000;

export function hasLighting(layout?: VisualScene) {
  if (!layout) return false;
  try {
    return supportsDmx(parseLayout(layout));
  } catch {
    return false;
  }
}

/** A single sender owns the feed, independent of which panel is open.
 * Slider events within one video frame need only one write. Never queue
 * a trail of intermediate positions behind a slow desk response. */
export class LightingSession {
  private snapshot: Snapshot = { values: { ...DEFAULT_DMX } };
  private observers = new Set<() => void>();
  private sending = false;
  private pending?: DmxState | null;
  private deadline = 0;
  private refresh?: ReturnType<typeof setInterval>;
  private edit?: ReturnType<typeof setTimeout>;
  private deliver: Send;

  constructor(deliver: Send) {
    this.deliver = deliver;
  }
  read = () => this.snapshot;
  active = () => this.snapshot.values.enabled;
  subscribe = (fn: () => void) => {
    this.observers.add(fn);
    return () => {
      this.observers.delete(fn);
    };
  };
  private change(values: DmxState, error?: string) {
    this.snapshot = { values, error };
    this.observers.forEach((fn) => fn());
  }
  adjust(patch: Partial<Omit<DmxState, "enabled">>) {
    const enabled = this.active();
    const next = { ...this.snapshot.values, ...patch, enabled };
    if (next.overrides === undefined) delete next.overrides;
    this.change(parseDmx(next));
    if (enabled && !this.edit)
      this.edit = setTimeout(() => {
        this.edit = undefined;
        this.publish();
      }, 33);
  }
  recall(look: DmxState) {
    this.adjust({ ...look, overrides: look.overrides });
  }
  start() {
    if (this.active()) return;
    this.deadline = Date.now() + leaseMs;
    this.change({ ...this.snapshot.values, enabled: true });
    this.refresh = setInterval(() => this.publish(), 1000);
    this.publish();
  }
  private clear() {
    clearTimeout(this.edit);
    clearInterval(this.refresh);
    this.edit = this.refresh = undefined;
  }
  stop = () => this.disarm();
  private disarm(error?: string) {
    if (!this.active()) return;
    this.clear();
    this.change({ ...this.snapshot.values, enabled: false }, error);
    this.publish();
  }
  private publish() {
    if (this.active() && Date.now() >= this.deadline) {
      this.disarm("DMX timed out. Choose Send DMX to resume.");
      return;
    }
    this.pending = this.active() ? this.snapshot.values : null;
    if (!this.sending) void this.flush();
  }
  private async flush() {
    this.sending = true;
    while (this.pending !== undefined) {
      const state = this.pending;
      this.pending = undefined;
      if (state) this.deadline = Date.now() + leaseMs;
      try {
        await this.deliver(state);
        if (this.active() && Date.now() >= this.deadline)
          this.disarm("DMX timed out. Choose Send DMX to resume.");
      } catch {
        this.clear();
        this.change(
          { ...this.snapshot.values, enabled: false },
          "DMX lost its connection. Check the Orbit output before sending again.",
        );
        // Try once to revoke. The desktop also expires unrefreshed output.
        this.pending = state ? null : undefined;
      }
    }
    this.sending = false;
  }
}

type Look = { name: string; values: DmxState };
const key = "selecta-lighting-looks-v1";
export function readLooks(storage: Pick<Storage, "getItem">): Look[] {
  const data: unknown = JSON.parse(storage.getItem(key) ?? "[]");
  if (!Array.isArray(data)) throw Error("Could not read the lighting looks.");
  return data.map(({ name, values }) => {
    if (typeof name !== "string" || !name.trim() || name.length > 48)
      throw Error("Invalid lighting look name.");
    return { name, values: { ...parseDmx(values), enabled: false } };
  });
}
export function saveLooks(storage: Pick<Storage, "setItem">, looks: Look[]) {
  storage.setItem(
    key,
    JSON.stringify(
      looks.map(({ name, values }) => ({
        name,
        values: { ...values, enabled: false },
      })),
    ),
  );
}
