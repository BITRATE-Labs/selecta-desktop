// FLV v1. WebCodecs supplies length-prefixed AVC and raw AAC access units.
// Real-time AVC must arrive in presentation order (zero composition offset).
type Bytes = Uint8Array<ArrayBuffer>;
type Write = (bytes: Bytes) => void;

// Only explicitly authored output failures may reach the stream controls.
export class OutputError extends Error {}

function tag(ms: number, prefix: number[], body: Uint8Array): Bytes {
  const size = prefix.length + body.length;
  if (size > 0xffffff) throw new OutputError("An encoded frame is too large.");
  const bytes = new Uint8Array(size + 15);
  const view = new DataView(bytes.buffer);
  bytes[0] = prefix.length === 2 ? 8 : 9;
  bytes.set([size >> 16, size >> 8, size, ms >> 16, ms >> 8, ms, ms >>> 24], 1);
  bytes.set(prefix, 11);
  bytes.set(body, 11 + prefix.length);
  view.setUint32(11 + size, size + 11);
  return bytes;
}

type Packet = { ms: number; tags: Bytes[] };
type Track = {
  pending: Packet[];
  config?: Uint8Array;
  first?: Uint8Array;
  last: number;
};

function changed(prev: Uint8Array | undefined, next?: Uint8Array) {
  return (
    next && (next.length !== prev?.length || next.some((n, i) => n !== prev[i]))
  );
}

export class Flv {
  private write: Write;
  private sound: Track = { pending: [], last: -1 };
  private picture: Track = { pending: [], last: -1 };
  private started = false;
  private held = 0;

  constructor(write: Write) {
    this.write = write;
  }

  audio(timestamp: number, data: Uint8Array, config?: Uint8Array) {
    const track = this.sound;
    // AAC LC, frequency index 3 (48 kHz), channel configuration 2.
    const asc = config ?? track.config;
    if (!asc || asc[0] !== 0x11 || (asc[1] & 0xf8) !== 0x90)
      throw new OutputError("The browser did not provide 48 kHz stereo AAC.");
    this.push(track, timestamp, config, [0xaf, 1], data);
  }

  video(
    timestamp: number,
    data: Uint8Array,
    key: boolean,
    config?: Uint8Array,
  ) {
    const track = this.picture;
    const avc = config ?? track.config;
    if (!avc || avc.length < 7 || avc[0] !== 1)
      throw new OutputError(
        "The browser did not provide an H.264 configuration.",
      );
    if (!key && changed(track.config, config))
      throw new OutputError("An H.264 configuration needs a keyframe.");
    this.push(track, timestamp, config, [key ? 0x17 : 0x27, 1, 0, 0, 0], data);
  }

  private push(
    track: Track,
    at: number,
    config: Uint8Array | undefined,
    prefix: number[],
    data: Uint8Array,
  ) {
    if (!Number.isSafeInteger(at) || at < 0 || at < track.last)
      throw new OutputError("The browser returned live frames out of order.");
    const ms = Math.round(at / 1000);
    const tags = [];
    if (config && changed(track.config, config)) {
      if (track.config)
        tags.push(tag(ms, [prefix[0], 0, ...prefix.slice(2)], config));
      track.first ??= config;
      track.config = config;
    }
    tags.push(tag(ms, prefix, data));
    track.last = at;
    track.pending.push({ ms, tags });
    for (const bytes of tags) this.held += bytes.length;
    // Neither queue can grow without the other stream making progress.
    if (track.pending.length > 240 || this.held > 4 * 1024 * 1024)
      throw new OutputError("Live audio or video fell behind.");
    this.drain(false);
  }

  private drain(all: boolean) {
    const { picture, sound } = this;
    if (!this.started && picture.first && sound.first) {
      this.write(Uint8Array.of(70, 76, 86, 1, 5, 0, 0, 0, 9, 0, 0, 0, 0));
      this.write(tag(0, [0x17, 0, 0, 0, 0], picture.first));
      this.write(tag(0, [0xaf, 0], sound.first));
      this.started = true;
    }
    const a = sound.pending,
      v = picture.pending;
    while (all ? a.length || v.length : a.length && v.length) {
      const next = !a.length || (v.length && v[0].ms <= a[0].ms) ? v : a;
      for (const bytes of next.shift()!.tags) {
        this.held -= bytes.length;
        this.write(bytes);
      }
    }
  }

  finish() {
    if (!this.started)
      throw new OutputError("Live output needs both audio and video.");
    this.drain(true);
  }
}
