import type { Song, PhraseMarker } from "./api";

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
  auto: [number, "intro" | "drop" | "break" | "change", number | null][];
  phrases?: PhraseMarker[];
  primary_drop?: number;
};

function priority(marker: PhraseMarker) {
  if (marker.origin === "manual") return 0;
  if (marker.kind === "drop") return 1;
  return marker.origin === "estimated" ? 3 : 2;
}

function limited(phrases: PhraseMarker[], count: number) {
  if (phrases.length <= count) return phrases;
  return [...phrases]
    .sort((a, b) => priority(a) - priority(b))
    .slice(0, count)
    .sort((a, b) => a.at - b.at);
}

// Keep field order stable when comparing a JS publication with a Rust echo.
// Only performance data is permitted, even if the editor adds fields.
function marker({ at, kind, bass_at, origin }: PhraseMarker): PhraseMarker {
  return { at, kind, ...(bass_at != null && { bass_at }), origin };
}

export function roomCuesMatch(
  outgoing: string | undefined,
  received?: DeckCues,
) {
  if (!received) return !outgoing;
  const { grid_origin, saved, auto, phrases, primary_drop } = received;
  return (
    outgoing ===
    JSON.stringify({
      grid_origin,
      saved,
      auto,
      phrases: phrases?.map(marker),
      primary_drop,
    })
  );
}

function primary(phrases: PhraseMarker[], selected?: number | null) {
  const drops = phrases.filter(
    (p) => p.kind === "drop" && p.origin !== "estimated",
  );
  return drops.find((p) => p.at === selected)?.at ?? drops[0]?.at;
}

export function cueSnapshot(song: Song, minor = 14): DeckCues {
  const phrases =
    minor >= 14 && song.phrases
      ? limited(song.phrases, 1024).map(marker)
      : undefined;
  const primary_drop = phrases && primary(phrases, song.primary_drop);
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
    auto:
      minor >= 14
        ? []
        : limited(song.phrases ?? [], 128).map(({ at, kind, bass_at }) => [
            at,
            kind === "intro" || kind === "break" || kind === "drop"
              ? kind
              : "change",
            bass_at ?? null,
          ]),
    ...(phrases && { phrases }),
    ...(primary_drop != null && { primary_drop }),
  };
}

// Use a deck-only view. Never write another DJ's pins to the local library.
export function withRoomCues(song: Song, points?: DeckCues): Song {
  const phrases: PhraseMarker[] | undefined =
    points?.phrases ??
    points?.auto.map(([at, kind, bass]) => ({
      at,
      kind: kind === "change" ? "phrase" : kind,
      ...(bass != null && { bass_at: bass }),
      origin: "detected" as const,
    }));
  return {
    ...song,
    mine: undefined,
    roomGrid: points?.grid_origin,
    source: {
      fields: {},
      markers: [],
      tempos: [],
      issue: "",
      cues: (points?.saved ?? []).map(([at, slot, end], i) => ({
        at,
        slot,
        end,
        name: "",
        kind: end == null ? "cue" : "loop",
        key: "room-" + i,
      })),
    },
    phrases,
    primary_drop: phrases && (primary(phrases, points?.primary_drop) ?? null),
    analysis: undefined,
    phrase_review: undefined,
    phraseReadOnly: true,
  };
}
