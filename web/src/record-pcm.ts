// Write little-endian stereo PCM in render order. The final block can be short.
export function stereo(
  view: DataView,
  offset: number,
  left: Float32Array,
  right: Float32Array,
) {
  for (let i = 0; i < left.length; ++i) {
    view.setInt16(offset, sample(left[i]), true);
    view.setInt16(offset + 2, sample(right[i]), true);
    offset += 4;
  }
  return offset;
}
function sample(value: number) {
  return Math.min(32767, Math.max(-32768, Math.round(value * 32768)));
}

export function wav(rate: number, parts: Blob[]) {
  const size = parts.reduce((n, p) => n + p.size, 0);
  if (size + 36 > 0xffffffff)
    throw Error("This recording is too long for a WAV file.");
  const header = new DataView(new ArrayBuffer(44));
  header.setUint32(0, 0x52494646);
  header.setUint32(4, 36 + size, true);
  header.setUint32(8, 0x57415645);
  header.setUint32(12, 0x666d7420);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 2, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * 4, true);
  header.setUint16(32, 4, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461);
  header.setUint32(40, size, true);
  return new Blob([header, ...parts], { type: "audio/wav" });
}
