export type CoverSize = "list" | "deck" | "stage";
const edges = { list: 64, deck: 256, stage: 768 };

// Reject excessive dimensions before creating a bitmap. Tag headers can omit
// dimensions or disagree with the actual picture.
function jpeg(b: Uint8Array, data: DataView) {
  for (let i = 2; i + 8 < b.length && b[i] === 255;) {
    const marker = b[++i];
    i++;
    if (marker === 255) {
      i--;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break;
    const len = data.getUint16(i);
    if (len < 2 || i + len > b.length) break;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker) &&
      len >= 8
    )
      return [data.getUint16(i + 5), data.getUint16(i + 3)];
    i += len;
  }
}

function webp(b: Uint8Array, d: DataView) {
  const format = d.getUint32(12);
  if (format === 0x56503858)
    return [
      1 + (d.getUint32(24, true) & 0xffffff),
      1 + (d.getUint32(26, true) >>> 8),
    ];
  if (format === 0x5650384c && b[20] === 0x2f) {
    const n = d.getUint32(21, true);
    return [1 + (n & 0x3fff), 1 + ((n >>> 14) & 0x3fff)];
  }
  if (format === 0x56503820)
    return [d.getUint16(26, true) & 0x3fff, d.getUint16(28, true) & 0x3fff];
}

export function dimensions(bytes: Uint8Array, type: string, size: CoverSize) {
  if (bytes.length < 30) return;
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dim =
    type === "jpeg"
      ? jpeg(bytes, d)
      : type === "png"
        ? [d.getUint32(16), d.getUint32(20)]
        : webp(bytes, d);
  if (!dim) return;
  const [w, h] = dim;
  if (!w || !h || Math.max(w, h) > 8192 || w * h > 24_000_000) return;
  const ratio = Math.min(1, edges[size] / Math.max(w, h));
  return {
    width: Math.max(1, Math.round(w * ratio)),
    height: Math.max(1, Math.round(h * ratio)),
  };
}

export async function preview(
  bytes: Uint8Array,
  type: string,
  size: CoverSize,
) {
  const fit = dimensions(bytes, type, size);
  if (!fit) return null;
  const img = await createImageBitmap(
    new Blob([new Uint8Array(bytes)], { type: "image/" + type }),
    { resizeWidth: fit.width, resizeHeight: fit.height, resizeQuality: "high" },
  );
  try {
    const canvas = document.createElement("canvas");
    canvas.width = fit.width;
    canvas.height = fit.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, fit.width, fit.height);
    return canvas.toDataURL("image/webp", 0.86);
  } finally {
    img.close();
  }
}
