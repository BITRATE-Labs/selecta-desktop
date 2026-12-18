// Main-thread side of a listener: two WebSockets per connection attempt
// (controls and audio pages, as on the desktop) and the audio graph.
import workletUrl from "./worklet.ts?worker&url";
import { refusal, socketUrl } from "./relay";

export type DeckView = {
  title: string | null;
  artist: string | null;
  dj: string | null;
  playing: boolean;
  level: number;
};
export type RoomView = {
  phase: "connecting" | "joining" | "catching_up" | "live" | "ended";
  people: { name: string; leader: boolean }[];
  decks: DeckView[];
  buffer_ms: number;
  gaps: number;
  reconnects: number;
};
export type Status =
  | { kind: "starting" }
  | { kind: "connecting"; attempt: number }
  | { kind: "listening"; view: RoomView; peak: number }
  | { kind: "reconnecting"; reason: string }
  | { kind: "stopped"; message: string };

const ended: Record<string, string> = {
  update_app: "This room needs a newer Selecta. Reload the page to update.",
  update_room: "This room runs an older Selecta. Ask the host to update.",
  incompatible: "This room changed to a version this page can’t play.",
  expired: "This room has closed or its code has changed.",
  removed: "You were removed from this room.",
  full: "This room is full right now.",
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
  | { type: "endpoint"; endpoint: Uint8Array }
  | { type: "send"; lane: number; data: ArrayBuffer }
  | { type: "view"; view: Uint8Array; peak: number }
  | { type: "retry"; reason: Uint8Array }
  | { type: "ended"; reason: Uint8Array }
  | { type: "proofs"; proofs: Uint8Array; first: number; rate: number };
const utf8 = new TextDecoder();
const read = (b: Uint8Array) => utf8.decode(b);

let wasm: Promise<WebAssembly.Module> | undefined;

export class Listening {
  private sockets: WebSocket[] = [];
  private endpoint = "";
  private attempt = 0;
  private everLive = false;
  private retry?: number;
  private closed = false;
  readonly ctx = new AudioContext({
    sampleRate: 48000,
    latencyHint: "playback",
  });
  readonly gain = this.ctx.createGain();
  private node?: AudioWorkletNode;

  constructor(
    private code: string,
    private onStatus: (s: Status) => void,
    private onProofs?: (m: Proofs) => void,
  ) {
    this.gain.connect(this.ctx.destination);
  }

  async start() {
    this.onStatus({ kind: "starting" });
    wasm ??= WebAssembly.compileStreaming(
      fetch(import.meta.env.BASE_URL + "listener.wasm"),
    );
    const [module] = await Promise.all([
      wasm,
      this.ctx.audioWorklet.addModule(workletUrl),
    ]);
    await this.ctx.resume();
    this.node = new AudioWorkletNode(this.ctx, "selecta-listen", {
      numberOfInputs: 0,
      outputChannelCount: [2],
      processorOptions: {
        module,
        seed: crypto.getRandomValues(new Uint8Array(32)),
        code: new TextEncoder().encode(this.code),
        check: !!this.onProofs,
      },
    });
    this.node.connect(this.gain);
    this.node.port.onmessage = ({ data: m }) => this.message(m);
  }

  private message(m: FromWorklet) {
    if (m.type === "endpoint") {
      this.endpoint = read(m.endpoint);
      this.dial();
    } else if (m.type === "send") {
      const s = this.sockets[m.lane];
      if (s?.readyState === WebSocket.OPEN) s.send(m.data);
    } else if (m.type === "view") {
      const view = JSON.parse(read(m.view) || "null") as RoomView | null;
      if (view?.phase === "live") {
        this.everLive = true;
        this.attempt = 0;
      }
      if (view && this.sockets.length && !this.retry)
        this.onStatus(
          view.phase === "live" || this.everLive
            ? { kind: "listening", view, peak: m.peak }
            : { kind: "connecting", attempt: this.attempt },
        );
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
      this.stop(ended[exit] ?? reason);
    } else if (m.type === "proofs") {
      this.onProofs?.({ ...m, proofs: JSON.parse(read(m.proofs)) });
    }
  }

  private dial() {
    if (this.closed) return;
    this.retry = undefined;
    this.attempt++;
    this.onStatus({ kind: "connecting", attempt: this.attempt });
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
        if (this.sockets[lane] !== ws) return;
        const refused = refusal(e.code);
        if (refused) return this.stop(refused);
        // Never reached the room before: say so instead of spinning forever.
        if (!this.everLive && !opened[lane] && this.attempt >= 3)
          return this.stop(
            "Can’t reach this room. Check the code and your connection.",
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

  private fail(reason: string) {
    if (this.closed || this.retry) return;
    this.drop();
    this.onStatus({ kind: "reconnecting", reason });
    const wait = Math.min(8000, 800 * 2 ** Math.min(this.attempt, 4));
    this.retry = window.setTimeout(() => this.dial(), wait);
  }

  stop(message = "Stopped") {
    this.closed = true;
    clearTimeout(this.retry);
    this.drop();
    this.node?.disconnect();
    void this.ctx.close();
    this.onStatus({ kind: "stopped", message });
  }
}
