/** Common byte buffers used by the browser's separate WASM instances.
 * Output is copied while the source still belongs to this call. */
type Buffers = {
  memory: WebAssembly.Memory;
  alloc(n: number): number;
  dealloc(p: number, n: number): void;
  out_ptr(): number;
  out_len(): number;
  seed(p: number): void;
};

export class WasmBuffers<Interface> {
  protected x: Buffers & Interface;
  constructor(module: WebAssembly.Module, seed: Uint8Array) {
    // The WASM entry point reads exactly 32 bytes at the supplied pointer.
    if (seed.byteLength !== 32) throw Error("Expected a 32-byte seed.");
    this.x = new WebAssembly.Instance(module).exports as unknown as Buffers &
      Interface;
    this.call(seed, (p) => this.x.seed(p));
  }
  protected call<T>(bytes: Uint8Array, f: (p: number, n: number) => T): T {
    const p = this.x.alloc(bytes.length);
    new Uint8Array(this.x.memory.buffer, p, bytes.length).set(bytes);
    try {
      return f(p, bytes.length);
    } finally {
      this.x.dealloc(p, bytes.length);
    }
  }
  protected out(): Uint8Array {
    return new Uint8Array(
      this.x.memory.buffer,
      this.x.out_ptr(),
      this.x.out_len(),
    ).slice();
  }
}
