// Equal dB steps stay equally spaced. Channel meters run from -45 to
// +3 dBFS: full scale sits 15/16 of the way up and the top 3 dB show boosts
// from trim and EQ. The bar is short-term RMS, so its colour bands are set
// for average level, about 8 dB under the peaks of a loud master. The peak
// line is coloured by its own peak thresholds instead.
// The master and headphone outputs keep their own calibrated -48..0 dB scale.
export function channelHeight(db: number) {
  return Math.min(1, Math.max(0, (db + 45) / 48));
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
export function meterBands(channel: boolean) {
  const limits = channel
    ? [-30, -18, -12, -7, -5, -3, 3]
    : [-24, -12, -9, -6, -2, 0];
  let prior = 0;
  return limits.map((db, i) => {
    const next = channel ? channelHeight(db) : outputHeight(db);
    const band = { color: colors[i], size: next - prior };
    prior = next;
    return band;
  });
}
// Peak line thresholds: [yellow, orange, red] in dB. A channel peak turns
// red past full scale. The master's follow its own bands and clip at 0 dB.
const marks = {
  channel: [-6, -1, 0].map(channelHeight),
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
export function markerPosition(level: number, horizontal: boolean) {
  const offset = ((1 - level) * 100).toFixed(3);
  return horizontal
    ? "translateX(-" + offset + "%)"
    : "translateY(" + offset + "%)";
}
