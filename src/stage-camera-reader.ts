// The camera's picture stream for a Stage page in OBS.
const LIMIT = 2_000_000;

/** Reassemble a length-prefixed stream without copying a partially read
 * picture every time another network chunk arrives. Zero clears the frame. */
export class FrameReader {
  private header = new Uint8Array(4);
  private picture?: Uint8Array<ArrayBuffer>;
  private offset = 0;
  private limit: number;

  private heartbeatBytes?: number;
  constructor(limit = LIMIT, heartbeatBytes?: number) {
    this.limit = limit;
    this.heartbeatBytes = heartbeatBytes;
  }
  private beginPicture() {
    const size = new DataView(this.header.buffer).getUint32(0);
    if (size > this.limit) throw Error("Wrong camera picture size");
    if (size) this.picture = new Uint8Array(size);
    return size;
  }
  /** The newest complete picture, null for none, undefined if nothing ended. */
  push(chunk: Uint8Array): Uint8Array<ArrayBuffer> | null | undefined {
    let newest: Uint8Array<ArrayBuffer> | null | undefined;
    for (let at = 0; at < chunk.length;) {
      const target = this.picture ?? this.header;
      const n = Math.min(target.length - this.offset, chunk.length - at);
      target.set(chunk.subarray(at, at + n), this.offset);
      at += n;
      this.offset += n;
      if (this.offset !== target.length) continue;
      this.offset = 0;
      if (this.picture) {
        // A keepalive can arrive in the same chunk as the only picture
        // of a still scene. It must not replace that picture or a clear.
        if (this.picture.length !== this.heartbeatBytes) newest = this.picture;
        this.picture = undefined;
      } else if (!this.beginPicture()) newest = null;
    }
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
