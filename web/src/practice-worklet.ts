// Practice on the audio thread: the desk answers the page's commands between
// render quanta, and the mixer renders every quantum. The desk's own event
// queue hands changes to the mixer, as on the desktop. A track decoded by a
// Worker arrives whole and is copied in a slice per quantum, so a long file
// never holds up the audio.
import { PracticeDesk } from "./practice-wasm";

declare const sampleRate: number;
declare const currentTime: number;
declare const currentFrame: number;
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
// A frame from a room socket, or its end (web/src/tauri.ts owns them).
type Net =
  | { type: "net"; conn: number; lane: number; data: ArrayBuffer }
  | { type: "net-closed"; conn: number; code: number };
type Port = { type: "net-port"; port: MessagePort };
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
  private sounding = false;
  private sockets?: MessagePort;
  private first = -1;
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
    this.port.onmessage = ({ data }: { data: Call | Clip | Port }) => {
      if (data.type === "net-port") {
        // The room's sockets, on their own Worker (room-sockets.ts).
        this.sockets = data.port;
        this.sockets.onmessage = ({ data }: { data: Net }) => this.packet(data);
        return;
      }
      if (data.type === "clip") {
        data.done = -1;
        this.clips.push(data);
        return;
      }
      const began = clock();
      try {
        this.answer(data);
        this.net();
      } catch (e) {
        this.stop(e, data.id);
      }
      this.commands += clock() - began;
    };
  }
  private packet(data: Net) {
    try {
      if (data.type === "net")
        this.desk?.netReceive(
          data.conn,
          data.lane,
          new Uint8Array(data.data),
          currentTime * 1000,
        );
      else this.desk?.netClosed(data.conn, data.code);
      this.net();
    } catch (e) {
      this.stop(e);
    }
  }
  // The room's socket work: dial, send, hang up.
  private net() {
    for (const m of this.desk?.net() ?? []) {
      const transfer = m.type === "send" ? [m.data.buffer] : [];
      this.sockets?.postMessage(m, transfer as Transferable[]);
    }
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
    this.save(m.id);
    const data = reply.data.buffer as ArrayBuffer;
    this.port.postMessage({ type: "result", id: m.id, ok: reply.ok, data }, [
      data,
    ]);
  }
  // A Rust panic traps the module; its state can't be trusted after that.
  private stop(e: unknown, id?: number) {
    const why = this.desk?.panicked();
    this.desk = null;
    this.port.postMessage({ type: "failed", id, error: String(e), why });
  }
  private save(id: number) {
    for (let s; (s = this.desk?.saved());)
      this.port.postMessage({ type: "saved", id, kind: s.kind, data: s.data });
  }
  process(_: Float32Array[][], outputs: Float32Array[][]) {
    const [left, right] = outputs[0];
    if (!this.desk) return true;
    if (this.first < 0) {
      // The audio frame of the desk's first output frame (check timing).
      this.first = currentFrame;
      this.port.postMessage({ type: "first", frame: currentFrame });
    }
    const began = clock();
    try {
      if (this.clips.length) this.arrive(this.desk);
      const pcm = this.desk.render(left.length, currentTime * 1000);
      const [cueL, cueR] = outputs[1];
      const [cleanL, cleanR] = outputs[2];
      const cue = left.length * 2;
      const clean = cue * 2;
      let sound = false;
      for (let i = 0; i < left.length; i++) {
        left[i] = pcm[2 * i];
        right[i] = pcm[2 * i + 1];
        cueL[i] = pcm[cue + 2 * i];
        cueR[i] = pcm[cue + 2 * i + 1];
        cleanL[i] = pcm[clean + 2 * i];
        cleanR[i] = pcm[clean + 2 * i + 1];
        sound ||= left[i] !== 0 || right[i] !== 0;
      }
      this.net();
      // When the output starts and stops sounding (a room's join gap).
      if (sound !== this.sounding) {
        this.sounding = sound;
        this.port.postMessage({ type: "sound", on: sound, at: currentTime });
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
