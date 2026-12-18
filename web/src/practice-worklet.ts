// Practice on the audio thread: the desk answers the page's commands between
// render quanta, and the mixer renders every quantum. The desk's own event
// queue hands changes to the mixer, as on the desktop.
import { PracticeDesk } from "./practice-wasm";

declare const sampleRate: number;
declare function registerProcessor(name: string, c: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
type Options = {
  processorOptions: {
    module: WebAssembly.Module;
    seed: Uint8Array;
    settings: Uint8Array;
    edits: Uint8Array;
  };
};
type Call = {
  type: "call";
  id: number;
  kind:
    "request" | "waveform" | "part_window" | "motion" | "capture" | "captured";
  data: Uint8Array;
};
// Chromium's worklet scope has no `performance`; Date.now() is in whole
// milliseconds, but summed over a second its rounding averages out.
const clock: () => number =
  "performance" in globalThis
    ? () => (globalThis as { performance: Performance }).performance.now()
    : () => Date.now();

class Practice extends AudioWorkletProcessor {
  private desk: PracticeDesk | null = null;
  private busy = 0;
  private commands = 0;
  private quanta = 0;
  private second = 0;
  constructor(options: Options) {
    super();
    const { module, seed, settings, edits } = options.processorOptions;
    const desk = new PracticeDesk(module, seed);
    const opened = desk.open(settings, edits);
    if (opened.ok) this.desk = desk;
    this.port.postMessage({
      type: "open",
      ok: opened.ok,
      error: opened.data,
      rate: sampleRate,
    });
    this.port.onmessage = ({ data }: { data: Call }) => {
      const began = clock();
      try {
        this.answer(data);
      } catch (e) {
        this.stop(e, data.id);
      }
      this.commands += clock() - began;
    };
  }
  private answer(m: Call) {
    const desk = this.desk;
    if (!desk) return;
    let reply;
    if (m.kind === "request") reply = desk.request(m.data);
    else if (m.kind === "waveform") reply = desk.waveform(m.data);
    else if (m.kind === "part_window") reply = desk.partWindow(m.data);
    else if (m.kind === "motion") reply = desk.motion();
    else if (m.kind === "capture") {
      desk.capture();
      reply = { ok: true, data: new Uint8Array() };
    } else {
      const { json, master } = desk.captured();
      this.port.postMessage({ type: "master", data: master.buffer }, [
        master.buffer,
      ]);
      reply = json;
    }
    const data = reply.data.buffer as ArrayBuffer;
    this.port.postMessage({ type: "result", id: m.id, ok: reply.ok, data }, [
      data,
    ]);
    this.save();
  }
  // A Rust panic traps the module; its state can't be trusted after that.
  private stop(e: unknown, id?: number) {
    this.desk = null;
    this.port.postMessage({ type: "failed", id, error: String(e) });
  }
  private save() {
    for (let s; (s = this.desk?.saved());)
      this.port.postMessage({ type: "saved", kind: s.kind, data: s.data });
  }
  process(_: Float32Array[][], outputs: Float32Array[][]) {
    const [left, right] = outputs[0];
    if (!this.desk) return true;
    const began = clock();
    try {
      const pcm = this.desk.render(left.length);
      for (let i = 0; i < left.length; i++) {
        left[i] = pcm[2 * i];
        right[i] = pcm[2 * i + 1];
      }
    } catch (e) {
      this.stop(e);
    }
    const now = clock();
    this.busy += now - began;
    this.quanta++;
    if (now - this.second >= 1000) {
      this.port.postMessage({
        type: "load",
        renderMs: this.busy,
        commandMs: this.commands,
        quantumMs: (left.length / sampleRate) * 1000,
        quanta: this.quanta,
      });
      this.second = now;
      this.busy = this.commands = this.quanta = 0;
    }
    return true;
  }
}
registerProcessor("selecta-practice", Practice);
