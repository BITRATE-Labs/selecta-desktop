// The room listener compiled from room/src/stage/listen.rs. All protocol,
// encryption, version checks and mixing happen inside the wasm module.
// Text crosses as UTF-8 bytes: AudioWorklets have no TextEncoder/Decoder.
export const CONTROL = 0;
export const AUDIO = 1;
export type Outcome =
  { ok: true } | { ok: false; ended: boolean; reason: Uint8Array };

type Exports = {
  memory: WebAssembly.Memory;
  alloc(n: number): number;
  dealloc(p: number, n: number): void;
  out_ptr(): number;
  out_len(): number;
  seed(p: number): void;
  open(c: number, cl: number, n: number, nl: number, rate: number): number;
  restart(now: number): void;
  receive(lane: number, p: number, n: number, now: number): number;
  tick(now: number): number;
  next_outgoing(): number;
  render(frames: number): number;
  view(): void;
  proofs(): void;
};

export class Ear {
  private x: Exports;
  constructor(module: WebAssembly.Module, seed: Uint8Array) {
    this.x = new WebAssembly.Instance(module).exports as unknown as Exports;
    this.call(seed, (p) => this.x.seed(p));
  }
  private call<T>(bytes: Uint8Array, f: (p: number, n: number) => T): T {
    const p = this.x.alloc(bytes.length);
    new Uint8Array(this.x.memory.buffer, p, bytes.length).set(bytes);
    try {
      return f(p, bytes.length);
    } finally {
      this.x.dealloc(p, bytes.length);
    }
  }
  private out(): Uint8Array {
    return new Uint8Array(
      this.x.memory.buffer,
      this.x.out_ptr(),
      this.x.out_len(),
    ).slice();
  }
  private outcome(code: number): Outcome {
    if (code === 0) return { ok: true };
    return { ok: false, ended: code === 2, reason: this.out() };
  }
  /** The endpoint (`relay:<room id>` or a loopback ws URL), or the error. */
  open(code: Uint8Array, name: Uint8Array, rate: number) {
    const result = this.call(code, (cp, cl) =>
      this.call(name, (np, nl) => this.x.open(cp, cl, np, nl, rate)),
    );
    return { ok: result === 0, text: this.out() };
  }
  restart(now: number) {
    this.x.restart(now);
  }
  receive(lane: number, data: Uint8Array, now: number): Outcome {
    return this.outcome(
      this.call(data, (p, n) => this.x.receive(lane, p, n, now)),
    );
  }
  tick(now: number): Outcome {
    return this.outcome(this.x.tick(now));
  }
  *outgoing(): Generator<[number, Uint8Array]> {
    for (let lane; (lane = this.x.next_outgoing()) >= 0;)
      yield [lane, this.out()];
  }
  /** Interleaved stereo, valid until the next call. */
  render(frames: number): Float32Array {
    return new Float32Array(
      this.x.memory.buffer,
      this.x.render(frames),
      frames * 2,
    );
  }
  /** JSON bytes. */
  view(): Uint8Array {
    this.x.view();
    return this.out();
  }
  /** JSON bytes: mixer digests since the last call. */
  proofs(): Uint8Array {
    this.x.proofs();
    return this.out();
  }
}
