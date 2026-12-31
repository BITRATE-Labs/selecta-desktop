// Runs the room listener and the mixer on the audio thread. Packets come
// from the page's WebSockets; sealed replies go back the same way.
import { Ear, type Outcome } from "./ear";

declare const currentTime: number;
declare const currentFrame: number;
declare const sampleRate: number;
declare function registerProcessor(name: string, c: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
type Options = {
  processorOptions: {
    module: WebAssembly.Module;
    seed: Uint8Array;
    asker: Uint8Array;
    code: Uint8Array;
    name: Uint8Array;
    check: boolean;
    replayAll: boolean;
  };
};

class Listen extends AudioWorkletProcessor {
  private ear: Ear;
  private paused = true; // until the page has opened fresh sockets
  private first = -1;
  private viewed = 0;
  private peak = 0;
  private silentFrom = -1;
  private check: boolean;
  private endpoint: Uint8Array = new Uint8Array();
  constructor(options: Options) {
    super();
    const { module, seed, asker, code, name, check, replayAll } =
      options.processorOptions;
    this.check = check;
    this.ear = new Ear(module, seed);
    this.ear.asker(asker);
    const open = this.ear.open(code, name, sampleRate);
    if (replayAll) this.ear.replayAll();
    if (open.ok) this.endpoint = open.text;
    this.post(
      open.ok
        ? { type: "endpoint", endpoint: open.text }
        : { type: "ended", reason: open.text },
    );
    this.port.onmessage = ({ data: m }) => {
      if (m.type === "pause") {
        this.paused = true;
      } else if (m.type === "restart") {
        this.ear.restart(this.now());
        this.paused = false;
      } else if (m.type === "packet" && !this.paused) {
        this.settle(
          this.ear.receive(m.lane, new Uint8Array(m.data), this.now()),
        );
        // The room code changed: the next connection goes to the new room.
        const e = this.ear.endpoint();
        if (
          e.length !== this.endpoint.length ||
          e.some((b, i) => b !== this.endpoint[i])
        ) {
          this.endpoint = e;
          this.post({ type: "endpoint", endpoint: e, moved: true });
        }
      } else if (m.type === "rename") {
        this.ear.rename(m.name);
      } else if (m.type === "picture") {
        // At most 32 KB, once per track.
        const data = this.ear.picture(m.id);
        this.post({ type: "picture", id: m.id, data }, [data.buffer]);
      } else if (m.type === "promote") {
        // The desk takes over this person's place in the room: stop
        // answering the clock and play out what has arrived.
        this.paused = true;
        this.post({ type: "promotion", ticket: this.ear.promotion() });
      } else if (m.type === "react" || m.type === "request") {
        const r =
          m.type === "react"
            ? this.ear.react(m.kind, this.now())
            : this.ear.request(this.now());
        this.post({ type: "acted", reason: r.ok ? null : r.reason });
      }
      this.flush();
    };
  }
  private now() {
    return currentTime * 1000;
  }
  private post(m: unknown, transfer: Transferable[] = []) {
    this.port.postMessage(m, transfer);
  }
  private settle(r: Outcome) {
    if (r.ok) return;
    this.paused = true;
    this.post({ type: r.ended ? "ended" : "retry", reason: r.reason });
  }
  private flush() {
    for (const [lane, data] of this.ear.outgoing())
      this.post({ type: "send", lane, data: data.buffer }, [data.buffer]);
  }
  process(_: Float32Array[][], outputs: Float32Array[][]) {
    const [left, right] = outputs[0];
    if (this.first < 0) this.first = currentFrame;
    if (!this.paused) this.settle(this.ear.tick(this.now()));
    const pcm = this.ear.render(left.length);
    let sound = false;
    for (let i = 0; i < left.length; i++) {
      left[i] = pcm[2 * i];
      right[i] = pcm[2 * i + 1];
      sound ||= left[i] !== 0 || right[i] !== 0;
      this.peak = Math.max(this.peak, Math.abs(left[i]), Math.abs(right[i]));
    }
    this.flush();
    // The checks time every silent stretch, from the first callback on.
    if (this.check) {
      if (!sound && this.silentFrom < 0) {
        this.silentFrom = currentTime;
        this.post({ type: "quiet", at: currentTime });
      }
      if (sound && this.silentFrom >= 0) {
        this.post({ type: "silence", from: this.silentFrom, to: currentTime });
        this.silentFrom = -1;
      }
    }
    if (currentTime - this.viewed >= 0.1) {
      this.viewed = currentTime;
      this.post({ type: "view", view: this.ear.view(), peak: this.peak });
      this.peak = 0;
      if (this.check)
        this.post({
          type: "proofs",
          proofs: this.ear.proofs(),
          first: this.first,
          rate: sampleRate,
        });
    }
    return true;
  }
}
registerProcessor("selecta-listen", Listen);
