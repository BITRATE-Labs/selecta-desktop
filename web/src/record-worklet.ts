import { stereo } from "./record-pcm";

declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

// A sink connected only while recording. Never mix monitor output back into it.
class MasterRecorder extends AudioWorkletProcessor {
  private block = new DataView(new ArrayBuffer(65536 * 4));
  private used = 0;
  private frames = 0;
  private done = false;
  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (this.done) return;
      if (data === "flag") this.port.postMessage({ flag: this.frames });
      if (data === "stop") this.flush(true);
    };
  }
  private flush(done: boolean) {
    const bytes =
      this.used === this.block.byteLength
        ? this.block.buffer
        : this.block.buffer.slice(0, this.used);
    this.port.postMessage({ bytes, done }, [bytes]);
    this.done = done;
    if (!done) this.block = new DataView(new ArrayBuffer(65536 * 4));
    this.used = 0;
  }
  process(inputs: Float32Array[][]) {
    if (this.done) return false;
    const [left, right] = inputs[0];
    if (left && right) {
      if (this.used + left.length * 4 > this.block.byteLength)
        this.flush(false);
      this.used = stereo(this.block, this.used, left, right);
      this.frames += left.length;
      if (this.frames >= 0x3fff0000) this.flush(true);
      else if (this.used === this.block.byteLength) this.flush(false);
    }
    return !this.done;
  }
}
registerProcessor("selecta-record", MasterRecorder);
