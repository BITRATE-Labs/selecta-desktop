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
    code: Uint8Array;
    check: boolean;
  };
};

class Listen extends AudioWorkletProcessor {
  private ear: Ear;
  private paused = true; // until the page has opened fresh sockets
  private first = -1;
  private viewed = 0;
  private peak = 0;
  private check: boolean;
  constructor(options: Options) {
    super();
    const { module, seed, code, check } = options.processorOptions;
    this.check = check;
    this.ear = new Ear(module, seed);
    const open = this.ear.open(code, new Uint8Array(), sampleRate);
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
    for (let i = 0; i < left.length; i++) {
      left[i] = pcm[2 * i];
      right[i] = pcm[2 * i + 1];
      this.peak = Math.max(this.peak, Math.abs(left[i]), Math.abs(right[i]));
    }
    this.flush();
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
