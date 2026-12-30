import type { Deck, Song, PhraseMarker } from "./api";
import { ownFirst } from "./markers.ts";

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
  if (song.mine?.selecta_grid) return "selecta";
  if (song.mine?.pinned?.includes("grid")) return "manual";
  const source = song.meta?.SelectaGridSource;
  if (source && Object.hasOwn(origins, source)) return source as GridOrigin;
  return song.source?.tempos?.length ? "linked" : undefined;
}
export function gridHint(song: Song | undefined, confirmed?: boolean) {
  if (confirmed === false && song?.meta?.GridAnalysis?.startsWith("uncertain"))
    return (
      (song.tagged ? "Tempo only. " : "") +
      "Beatgrid uncertain. Set the first beat in Grid & cues."
    );
  if (confirmed === false)
    return song?.tagged === false
      ? "No BPM yet"
      : "Tempo only. No confirmed downbeat.";
  const origin = song && gridOrigin(song);
  return origin ? origins[origin] : "Grid source unknown";
}
export type DeckCues = {
  grid_origin?: GridOrigin;
  saved: [number, number | null, number | null][];
  phrases?: PhraseMarker[];
  primary_drop?: number;
};

function priority(marker: PhraseMarker) {
  if (marker.origin === "manual") return 0;
  if (marker.kind === "drop") return 1;
  return marker.origin === "estimated" ? 3 : 2;
}

function limited(phrases: PhraseMarker[]) {
  if (phrases.length <= 1024) return phrases;
  return [...phrases]
    .sort((a, b) => priority(a) - priority(b))
    .slice(0, 1024)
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
  const { grid_origin, saved, phrases, primary_drop } = received;
  return (
    outgoing ===
    JSON.stringify({
      grid_origin,
      saved,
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

function savedCues(song: Song) {
  // A dual cue has two jobs on the existing room wire. Only these three
  // fields travel. The supplier's labels, looks and notes stay local.
  const saved: DeckCues["saved"] = [];
  for (const c of ownFirst(song)) {
    const end = c.end != null && c.end > c.at ? c.end : null;
    if (c.slot != null && c.slot >= 0 && c.slot < 8)
      saved.push([c.at, c.slot, end]);
    if (c.memory) saved.push([c.at, null, end]);
    if (saved.length >= 128) break;
  }
  return saved.slice(0, 128);
}

export function cueSnapshot(song: Song): DeckCues {
  const phrases = song.phrases && limited(song.phrases).map(marker);
  const primary_drop = phrases && primary(phrases, song.primary_drop);
  const origin = gridOrigin(song);
  return {
    ...(origin && { grid_origin: origin }),
    saved: savedCues(song),
    ...(phrases && { phrases }),
    ...(primary_drop != null && { primary_drop }),
  };
}

// Use a deck-only view. Never write another DJ's pins to the local library.
export function withRoomCues(
  song: Song,
  points?: DeckCues,
  deck?: Pick<Deck, "marks" | "has_grid" | "no_tempo">,
): Song {
  const phrases = points?.phrases;
  return {
    ...song,
    // This exact file may have been tagged or analyzed differently here.
    // Show the same timing as the room transport, even before cues arrive.
    ...(deck && {
      marks: deck.marks,
      onGrid: !!deck.has_grid,
      has_grid: !!deck.has_grid,
      tagged: !deck.no_tempo,
    }),
    mine: undefined,
    notes: undefined,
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
    linked_cues: undefined,
    phrase_review: undefined,
    phraseReadOnly: true,
  };
}
