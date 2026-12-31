// Main-thread side of a listener: two WebSockets per connection attempt
// (controls and audio pages, as on the desktop) and the audio graph.
import { asker } from "./asker";
import workletUrl from "./worklet.ts?worker&url";
import { refusal, socketUrl } from "./relay";
import type { DeckTarget, RoomRead } from "../../src/shell-rules";
import type { Head } from "../../src/transport-view";

// The desktop's transport head, so the page follows it the same way
// (src/transport-view.ts), and what the room says about the track.
export type DeckView = Head & {
  length: number;
  // The track `title` belongs to: the next one can be named before it loads.
  card: string | null;
  title: string | null;
  artist: string | null;
  dj: string | null;
  playing: boolean;
  level: number;
};
export type RoomView = {
  phase: "connecting" | "joining" | "catching_up" | "live" | "ended";
  // DJs in the room, not listeners.
  people: { name: string; leader: boolean }[];
  pointers?: {
    role: string;
    name: string;
    target: number;
    x: number;
    y: number;
    click: boolean;
  }[];
  decks: DeckView[];
  frame: number;
  master: number;
  buffer_ms: number;
  gaps: number;
  reconnects: number;
  notice: string;
  notices: number;
  role: string;
  group: NonNullable<RoomRead>["group"];
};
// Why listening stopped. Every one of them offers a way back.
export type Stop = "ended" | "full" | "missing" | "outdated" | "error";
export type Status =
  | { kind: "starting" }
  | { kind: "connecting"; attempt: number; renaming: boolean }
  | { kind: "listening"; view: RoomView; peak: number }
  | { kind: "reconnecting"; reason: string }
  | { kind: "stopped"; stop: Stop; message: string };

const ended: Record<string, [Stop, string]> = {
  update_app: ["outdated", "This page is out of date. Reload to update."],
  update_room: [
    "outdated",
    "This room runs an older Selecta. The host needs to update.",
  ],
  incompatible: [
    "outdated",
    "This room changed to a version this page can’t play.",
  ],
  expired: ["ended", "The room ended or moved to a new host."],
  removed: ["ended", "The host removed you from this room."],
  full: ["full", "This room is full right now. Try again in a minute."],
};
const refused: Record<string, [Stop, string]> = {
  missing: [
    "missing",
    "This room isn’t open. Check the code, or it has ended.",
  ],
  full: ["full", "This room is full right now. Try again in a minute."],
  outdated: ["outdated", "This page is out of date. Reload to update."],
  invalid: ["error", "The room relay didn’t accept this page."],
};

export function unsupported(): string | null {
  if (!window.isSecureContext) return "Open this page over HTTPS to listen.";
  if (!("AudioWorkletNode" in window) || !("WebAssembly" in window))
    return "This browser can’t play rooms. Try a current Chrome, Edge or Firefox.";
  return null;
}

type Proofs = { proofs: unknown[]; first: number; rate: number };
// The worklet sends text as UTF-8 bytes; it has no TextDecoder.
type FromWorklet =
  | { type: "endpoint"; endpoint: Uint8Array; moved?: boolean }
  | { type: "send"; lane: number; data: ArrayBuffer }
  | { type: "view"; view: Uint8Array; peak: number }
  | { type: "retry"; reason: Uint8Array }
  | { type: "ended"; reason: Uint8Array }
  | { type: "acted"; reason: Uint8Array | null }
  | { type: "picture"; id: Uint8Array; data: Uint8Array<ArrayBuffer> }
  | { type: "silence"; from: number; to: number }
  | { type: "quiet"; at: number }
  | { type: "promotion"; ticket: Uint8Array }
  | { type: "proofs"; proofs: Uint8Array; first: number; rate: number };
const utf8 = new TextDecoder();
const read = (b: Uint8Array) => utf8.decode(b);
const bytes = (s: string) => new TextEncoder().encode(s);

let wasm: Promise<WebAssembly.Module> | undefined;
/** The listener module, compiled once per page. */
export const listenerModule = () =>
  (wasm ??= WebAssembly.compileStreaming(
    fetch(import.meta.env.BASE_URL + "listener.wasm"),
  ));

export type Options = {
  name?: string;
  // web/check-audio.mjs and web/check-relay.mjs collect mixer digests.
  proofs?: (m: Proofs) => void;
  // Silent stretches of output, in AudioContext seconds, and when the
  // output last fell silent.
  silence?: (from: number, to: number) => void;
  quiet?: (at: number) => void;
  replayAll?: boolean;
  // The answer to react() or request(): null, or why it failed.
  acted?: (problem: string | null) => void;
};

export class Listening {
  private sockets: WebSocket[] = [];
  private endpoint = "";
  private attempt = 0;
  private everLive = false;
  private renaming = false;
  private retry?: number;
  private closed = false;
  private handing?: (ticket: string) => void;
  private pictures = new Map<string, (data: Uint8Array) => void>();
  readonly ctx = new AudioContext({
    sampleRate: 48000,
    latencyHint: "playback",
  });
  readonly gain = this.ctx.createGain();
  private node?: AudioWorkletNode;

  constructor(
    private code: string,
    private onStatus: (s: Status) => void,
    private options: Options = {},
  ) {
    this.gain.connect(this.ctx.destination);
  }

  async start() {
    this.onStatus({ kind: "starting" });
    const [module] = await Promise.all([
      listenerModule(),
      this.ctx.audioWorklet.addModule(workletUrl),
    ]);
    if (this.closed) return;
    void this.ctx.resume().catch(() => {
      /* A gesture can unlock playback. */
    });
    this.node = new AudioWorkletNode(this.ctx, "selecta-listen", {
      numberOfInputs: 0,
      outputChannelCount: [2],
      processorOptions: {
        module,
        seed: crypto.getRandomValues(new Uint8Array(32)),
        asker: asker(),
        code: bytes(this.code),
        name: bytes(this.options.name ?? ""),
        check: !!this.options.silence,
        replayAll: !!this.options.replayAll,
      },
    });
    this.node.connect(this.gain);
    this.node.port.onmessage = ({ data: m }) => this.message(m);
  }

  private showView(m: Extract<FromWorklet, { type: "view" }>) {
    const view = JSON.parse(read(m.view) || "null") as RoomView | null;
    if (view?.phase === "live") {
      this.everLive = true;
      this.renaming = false;
      this.attempt = 0;
    }
    if (view && this.sockets.length && !this.retry)
      this.onStatus(
        view.phase === "live"
          ? { kind: "listening", view, peak: m.peak }
          : {
              kind: "connecting",
              attempt: this.attempt,
              renaming: this.renaming,
            },
      );
  }

  private message(m: FromWorklet) {
    if (m.type === "endpoint") {
      this.endpoint = read(m.endpoint);
      if (!m.moved) this.dial();
    } else if (m.type === "send") {
      const s = this.sockets[m.lane];
      if (s?.readyState === WebSocket.OPEN) s.send(m.data);
    } else if (m.type === "view") {
      this.showView(m);
    } else if (m.type === "retry") {
      this.fail(read(m.reason));
    } else if (m.type === "ended") {
      // A room exit arrives as a JSON string such as "update_app".
      const reason = read(m.reason);
      let exit = "";
      try {
        exit = JSON.parse(reason);
      } catch {
        /* a plain message, such as an invalid code */
      }
      const [stop, text] = ended[exit] ?? ["error", reason];
      this.stop(
        stop,
        exit === "expired" && this.everLive ? "The room has ended." : text,
      );
    } else if (m.type === "acted") {
      this.options.acted?.(m.reason && read(m.reason));
    } else if (m.type === "picture") {
      const id = read(m.id);
      this.pictures.get(id)?.(m.data);
      this.pictures.delete(id);
    } else if (m.type === "silence") {
      this.options.silence?.(m.from, m.to);
    } else if (m.type === "quiet") {
      this.options.quiet?.(m.at);
    } else if (m.type === "promotion") {
      this.handing?.(read(m.ticket));
    } else if (m.type === "proofs") {
      this.options.proofs?.({ ...m, proofs: JSON.parse(read(m.proofs)) });
    }
  }

  private dial() {
    if (this.closed) return;
    this.retry = undefined;
    this.attempt++;
    this.onStatus({
      kind: "connecting",
      attempt: this.attempt,
      renaming: this.renaming,
    });
    this.node!.port.postMessage({ type: "restart" });
    const opened = [false, false];
    this.sockets = [0, 1].map((lane) => {
      const ws = new WebSocket(socketUrl(this.endpoint));
      ws.binaryType = "arraybuffer";
      ws.onopen = () => (opened[lane] = true);
      ws.onmessage = (e) =>
        this.node!.port.postMessage({ type: "packet", lane, data: e.data }, [
          e.data,
        ]);
      ws.onclose = (e) => {
        if (this.sockets[lane] !== ws || this.handing) return;
        const why = refusal(e.code);
        // A room that was playing is away while it moves to a new code or its
        // host reconnects. A page that missed a new code can lose the room.
        if (why === "missing" && this.everLive)
          return this.attempt < 4
            ? this.fail("Connection lost")
            : this.stop(
                "ended",
                this.code.includes("/")
                  ? "The room has ended."
                  : "The room ended or its code changed. Ask the host for a new code.",
              );
        if (why) return this.stop(...refused[why]);
        // Never reached the room before: say so instead of spinning forever.
        if (!this.everLive && !opened[lane] && this.attempt >= 3)
          return this.stop(
            "error",
            "Can’t reach the room relay. Check your connection and try again.",
          );
        this.fail("Connection lost");
      };
      return ws;
    });
  }

  private drop() {
    this.node?.port.postMessage({ type: "pause" });
    const old = this.sockets;
    this.sockets = [];
    old.forEach((s) => s.close());
  }

  /** Drop both sockets as a network failure would. */
  interrupt() {
    this.fail("Interrupted");
  }

  /**
   * The room fixes a name at join, so rejoin straight away as the same
   * listener with this name. The gap is one normal rejoin.
   */
  rename(name: string) {
    if (this.closed) return;
    this.node?.port.postMessage({ type: "rename", name: bytes(name) });
    this.renaming = true;
    clearTimeout(this.retry);
    this.drop();
    this.dial();
  }

  /**
   * The host accepted this listener. The worklet stops answering the room
   * and plays out what it has; the ticket joins the desk in its place
   * (`promote.ts`). The clock closes these sockets when the desk arrives.
   */
  handOver(): Promise<string> {
    return new Promise((ok) => {
      this.handing = ok;
      clearTimeout(this.retry);
      this.node?.port.postMessage({ type: "promote" });
    });
  }

  react(kind: string, deck?: DeckTarget) {
    this.node?.port.postMessage({
      type: "react",
      kind: bytes(deck ? JSON.stringify({ kind, deck }) : kind),
    });
  }

  request() {
    this.node?.port.postMessage({ type: "request" });
  }

  /** A track's overview, four bytes a bin; empty if the room has none yet. */
  picture(id: string) {
    return new Promise<Uint8Array>((ok) => {
      this.pictures.set(id, ok);
      this.node?.port.postMessage({ type: "picture", id: bytes(id) });
    });
  }

  private fail(reason: string) {
    if (this.closed || this.retry) return;
    this.drop();
    this.onStatus({ kind: "reconnecting", reason });
    const wait = Math.min(8000, 800 * 2 ** Math.min(this.attempt, 4));
    this.retry = window.setTimeout(() => this.dial(), wait);
  }

  stop(stop: Stop = "ended", message = "Stopped") {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.retry);
    this.drop();
    this.node?.disconnect();
    void this.ctx.close();
    this.onStatus({ kind: "stopped", stop, message });
  }
}
