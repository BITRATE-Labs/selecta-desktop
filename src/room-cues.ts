import type { Song, AutoCue } from "./api";

const origins = {
  rekordbox: "Rekordbox grid for this file",
  provider: "Rekordbox Beatport grid. No timing shift applied.",
  rebased: "Rekordbox Beatport grid adjusted for the local copy",
  selecta: "Grid detected by Selecta",
  manual: "Manually adjusted grid",
  linked: "Grid from a linked library",
};
export type GridOrigin = keyof typeof origins;
export function gridOrigin(song: Song): GridOrigin | undefined {
  if ("roomGrid" in song) return song.roomGrid;
  if (song.mine?.pinned?.includes("grid")) return "manual";
  const source = song.meta?.SelectaGridSource;
  if (source && Object.hasOwn(origins, source)) return source as GridOrigin;
  return song.source?.tempos?.length ? "linked" : undefined;
}
export function gridHint(song: Song | undefined, confirmed?: boolean) {
  if (confirmed === false) return "Tempo only. No confirmed downbeat.";
  const origin = song && gridOrigin(song);
  return origin ? origins[origin] : "Grid source unknown";
}
export type DeckCues = {
  grid_origin?: GridOrigin;
  saved: [number, number | null, number | null][];
  auto: [number, AutoCue["kind"], number | null][];
};

export function cueSnapshot(song: Song): DeckCues {
  const own = song.mine?.cues ?? [];
  const hidden = new Set(song.mine?.hidden);
  const slots = new Set(own.map((c) => c.slot));
  const linked = (song.source?.cues ?? []).filter(
    (c) => !hidden.has(c.key) && (c.slot == null || !slots.has(c.slot)),
  );
  return {
    ...(gridOrigin(song) && { grid_origin: gridOrigin(song) }),
    saved: [...own, ...linked]
      .filter((c) => c.slot == null || (c.slot >= 0 && c.slot < 8))
      .slice(0, 128)
      .map((c) => [
        c.at,
        c.slot ?? null,
        c.end != null && c.end > c.at ? c.end : null,
      ]),
    auto: (song.suggestions ?? [])
      .slice(0, 128)
      .map((c) => [c.at, c.kind, c.bass_at ?? null]),
  };
}

// Use a deck-only view. Never write another DJ's pins to the local library.
export function withRoomCues(song: Song, points: DeckCues): Song {
  return {
    ...song,
    mine: undefined,
    roomGrid: points.grid_origin,
    source: {
      fields: {},
      markers: [],
      tempos: [],
      issue: "",
      cues: points.saved.map(([at, slot, end], i) => ({
        at,
        slot,
        end,
        name: "",
        kind: end == null ? "cue" : "loop",
        key: "room-" + i,
      })),
    },
    suggestions: points.auto.map(([at, kind, bass]) => ({
      at,
      kind,
      bass_at: bass ?? undefined,
    })),
  };
}
