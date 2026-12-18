// The practice desk compiled from web/wasm/src/desk.rs: the desktop's desk
// rules, mixer and demo crate. Text crosses as UTF-8 bytes, because the
// AudioWorklet that owns it has no TextEncoder/Decoder.
type Exports = {
  memory: WebAssembly.Memory;
  alloc(n: number): number;
  dealloc(p: number, n: number): void;
  out_ptr(): number;
  out_len(): number;
  seed(p: number): void;
  desk_open(
    s: number,
    sl: number,
    e: number,
    el: number,
    c: number,
    cl: number,
    d: number,
    dl: number,
  ): number;
  desk_clip_begin(frames: number): number;
  desk_clip_fill(frames: number): number;
  desk_clip_end(
    i: number,
    il: number,
    p: number,
    pl: number,
    a: number,
    al: number,
  ): number;
  desk_request(p: number, n: number): number;
  desk_waveform(p: number, n: number): number;
  desk_part_window(p: number, n: number): number;
  desk_motion(): number;
  desk_render(frames: number): number;
  desk_store(): number;
  desk_capture(): void;
  desk_captured(): number;
  desk_master(): void;
};
export type Answer = { ok: boolean; data: Uint8Array };
/** Saved state: 1 deck settings, 2 edited demo rows, 3 the catalogue. */
export type Saved = { kind: 1 | 2 | 3; data: Uint8Array };

export class PracticeDesk {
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
  private answer(code: number): Answer {
    return { ok: code === 0, data: this.out() };
  }
  /** Open practice with saved state (or empty) and the demo rows (JSON). */
  open(
    settings: Uint8Array,
    edits: Uint8Array,
    catalog: Uint8Array,
    demos: Uint8Array,
  ): Answer {
    return this.answer(
      this.call(settings, (sp, sl) =>
        this.call(edits, (ep, el) =>
          this.call(catalog, (cp, cl) =>
            this.call(demos, (dp, dl) =>
              this.x.desk_open(sp, sl, ep, el, cp, cl, dp, dl),
            ),
          ),
        ),
      ),
    );
  }
  /**
   * A decoded clip arrives in slices between quanta: `begin` makes room,
   * `fill` takes the next slice; each answers false with the error in
   * `error()`. Memory can grow on `begin`.
   */
  clipBegin(frames: number) {
    this.at = this.x.desk_clip_begin(frames);
    return this.at !== 0;
  }
  clipFill(slice: Float32Array) {
    new Float32Array(this.x.memory.buffer, this.at, slice.length).set(slice);
    this.at = this.x.desk_clip_fill(slice.length / 2);
    return this.at !== 0;
  }
  clipEnd(id: Uint8Array, peaks: Uint8Array, analysis: Uint8Array): Answer {
    return this.answer(
      this.call(id, (ip, il) =>
        this.call(peaks, (pp, pl) =>
          this.call(analysis, (ap, al) =>
            this.x.desk_clip_end(ip, il, pp, pl, ap, al),
          ),
        ),
      ),
    );
  }
  /** Bytes of wasm memory (it never shrinks; freed clips are reused). */
  memory() {
    return this.x.memory.buffer.byteLength;
  }
  error() {
    return this.out();
  }
  private at = 0;
  /** One desktop `request` as JSON bytes. */
  request(json: Uint8Array): Answer {
    return this.answer(this.call(json, (p, n) => this.x.desk_request(p, n)));
  }
  /** Waveform bins of an edit, by its hex ID bytes. */
  waveform(id: Uint8Array): Answer {
    return this.answer(this.call(id, (p, n) => this.x.desk_waveform(p, n)));
  }
  partWindow(json: Uint8Array): Answer {
    return this.answer(
      this.call(json, (p, n) => this.x.desk_part_window(p, n)),
    );
  }
  motion(): Answer {
    return this.answer(this.x.desk_motion());
  }
  /** Interleaved stereo at 48 kHz, valid until the next call. */
  render(frames: number): Float32Array {
    // Rendering can grow the memory, which detaches the old buffer.
    const p = this.x.desk_render(frames);
    return new Float32Array(this.x.memory.buffer, p, frames * 2);
  }
  /** The next piece of state to save, if any changed. */
  saved(): Saved | null {
    const kind = this.x.desk_store();
    return kind ? { kind: kind as 1 | 2, data: this.out() } : null;
  }
  /** Record committed events and the master from now on. */
  capture() {
    this.x.desk_capture();
  }
  /** The recording: events and digests as JSON bytes, and the master. */
  captured(): { json: Answer; master: Uint8Array } {
    const json = this.answer(this.x.desk_captured());
    this.x.desk_master();
    return { json, master: this.out() };
  }
}
