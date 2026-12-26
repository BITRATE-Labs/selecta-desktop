// Only inspect local tags. Keep the desktop's image size limit and signature
// checks, independent of what the file claims its MIME type is.
const MAX_IMAGE = 2_000_000;
const MAX_TAG = 4 * 1024 * 1024;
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
function url(b: Uint8Array) {
  if (!b.length || b.length > MAX_IMAGE) return null;
  const type =
    text(b, 0, 3) === "\xff\xd8\xff"
      ? "jpeg"
      : text(b, 0, 8) === "\x89PNG\r\n\x1a\n"
        ? "png"
        : text(b, 0, 4) === "RIFF" && text(b, 8, 4) === "WEBP"
          ? "webp"
          : null;
  if (!type) return null;
  let raw = "";
  for (let i = 0; i < b.length; i += 16384) raw += text(b, i, 16384);
  return "data:image/" + type + ";base64," + btoa(raw);
}

function id3(b: Uint8Array, version: number, flags: number) {
  if ((version !== 3 && version !== 4) || flags & 128) return null;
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
    const mimeEnd = frame.indexOf(0, 1);
    if (mimeEnd < 0) continue;
    const type = frame[mimeEnd + 1];
    const step = frame[0] === 1 || frame[0] === 2 ? 2 : 1;
    let p = mimeEnd + 2;
    while (p < frame.length && (frame[p] || (step === 2 && frame[p + 1])))
      p += step;
    const image = frame.subarray(p + step);
    if (type === 3 && image.length <= MAX_IMAGE) {
      const front = url(image);
      if (front) return front;
    }
    if (type === 0 || type === 18) fallback ??= url(image);
  }
  return fallback;
}

async function read(file: Blob, at: number, n: number) {
  return new Uint8Array(await file.slice(at, at + n).arrayBuffer());
}

export async function embeddedCover(file: Blob): Promise<string | null> {
  const header = await read(file, 0, 12);
  const kind = text(header, 0, 4);
  if (kind === "RIFF" && text(header, 8, 4) === "WAVE") {
    // A WAV's ID3 chunk can follow hundreds of megabytes of PCM.
    for (let i = 12, k = 0; i + 8 <= file.size && k < 64; k++) {
      const chunk = await read(file, i, 8),
        n = numberAt(chunk, 4, true);
      i += 8;
      if (i + n > file.size) break;
      if (text(chunk, 0, 4).toLowerCase() === "id3 ")
        return readTag(file.slice(i, i + n));
      i += n + (n % 2);
    }
  }
  if (kind === "fLaC") {
    let fallback = null;
    for (let i = 4, k = 0; i + 4 <= file.size && k < 64; k++) {
      const block = await read(file, i, 4),
        n = numberAt(block, 0) & 0xffffff;
      i += 4;
      if (i + n > file.size || i + n > MAX_TAG) break;
      if ((block[0] & 127) === 6 && n >= 32) {
        const b = await read(file, i, n);
        const type = numberAt(b, 0);
        let p = 8 + numberAt(b, 4);
        if (p + 4 > n) break;
        p += 4 + numberAt(b, p);
        if (p + 20 > n || numberAt(b, p) > 8192 || numberAt(b, p + 4) > 8192)
          break;
        const len = numberAt(b, p + 16);
        if (p + 20 + len > n) break;
        const image = b.subarray(p + 20, p + 20 + len);
        if (type === 3) {
          const front = url(image);
          if (front) return front;
        }
        if (type === 0 || type === 18) fallback ??= url(image);
      }
      if (block[0] & 128) break;
      i += n;
    }
    return fallback;
  }
  return readTag(file, header);
}
async function readTag(file: Blob, header?: Uint8Array) {
  header ??= await read(file, 0, 10);
  if (text(header, 0, 3) !== "ID3") return null;
  const n = size7(header, 6);
  if (!n || n > MAX_TAG || n + 10 > file.size || (header[5] & 64 && n < 4))
    return null;
  return id3(await read(file, 10, n), header[3], header[5]);
}

// Share pending reads across deck and library requests. Cap retained data
// URLs by both count and length. Retry missing file permissions on next use.
export function coverCache(local: (id: string) => Promise<Blob>) {
  const cache = new Map<string, Promise<string | null>>();
  let chars = 0;
  const sizes = new Map<string, number>();
  function forget(id: string) {
    chars -= sizes.get(id) ?? 0;
    sizes.delete(id);
    cache.delete(id);
  }
  function cover(id: string) {
    const hit = cache.get(id);
    if (hit) return hit;
    const result = local(id)
      .then(embeddedCover)
      .then((value) => {
        if (cache.get(id) === result) {
          const size = value?.length ?? 0;
          sizes.set(id, size);
          chars += size;
          while (chars > 8_000_000) forget(cache.keys().next().value!);
        }
        return value;
      })
      .catch(() => {
        if (cache.get(id) === result) forget(id);
        return null;
      });
    if (cache.size >= 64) forget(cache.keys().next().value!);
    cache.set(id, result);
    return result;
  }
  return Object.assign(cover, { forget });
}
