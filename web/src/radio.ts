import type { DeckView, RoomView } from "./room";
import type { Levels } from "../../src/api";
import { anchor, position, type Anchor } from "../../src/transport-view.ts";

// The listener's songs on the mixer clock (src/listen-waves.tsx). A view
// arrives ten times a second; the desktop's anchor steadies them. `heard` is
// when its frame reaches the speakers.
type Moving = Pick<RoomView, "frame" | "master" | "decks">;
export type Mix = Anchor & { view: Moving };
export function follow(
  previous: Mix | undefined,
  view: Moving,
  heard: number,
): Mix {
  const levels = { master: view.master } as Levels;
  const packet = { at: view.frame, decks: view.decks, levels };
  return { ...anchor(previous, packet, heard), view };
}
export function audible(mix: Mix | undefined, t: number) {
  if (!mix || t - mix.when > 600) return;
  return {
    master: mix.view.master,
    decks: mix.view.decks.map((d, i) => ({
      id: d.length ? d.id : "",
      playing: d.playing,
      level: d.level,
      length: d.length,
      pos: position(d, t - mix.when, d.length, mix.history?.[i]),
    })),
  };
}
export function songOf(decks: DeckView[], id: string) {
  const d = decks.find((d) => d.id === id && d.card === id);
  return d && { title: trackTitle(d.title ?? "", d.artist), artist: d.artist };
}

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
