import type { DeckView } from "./room";

export type RadioFrame = {
  channels: {
    title: string | null;
    artist: string | null;
    until: number;
    bars: number;
    label: string;
  }[];
  history: number[];
};

function clamp(level: number) {
  return Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
}

export function meterBars(level: number) {
  const peak = clamp(level);
  if (peak <= 0.001) return 0;
  return Math.max(1, Math.round(17 * (1 + Math.log10(peak) / 3)));
}

// The listener receives post-fader peaks every 100 ms. Bridge the gaps between
// beats in the label only. A silent channel could be in a breakdown or faded out.
export function radioFrame(
  previous: RadioFrame | undefined,
  decks: DeckView[],
  peak: number,
  now: number,
): RadioFrame {
  return {
    channels: decks.map(({ title, artist, playing, level }, i) => {
      const before = previous?.channels[i];
      const bars = playing ? meterBars(level) : 0;
      const until = bars
        ? now + 450
        : playing && before?.title === title && before.artist === artist
          ? before.until
          : 0;
      return {
        title,
        artist,
        bars,
        until,
        label: !playing
          ? "Paused"
          : until > now
            ? "In mix"
            : "Playing · No signal",
      };
    }),
    history: [...(previous?.history.slice(-99) ?? []), clamp(peak)],
  };
}

export function trackTitle(title: string, artist: string | null) {
  const prefix = artist?.trim();
  if (
    !prefix ||
    title.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()
  )
    return title;
  const rest = title.slice(prefix.length);
  return /^\s+-\s+/.test(rest) ? rest.replace(/^\s+-\s+/, "") || title : title;
}
