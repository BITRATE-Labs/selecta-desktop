// Mixer channels are floating point. Give the trim and EQ room above unity.
// The master and headphone outputs keep their own calibrated -48..0 dB scale.
export function channelHeight(db: number) {
  if (db <= -48) return 0;
  if (db <= -24) return ((db + 48) * 0.28) / 24;
  if (db <= 0) return 0.28 + ((db + 24) * 0.52) / 24;
  return Math.min(1, 0.8 + db / 30);
}
export function meterHeight(sample: number, channel: boolean) {
  if (!(sample > 0)) return 0;
  const dB = 20 * Math.log10(sample);
  return channel ? channelHeight(dB) : Math.min(1, Math.max(0, 1 + dB / 48));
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
    ? [-24, -12, -6, -3, 0, 3, 6]
    : [-24, -12, -9, -6, -2, 0];
  let prior = 0;
  return limits.map((db, i) => {
    const next = channel ? channelHeight(db) : 1 + db / 48;
    const band = { color: colors[i], size: next - prior };
    prior = next;
    return band;
  });
}
const warning = channelHeight(0);
const hot = channelHeight(3);
const near = channelHeight(-6);
export function peakColor(level: number, channel: boolean) {
  if (!channel) return level >= 1 ? colors[6] : "transparent";
  return level >= hot
    ? colors[6]
    : level > warning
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
