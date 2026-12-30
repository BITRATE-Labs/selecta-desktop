// One job off the audio thread, then the page ends this Worker (so its
// memory goes back): read a file's tags and edit ID, decode and measure a
// track, or make one demo study. The Rust is the desktop's (engine::track,
// engine::demo), from the same module the AudioWorklet runs.
import { snapshot, type Pick } from "./virtualdj-data.ts";
type Exports = {
  memory: WebAssembly.Memory;
  alloc(n: number): number;
  dealloc(p: number, n: number): void;
  out_ptr(): number;
  out_len(): number;
  seed(p: number): void;
  work_scan(np: number, nl: number, bp: number, bl: number): number;
  work_decode(ep: number, el: number, bp: number, bl: number): number;
  work_study(n: number): number;
  work_virtualdj(kind: number, p: number, n: number): number;
  work_samples(): number;
  work_wave(): void;
};
export type Job =
  | { kind: "virtualdj"; files: Pick[] }
  | { kind: "scan"; file: Blob; name: string }
  | { kind: "decode"; file: Blob; row: string; measure?: boolean }
  | { kind: "study"; n: number; rowOnly?: boolean };
export type Done =
  | { ok: false; error: string }
  | {
      ok: true;
      /** The scanned row; or {frames, analysis, row?} for a clip. */
      info: Record<string, unknown>;
      /** Interleaved stereo f32 at 48 kHz and the waveform. */
      data?: Float32Array;
      wave?: Uint8Array;
    };

// In a Worker, answer the page; web/test calls `run` directly in Node.
const scope = globalThis as unknown as {
  onmessage: (e: MessageEvent) => void;
  postMessage(m: unknown, transfer?: Transferable[]): void;
};
if ("WorkerGlobalScope" in globalThis)
  scope.onmessage = async ({ data }) => {
    const { module, job } = data as { module: WebAssembly.Module; job: Job };
    let done: Done;
    try {
      done = await run(module, job);
    } catch (e) {
      done = { ok: false, error: String(e instanceof Error ? e.message : e) };
    }
    const transfer = done.ok
      ? [done.data?.buffer, done.wave?.buffer].filter((b) => !!b)
      : [];
    scope.postMessage(done, transfer as Transferable[]);
  };

export async function run(module: WebAssembly.Module, job: Job): Promise<Done> {
  const x = new WebAssembly.Instance(module).exports as unknown as Exports;
  const put = (bytes: Uint8Array) => {
    const p = x.alloc(bytes.length);
    new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes);
    return p;
  };
  x.seed(put(crypto.getRandomValues(new Uint8Array(32))));
  const reply = () => new Uint8Array(x.memory.buffer, x.out_ptr(), x.out_len());
  const out = () => reply().slice();
  // TextDecoder consumes the bytes synchronously, before the next WASM call.
  const decoder = new TextDecoder();
  const text = () => decoder.decode(reply());
  // The file's bytes are handed to Rust, which frees them.
  const file = async (blob: Blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return [put(bytes), bytes.length];
  };
  let code;
  if (job.kind === "virtualdj") {
    const info = await snapshot(job.files, async (pick) => {
      const [bp, bl] = await file(pick.file);
      if (x.work_virtualdj(pick.kind, bp, bl)) throw Error(text());
      return JSON.parse(text());
    });
    return { ok: true, info };
  }
  if (job.kind === "scan") {
    const name = new TextEncoder().encode(job.name);
    const np = put(name);
    const [bp, bl] = await file(job.file);
    code = x.work_scan(np, name.length, bp, bl);
    x.dealloc(np, name.length);
    if (code) return { ok: false, error: text() };
    return { ok: true, info: JSON.parse(text()) };
  }
  if (job.kind === "decode") {
    const row = new TextEncoder().encode(job.row);
    const rp = put(row);
    const [bp, bl] = await file(job.file);
    code = x.work_decode(rp, row.length, bp, bl);
    x.dealloc(rp, row.length);
  } else code = x.work_study(job.n);
  if (code) return { ok: false, error: text() };
  const info = JSON.parse(text()) as { frames: number };
  // A row or a measurement only: leave the samples here.
  if (job.kind === "study" ? job.rowOnly : job.measure)
    return { ok: true, info };
  const data = new Float32Array(
    x.memory.buffer,
    x.work_samples(),
    info.frames * 2,
  ).slice();
  x.work_wave();
  return { ok: true, info, data, wave: out() };
}
