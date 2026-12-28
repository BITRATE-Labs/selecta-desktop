// A sink on the clean stereo bus. Samples travel straight to the encoder
// worker. An unavailable worker must never make the audio callback wait.
export {};
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: unknown): void;

class Capture extends AudioWorkletProcessor {
  private pool = Array.from({ length: 12 }, () => new Float32Array(2048));
  private feed?: MessagePort;
  private epoch = 0;
  private at = 0;
  private used = 0;
  private done = false;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (this.done) return;
      if (data === "stop") {
        if (this.used) this.send();
        this.feed?.postMessage("end");
        this.done = true;
        return;
      }
      const port: MessagePort = data.port;
      this.epoch = data.epoch;
      this.feed = port;
      port.onmessage = (event) => this.pool.unshift(event.data);
    };
  }

  private send() {
    const samples = this.pool.pop()!;
    const frames = this.used;
    this.feed!.postMessage({ samples, frames, at: this.at }, [samples.buffer]);
    this.used = 0;
  }

  process(inputs: Float32Array[][]) {
    if (this.done) return false;
    if (!this.feed) return true;
    const [l, r] = inputs[0];
    const count = l?.length ?? 128;
    // The render thread can already have older audio queued when the
    // main thread connects us. Never send samples from before Go live.
    const first = Math.max(0, this.epoch - currentFrame);
    for (let i = first; i < count; i++) {
      const block = this.pool[this.pool.length - 1];
      if (!block) {
        this.feed.postMessage("overrun");
        this.done = true;
        return false;
      }
      if (!this.used) this.at = currentFrame + i - this.epoch;
      block[2 * this.used] = l?.[i] ?? 0;
      block[2 * this.used + 1] = r?.[i] ?? 0;
      if (++this.used === 1024) this.send();
    }
    return true;
  }
}
registerProcessor("selecta-program-master", Capture);
