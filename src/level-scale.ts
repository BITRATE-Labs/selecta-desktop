// Channel processing uses floating point. Reconstructed peaks can pass
// 0 dBFS at unity, well before the output bus. Leave room for trim and EQ.
// This changes only the channel display. Master and phones keep -48..0.
const channelTop = 8;
const channelPeakRed = 5.5;
const channelAverageRed = -0.5;
export function channelHeight(db: number) {
  return Math.min(1, Math.max(0, (db + 45) / (45 + channelTop)));
}
const outputHeight = (db: number) => Math.min(1, Math.max(0, 1 + db / 48));
export function meterHeight(sample: number, channel: boolean) {
  if (!(sample > 0)) return 0;
  const dB = 20 * Math.log10(sample);
  return channel ? channelHeight(dB) : outputHeight(dB);
}

const colors = [
  "#34b887",
  "#4ad398",
  "#90d77e",
  "#d8d365",
  "#f2ba55",
  "#f58c45",
  "#ff5759",
];
export function meterBands(channel: boolean, peakOnly = false) {
  // The body usually shows 80 ms RMS. On old recordings with peaks only,
  // match the peak line so neither half gives a false red indication.
  const limits = !channel
    ? [-24, -12, -9, -6, -2, 0]
    : peakOnly
      ? [-30, -18, -12, -6, -1, channelPeakRed, channelTop]
      : [-30, -18, -12, -8, -6, channelAverageRed, channelTop];
  let prior = 0;
  return limits.map((db, i) => {
    const next = channel ? channelHeight(db) : outputHeight(db);
    const band = { color: colors[i], size: next - prior };
    prior = next;
    return band;
  });
}
// Yellow, orange and red thresholds in dB, independent of the RMS bar.
const marks = {
  channel: [-6, -1, channelPeakRed].map(channelHeight),
  output: [-9, -2, 0].map(outputHeight),
};
export function peakColor(level: number, channel: boolean) {
  const [near, warning, hot] = channel ? marks.channel : marks.output;
  // With no signal the line rests just outside the meter. Keep it unpainted
  // so its anti-aliased edge can't show there.
  return !(level > 0)
    ? "transparent"
    : level >= hot
      ? colors[6]
      : level >= warning
        ? "#ff9f50"
        : level >= near
          ? "#ffe090"
          : "#a2f6ce";
}
