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
  picture(p: number, n: number): void;
  proofs(): void;
  react(p: number, n: number, now: number): number;
  request(now: number): number;
  rename(p: number, n: number): void;
  replay_all(): void;
  endpoint(): void;
  promotion(): void;
  problem(p: number, n: number): void;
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
    // Rendering can grow the memory, which detaches the old buffer.
    const p = this.x.render(frames);
    return new Float32Array(this.x.memory.buffer, p, frames * 2);
  }
  /** JSON bytes. */
  view(): Uint8Array {
    this.x.view();
    return this.out();
  }
  /** A track's overview by its ID (UTF-8), four bytes a bin, or empty. */
  picture(id: Uint8Array): Uint8Array {
    this.call(id, (p, n) => this.x.picture(p, n));
    return this.out();
  }
  /** A reaction's wire name, such as "fire". Failure is a message. */
  react(kind: Uint8Array, now: number): Outcome {
    return this.outcome(this.call(kind, (p, n) => this.x.react(p, n, now)));
  }
  /** Ask to play. Failure is a message. */
  request(now: number): Outcome {
    return this.outcome(this.x.request(now));
  }
  /** The name used at the next `restart`. */
  rename(name: Uint8Array) {
    this.call(name, (p, n) => this.x.rename(p, n));
  }
  /** The ticket that joins as the DJ the host accepted (UTF-8 bytes). */
  promotion(): Uint8Array {
    this.x.promotion();
    return this.out();
  }
  /** Where the sockets go now (UTF-8): it moves when the code changes. */
  endpoint(): Uint8Array {
    this.x.endpoint();
    return this.out();
  }
  /** Replay the whole history on join, as before join skipped ahead. */
  replayAll() {
    this.x.replay_all();
  }
  /** Why this page can't join a room of this network version, or "". */
  problem(network: Uint8Array): Uint8Array {
    this.call(network, (p, n) => this.x.problem(p, n));
    return this.out();
  }
  /** JSON bytes: mixer digests since the last call. */
  proofs(): Uint8Array {
    this.x.proofs();
    return this.out();
  }
}
