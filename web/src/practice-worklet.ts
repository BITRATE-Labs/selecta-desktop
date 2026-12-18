// Practice on the audio thread: the desk answers the page's commands between
// render quanta, and the mixer renders every quantum. The desk's own event
// queue hands changes to the mixer, as on the desktop. A track decoded by a
// Worker arrives whole and is copied in a slice per quantum, so a long file
// never holds up the audio.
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
    catalog: Uint8Array;
    demos: Uint8Array;
  };
};
type Clip = {
  type: "clip";
  id: Uint8Array;
  data: Float32Array;
  peaks: Uint8Array;
  analysis: Uint8Array;
  done: number;
};
// 2 MB of audio per quantum: a seven-minute track (161 MB) in 0.2 s.
const SLICE = 1 << 19;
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
  private worst = 0;
  private late = 0;
  private clips: Clip[] = [];
  constructor(options: Options) {
    super();
    const { module, seed, settings, edits, catalog, demos } =
      options.processorOptions;
    const desk = new PracticeDesk(module, seed);
    const opened = desk.open(settings, edits, catalog, demos);
    if (opened.ok) this.desk = desk;
    this.port.postMessage({
      type: "open",
      ok: opened.ok,
      error: opened.data,
      rate: sampleRate,
    });
    this.port.onmessage = ({ data }: { data: Call | Clip }) => {
      if (data.type === "clip") {
        data.done = -1;
        this.clips.push(data);
        return;
      }
      const began = clock();
      try {
        this.answer(data);
      } catch (e) {
        this.stop(e, data.id);
      }
      this.commands += clock() - began;
    };
  }
  // The next slice of the first arriving clip; the page hears when it is in.
  private arrive(desk: PracticeDesk) {
    const c = this.clips[0];
    let ok = true;
    if (c.done < 0) {
      ok = desk.clipBegin(c.data.length / 2);
      c.done = 0;
    } else if (c.done < c.data.length) {
      const end = Math.min(c.data.length, c.done + SLICE);
      ok = desk.clipFill(c.data.subarray(c.done, end));
      c.done = end;
    } else {
      const r = desk.clipEnd(c.id, c.peaks, c.analysis);
      ok = r.ok;
      if (ok) this.port.postMessage({ type: "clip", id: c.id, ok });
      this.clips.shift();
    }
    if (!ok) {
      const error = desk.error();
      this.port.postMessage({ type: "clip", id: c.id, ok, error }, [
        error.buffer,
      ]);
      this.clips.shift();
    }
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
      if (this.clips.length) this.arrive(this.desk);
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
    this.worst = Math.max(this.worst, now - began);
    // Longer than the quantum lasts: the output's buffer has to cover it.
    if (now - began > (left.length / sampleRate) * 1000) this.late++;
    this.quanta++;
    if (now - this.second >= 1000) {
      this.port.postMessage({
        type: "load",
        renderMs: this.busy,
        commandMs: this.commands,
        quantumMs: (left.length / sampleRate) * 1000,
        quanta: this.quanta,
        worstMs: this.worst,
        late: this.late,
        memory: this.desk.memory(),
      });
      this.second = now;
      this.busy = this.commands = this.quanta = this.worst = this.late = 0;
    }
    return true;
  }
}
registerProcessor("selecta-practice", Practice);
