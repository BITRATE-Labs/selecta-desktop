// The camera's picture stream for a Stage page in OBS.
const LIMIT = 2_000_000;

/** Reads `u32 length + JPEG`, over and over. Length 0 is "no picture". */
export class FrameReader {
  private held = new Uint8Array();

  /** The newest complete picture, null for none, undefined if nothing ended. */
  push(chunk: Uint8Array): Uint8Array<ArrayBuffer> | null | undefined {
    const all = new Uint8Array(this.held.length + chunk.length);
    all.set(this.held);
    all.set(chunk, this.held.length);
    let at = 0,
      newest: Uint8Array<ArrayBuffer> | null | undefined;
    while (all.length - at >= 4) {
      const size = new DataView(all.buffer, at).getUint32(0);
      if (size > LIMIT) throw Error("Wrong camera picture size");
      if (all.length - at < 4 + size) break;
      newest = size ? all.subarray(at + 4, at + 4 + size) : null;
      at += 4 + size;
    }
    this.held = all.subarray(at);
    return newest;
  }
}

/** Hands over one item at a time. Whatever comes meanwhile, only the newest waits. */
export class Newest<T> {
  private waiting?: { item: T };
  private free = true;
  private post: (item: T) => void;

  constructor(post: (item: T) => void) {
    this.post = post;
  }
  offer(item: T) {
    this.waiting = { item };
    this.next();
  }
  /** The other side is done with the last one. */
  taken() {
    this.free = true;
    this.next();
  }
  private next() {
    if (!this.free || !this.waiting) return;
    const { item } = this.waiting;
    this.waiting = undefined;
    this.free = false;
    this.post(item);
  }
}
