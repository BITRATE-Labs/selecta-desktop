import type { Deck, Song, PhraseMarker } from "./api";
import { isDrop } from "./drop-timing.ts";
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

type Name = "Intro" | "Build" | "Drop" | "Break" | "Outro";
type Section = {
  name: Name;
  start: number;
  end: number;
  // Where its phrases start. A half line cuts a full phrase in two.
  lines: { at: number; half: boolean }[];
};
// Hype and unnamed phrases belong to the section around them.
const names: Partial<Record<PhraseMarker["kind"], Name>> = {
  intro: "Intro",
  build: "Build",
  break: "Break",
  outro: "Outro",
};
// Analysis marks no build. It is the last full phrase before a drop, or
// the hype alone when that phrase opens the intro or break itself.
function buildStart(rows: Phrase[], i: number, start: number, beat: number) {
  const hype = rows[i - 1]?.kind === "hype" ? rows[i - 1].at : 0;
  return [phraseStart(rows, rows[i].at, 1, beat) ?? 0, hype].find(
    (at) => at > start,
  );
}

export function sections(
  rows: Phrase[],
  length: number,
  beat: number,
): Section[] {
  if (!rows.length || !(beat > 0)) return [];
  const starts: { name: Name; start: number }[] = [{ name: "Intro", start: 0 }];
  for (const [i, p] of rows.entries()) {
    const { name: last, start } = starts.at(-1)!;
    const name = isDrop(p) ? "Drop" : names[p.kind];
    if (!name || name === last) continue;
    if (name === "Drop" && (last === "Intro" || last === "Break")) {
      const build = buildStart(rows, i, start, beat);
      if (build) starts.push({ name: "Build", start: build });
    }
    starts.push({ name, start: p.at });
  }
  // Nor an outro. It is the break that no drop follows.
  const last = starts.at(-1)!;
  if (
    last.name === "Break" &&
    starts.at(-2)?.name === "Drop" &&
    rows.some((p) => p.at === last.start && p.origin === "detected")
  )
    last.name = "Outro";
  return starts
    .map((s, i) => ({ ...s, end: starts[i + 1]?.start ?? length }))
    .filter((s) => s.end > s.start)
    .map((s) => ({ ...s, lines: phraseLines(rows, s.start, s.end, beat) }));
}
// Count from the last marker, not only from the section's start: in many drops
// the lines sit 32 beats off it. Gaps are filled, and nothing crosses the end.
// A guessed line gives way to a real marker or section less than 28 beats on.
function phraseLines(rows: Phrase[], start: number, end: number, beat: number) {
  const near = slack * beat,
    short = (full / 2 - slack) * beat;
  const marks = rows.filter(
    (p, i) =>
      p.at > start + near &&
      p.at < end - near &&
      !(p.origin === "estimated" && rows[i + 1]?.at - p.at < short - 1),
  );
  const halves =
    marks.length > 1 &&
    marks.every(
      (p, i) => p.at - (marks[i - 1]?.at ?? start) <= (full / 2) * beat + near,
    );
  function nextLine(ahead: Phrase[], due: number) {
    return (
      ahead.find(isDrop)?.at ??
      ahead.find((p) => p.at >= due - near)?.at ??
      (Math.abs(end - due) <= near ? end : ahead[0]?.at) ??
      rows.find(
        (p) =>
          p.origin !== "estimated" &&
          p.at > due &&
          p.at <= Math.min(end, due + short - 1),
      )?.at ??
      Math.round(due)
    );
  }
  const lines = [{ at: start, half: false }];
  for (let at = start; at < end - near;) {
    const due = at + full * beat;
    const ahead = marks.filter((p) => p.at > at + near && p.at <= due + near);
    const next = nextLine(ahead, due);
    const inside = ahead.filter((p) => p.at < next).map((p) => p.at);
    if (halves && !inside.length && next >= due - near)
      inside.push(Math.round(at + (full / 2) * beat));
    for (const at of [...inside, next])
      if (at < end - near) lines.push({ at, half: at !== next });
    at = next;
  }
  return lines;
}
// Which section a position is in, and which phrase of it: Drop, 2 of 4.
export function sectionAt(parts: Section[], at: number) {
  const here = parts.find((s) => at < s.end);
  const lines = here?.lines.filter((l) => !l.half);
  return (
    here &&
    lines && {
      ...here,
      phrase: lines.filter((l) => l.at <= at).length,
      of: lines.length,
    }
  );
}
export function nextLine(
  rows: Phrase[],
  from: number,
  length: number,
  beat: number,
) {
  return sections(rows, length, beat)
    .flatMap((s) => s.lines)
    .find((l) => !l.half && l.at >= from)?.at;
}
