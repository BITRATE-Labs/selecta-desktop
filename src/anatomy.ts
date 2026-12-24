import type { Deck, Song, PhraseMarker } from "./api";
export type Phrase = PhraseMarker;
const full = 64,
  slack = 4;
// A resolved empty map is authoritative, including in room and replay views.
export function anatomy(
  song: Song | undefined,
  deck: Pick<Deck, "id" | "marks" | "length" | "has_grid">,
  hz: number,
): PhraseMarker[] {
  if (!deck.length || hz <= 0) return [];
  return song?.phrases ?? [];
}
// Count complete phrases, carrying any shorter lead-in along with them.
// A cut that starts halfway through a build may have no full phrase.
export function phraseStart(
  rows: Phrase[],
  dropAt: number,
  count: number,
  beat: number,
): number | undefined {
  if (!(beat > 0) || !Number.isInteger(count) || count < 0) return;
  if (!count) return dropAt;
  let end = dropAt;
  for (let i = rows.length - 1; i >= 0; i--) {
    const p = rows[i];
    if (p.at >= end) continue;
    if (
      p.kind !== "hype" &&
      end - p.at >= (full - slack) * beat - 1 &&
      --count === 0
    )
      return p.at;
    end = p.at;
  }
}
