import type { Turn } from "../../src/jog-tuning";
import type { Gesture } from "./midi-controls";
import type { DeckLayout, DeckRouting, Snapshot } from "../../src/api";
import type { OrderChange } from "../../src/controller-decks";
export type Handoff = {
  release: number;
  pickup: number;
  moved: number;
  samplerStrip?: number;
};
type RouteStore = {
  read: (key: string) => Promise<DeckLayout | undefined>;
  write: (key: string, layout: DeckLayout | undefined) => Promise<void>;
};
export type Request =
  | { op: "detect"; name: string }
  | { op: "connect"; name: string; layout?: DeckLayout }
  | { op: "route"; edit: OrderChange }
  | { op: "input"; bytes: number[]; now: number; measure?: Turn }
  | { op: "feedback"; panel: unknown }
  | { op: "disconnect" };
export type Response = {
  model?: string;
  gesture?: Gesture;
  turn?: Turn;
  channels?: Snapshot["midi_channels"];
  routing?: DeckRouting;
  handoff?: Handoff;
  sampler?: boolean;
  messages: number[][];
};
type Pair = { input: MIDIInput; output?: MIDIOutput; model: string };
const routeKey = (pair: Pair) =>
  "controller-decks:" + pair.model + ":" + pair.input.id;
export class MidiPorts {
  private access?: MIDIAccess;
  private active?: Pair;
  private wanted?: { input: string; output?: string };
  private pending?: Pair;
  private syncPositions = false;
  private decode: (req: Request) => Response;
  private accept: (g: Gesture) => void;
  private release: () => void;
  private changed: () => void;
  private handoff?: (h: Handoff) => void;
  private storage?: RouteStore;
  channels?: Snapshot["midi_channels"];
  routing?: DeckRouting;
  sampler = false;
  error = "";
  constructor(
    decode: (req: Request) => Response,
    accept: (g: Gesture) => void,
    release: () => void,
    changed: () => void,
    handoff?: (h: Handoff) => void,
    storage?: RouteStore,
  ) {
    this.decode = decode;
    this.accept = accept;
    this.release = release;
    this.changed = changed;
    this.handoff = handoff;
    this.storage = storage;
  }
  get connected() {
    return this.active;
  }
  get waiting() {
    return !!this.wanted && !this.active;
  }
  get enabled() {
    return !!this.access;
  }
  choices(): Pair[] {
    if (!this.access) return [];
    const model = (p: MIDIPort) =>
      this.decode({ op: "detect", name: p.name ?? "" }).model;
    const outputs = [...this.access.outputs.values()].filter(
      (p) => p.state === "connected",
    );
    const pairs: Pair[] = [];
    for (const input of this.access.inputs.values()) {
      if (input.state !== "connected") continue;
      const id = model(input);
      if (!id) continue;
      const matching = outputs.filter((o) => model(o) === id);
      if (!matching.length) pairs.push({ input, model: id });
      else
        for (const output of matching) pairs.push({ input, output, model: id });
    }
    return pairs;
  }
  async enable(access: MIDIAccess, syncPositions = false) {
    this.stop();
    this.error = "";
    this.access = access;
    this.syncPositions = syncPositions && access.sysexEnabled;
    access.onstatechange = () => {
      void this.sync();
    };
    await this.sync();
  }
  private async sync() {
    if (!this.access) return;
    const current = this.active ?? this.pending;
    if (current) {
      // Some browsers announce the input endpoint before its output.
      if (
        this.active &&
        !current.output &&
        current.input.state === "connected"
      ) {
        const pairs = this.choices().filter((p) => p.model === current.model);
        if (
          pairs.length === 1 &&
          pairs[0].output &&
          pairs[0].input === current.input
        )
          await this.connect(pairs[0]);
        return;
      }
      if (
        current.input.state === "connected" &&
        current.output?.state !== "disconnected"
      )
        return;
      this.close();
    }
    const list = this.choices();
    const choice = this.wanted
      ? list.find(
          (p) =>
            p.input.id === this.wanted?.input &&
            p.output?.id === this.wanted.output,
        )
      : list.length === 1
        ? list[0]
        : undefined;
    if (choice) await this.connect(choice);
    else this.changed();
  }
  async connect(pair: Pair) {
    this.close();
    this.error = "";
    this.wanted = { input: pair.input.id, output: pair.output?.id };
    this.pending = pair;
    this.changed();
    try {
      const [, , layout] = await Promise.all([
        pair.input.open(),
        pair.output?.open(),
        this.storage?.read(routeKey(pair)).catch(() => undefined),
      ]);
      if (this.pending !== pair) return;
      this.pending = undefined;
      this.active = pair;
      const name = pair.input.name ?? "";
      let result: Response;
      try {
        result = this.decode({ op: "connect", name, layout });
      } catch (e) {
        if (!layout) throw e;
        result = this.decode({ op: "connect", name });
        this.error =
          "The saved deck order was invalid. Using controller defaults.";
      }
      if (!result.model) throw Error("Unsupported controller");
      this.routing = result.routing;
      this.channels = result.channels;
      pair.input.onmidimessage = (e) => {
        if (this.active !== pair || e.data?.length !== 3 || e.data[0] >= 240)
          return;
        try {
          const result = this.decode({
            op: "input",
            bytes: Array.from(e.data),
            now: e.timeStamp,
          });
          this.updateRouting(result);
          if (result.gesture) this.accept(result.gesture);
          this.write(result);
        } catch {
          this.fail();
        }
      };
      this.write(result);
    } catch {
      if (this.pending === pair || this.active === pair) this.fail();
    }
    this.changed();
  }
  private updateRouting(result: Response) {
    const switching =
      result.sampler !== undefined && result.sampler !== this.sampler;
    if (result.routing) {
      this.routing = result.routing;
      this.channels = result.channels;
    }
    if (switching) {
      this.sampler = !!result.sampler;
      this.handoff?.({
        ...(result.handoff ?? { release: 0, pickup: 0, moved: 0 }),
        samplerStrip: this.routing?.slots[3] ?? 3,
      });
    } else if (result.handoff) this.handoff?.(result.handoff);
    if (result.routing || switching) this.changed();
  }
  async change(edit: OrderChange, input = this.active?.input) {
    const pair = this.active;
    if (!pair || input !== pair.input)
      throw Error("Select a connected controller.");
    const result = this.decode({ op: "route", edit });
    if (!result.routing)
      throw Error("This controller has no deck assignments.");
    this.error = "";
    this.updateRouting(result);
    if (edit.action === "reset" || edit.action === "assign") {
      try {
        await this.storage?.write(
          routeKey(pair),
          edit.action === "reset" ? undefined : result.routing.layout,
        );
      } catch {
        throw Error(
          "Assignments applied. This browser could not save them for next time.",
        );
      }
    }
  }
  feedback(panel: unknown) {
    if (!this.active?.output) return;
    try {
      this.write(this.decode({ op: "feedback", panel }));
    } catch {
      this.fail();
    }
  }
  private write(result: Response) {
    const output = this.active?.output;
    if (!output || output.state === "disconnected") return;
    for (const message of result.messages)
      if (message[0] !== 240 || this.syncPositions) output.send(message);
  }
  private fail() {
    this.error = "Controller unavailable. Close other DJ apps and reconnect.";
    this.stop();
  }
  private close() {
    const pair = this.active ?? this.pending;
    if (!pair) return;
    this.pending = undefined;
    pair.input.onmidimessage = null;
    if (this.active) {
      this.release();
      try {
        this.write(this.decode({ op: "disconnect" }));
      } catch {
        /* The cable may already be out. */
      }
    }
    this.active = undefined;
    this.routing = undefined;
    this.sampler = false;
    this.channels = undefined;
    void pair.input.close().catch(() => {});
    void pair.output?.close().catch(() => {});
  }
  stop() {
    if (this.access) this.access.onstatechange = null;
    this.access = undefined;
    this.wanted = undefined;
    this.close();
    this.changed();
  }
}
