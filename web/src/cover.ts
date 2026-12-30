import { preview, type CoverSize } from "./cover-size.ts";
const MAX_IMAGE = 16 * 1024 * 1024;
const MAX_TAG = MAX_IMAGE + 1024 * 1024;
function text(b: Uint8Array, at: number, n: number) {
  return String.fromCharCode(...b.subarray(at, at + n));
}
function numberAt(b: Uint8Array, at: number, little = false) {
  return new DataView(b.buffer, b.byteOffset, b.length).getUint32(at, little);
}
function size7(b: Uint8Array, at: number) {
  let n = 0;
  for (let i = at; i < at + 4; i++) {
    if (b[i] > 127 || i >= b.length) return NaN;
    n = n * 128 + b[i];
  }
  return n;
}
type Picture = { front: boolean; type: string; bytes: Uint8Array };
function picture(kind: number, b: Uint8Array): Picture | null {
  if (kind !== 3 && kind !== 0 && kind !== 18) return null;
  if (!b.length || b.length > MAX_IMAGE) return null;
  const type =
    text(b, 0, 3) === "\xff\xd8\xff"
      ? "jpeg"
      : text(b, 0, 8) === "\x89PNG\r\n\x1a\n"
        ? "png"
        : text(b, 0, 4) === "RIFF" && text(b, 8, 4) === "WEBP"
          ? "webp"
          : null;
  return type ? { front: kind === 3, type, bytes: b } : null;
}

function base64(b: Uint8Array & { toBase64?: () => string }) {
  if (b.toBase64) return b.toBase64();
  let raw = "";
  for (let i = 0; i < b.length; i += 16384) raw += text(b, i, 16384);
  return btoa(raw);
}

function attachedPicture(frame: Uint8Array) {
  const mimeEnd = frame.indexOf(0, 1);
  if (mimeEnd < 0) return null;
  const step = frame[0] === 1 || frame[0] === 2 ? 2 : 1;
  let p = mimeEnd + 2;
  while (p < frame.length && (frame[p] || (step === 2 && frame[p + 1])))
    p += step;
  return picture(frame[mimeEnd + 1], frame.subarray(p + step));
}

function id3(b: Uint8Array, version: number, flags: number) {
  const size = version === 4 ? size7 : numberAt;
  let i = flags & 64 ? size(b, 0) + (version === 3 ? 4 : 0) : 0;
  let fallback = null;
  for (let count = 0; i + 10 <= b.length && count < 1024; count++) {
    const name = text(b, i, 4),
      n = size(b, i + 4),
      format = b[i + 9];
    i += 10;
    if (!n || i + n > b.length) break;
    const frame = b.subarray(i, i + n);
    i += n;
    if (name !== "APIC" || format) continue;
    const cover = attachedPicture(frame);
    if (cover?.front) return cover;
    fallback ??= cover;
  }
  return fallback;
}

async function read(file: Blob, at: number, n: number) {
  return new Uint8Array(await file.slice(at, at + n).arrayBuffer());
}

async function wavePicture(file: Blob) {
  // The ID3 chunk can follow hundreds of megabytes of PCM.
  for (let i = 12, k = 0; i + 8 <= file.size && k < 64; k++) {
    const chunk = await read(file, i, 8);
    const n = numberAt(chunk, 4, true);
    i += 8;
    if (i + n > file.size) break;
    if (text(chunk, 0, 4).toLowerCase() === "id3 ")
      return readTag(file.slice(i, i + n));
    i += n + (n % 2);
  }
  return null;
}

function flacBlock(b: Uint8Array) {
  let p = 8 + numberAt(b, 4);
  if (p + 4 > b.length) return;
  p += 4 + numberAt(b, p);
  if (p + 20 > b.length || numberAt(b, p) > 8192 || numberAt(b, p + 4) > 8192)
    return;
  const len = numberAt(b, p + 16);
  if (p + 20 + len > b.length) return;
  return picture(numberAt(b, 0), b.subarray(p + 20, p + 20 + len));
}

async function flacPicture(file: Blob) {
  let fallback = null;
  for (let i = 4, k = 0; i + 4 <= file.size && k < 64; k++) {
    const block = await read(file, i, 4);
    const n = numberAt(block, 0) & 0xffffff;
    i += 4;
    if (i + n > file.size || i + n > MAX_TAG) break;
    if ((block[0] & 127) === 6 && n >= 32) {
      const cover = flacBlock(await read(file, i, n));
      if (cover === undefined) break;
      if (cover?.front) return cover;
      fallback ??= cover;
    }
    if (block[0] & 128) break;
    i += n;
  }
  return fallback;
}

async function readTag(file: Blob, header?: Uint8Array) {
  header ??= await read(file, 0, 10);
  if (text(header, 0, 3) !== "ID3") return null;
  const version = header[3],
    flags = header[5];
  if ((version !== 3 && version !== 4) || flags & 128) return null;
  const n = size7(header, 6);
  if (!n || n > MAX_TAG || n + 10 > file.size || (flags & 64 && n < 4))
    return null;
  return id3(await read(file, 10, n), version, flags);
}

async function findPicture(file: Blob) {
  const header = await read(file, 0, 12);
  const kind = text(header, 0, 4);
  if (kind === "RIFF" && text(header, 8, 4) === "WAVE")
    return wavePicture(file);
  if (kind === "fLaC") return flacPicture(file);
  return readTag(file, header);
}

export async function embeddedCover(
  file: Blob,
  size: CoverSize = "deck",
): Promise<string | null> {
  // Encode just the chosen picture, even when a fallback appears first.
  const image = await findPicture(file);
  if (
    image &&
    typeof createImageBitmap === "function" &&
    typeof document !== "undefined"
  )
    return preview(image.bytes, image.type, size);
  // Hosts without a bitmap decoder may only return small pictures.
  return image && image.bytes.length <= 2_000_000
    ? "data:image/" + image.type + ";base64," + base64(image.bytes)
    : null;
}

// Keep in-flight reads separate so eviction of a completed cover never
// cancels a deck's pending request. A disconnect invalidates both.
export function coverCache(local: (id: string) => Promise<Blob>) {
  const pending = new Map<string, Promise<string | null>>();
  const cache = new Map<string, string | null>();
  let chars = 0;
  function drop(id: string) {
    pending.delete(id);
    chars -= cache.get(id)?.length ?? 0;
    cache.delete(id);
  }
  function forget(id: string) {
    for (const size of ["list", "deck", "stage"]) drop(size + "|" + id);
  }
  function cover(
    key: string,
    size: CoverSize = "deck",
  ): Promise<string | null> {
    const id = size + "|" + key;
    const hit = cache.get(id);
    if (hit !== undefined) return Promise.resolve(hit);
    const reading = pending.get(id);
    if (reading) return reading;
    const result: Promise<string | null> = local(key)
      .then((file) =>
        pending.get(id) === result ? embeddedCover(file, size) : null,
      )
      .then((value) => {
        if (pending.get(id) !== result) return null;
        pending.delete(id);
        chars += value?.length ?? 0;
        cache.set(id, value);
        while (cache.size > 64 || chars > 8_000_000)
          drop(cache.keys().next().value!);
        return value;
      })
      .catch(() => {
        if (pending.get(id) === result) pending.delete(id);
        return null;
      });
    pending.set(id, result);
    return result;
  }
  return Object.assign(cover, { forget });
}
