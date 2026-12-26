// At normal speed a beat jump can leave the needle between PCM frames. The
// v4 playback contract uses a 48-sample Blackman-windowed sinc at that point.
// Evaluate it directly in double precision, with no phase table or DSP code.
// Old recordings used the straight line between the two adjacent frames.
export function expectedSource(wav, start, at, channel, version) {
  const left = Math.floor(at);
  const fraction = at - left;
  const last = (wav.length - start) / 4 - 1;
  const readAt = (i) =>
    wav.readInt16LE(start + Math.max(0, Math.min(last, i)) * 4 + channel * 2) /
    32768;
  if (!fraction) return readAt(left);
  if (version < 4)
    return readAt(left) * (1 - fraction) + readAt(left + 1) * fraction;
  let total = 0,
    value = 0;
  for (let frame = left - 23; frame <= left + 24; frame++) {
    const z = (at - frame) * Math.PI;
    const window = 0.42 + 0.5 * Math.cos(z / 24) + 0.08 * Math.cos(z / 12);
    const weight = (window * Math.sin(z)) / z;
    total += weight;
    value += weight * readAt(frame);
  }
  return value / total;
}
