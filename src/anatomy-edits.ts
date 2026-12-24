import type { PhraseMarker, PhraseOverride, Song } from "./api";
import { nearestBeat } from "./editor-time.ts";

export const kinds = [
  "phrase",
  "drop",
  "intro",
  "build",
  "hype",
  "break",
  "outro",
] as const;

export function reviseMarker(
  edits: PhraseOverride[],
  original: PhraseMarker | undefined,
  replacement: PhraseMarker | undefined,
): PhraseOverride[] {
  const old = original && edits.find((e) => e.replacement?.at === original.at);
  const anchor = old
    ? old.original
    : original && { at: original.at, kind: original.kind };
  const next = edits.filter((e) => e !== old);
  if (anchor || replacement)
    next.push({
      ...(anchor && { original: anchor }),
      ...(replacement && { replacement: { ...replacement, origin: "manual" } }),
    });
  return next;
}

export function movePhrase(
  edits: PhraseOverride[],
  rows: PhraseMarker[],
  index: number,
  at: number,
  beat: number,
  length: number,
) {
  const row = rows[index],
    previous = rows[index - 1],
    next = rows[index + 1]?.at ?? length;
  if (
    !row ||
    !(beat > 0) ||
    !Number.isSafeInteger(at) ||
    at < 0 ||
    at === row.at ||
    at >= next ||
    (previous && at <= (previous.bass_at ?? previous.at))
  )
    return;
  const moved = { ...row, at };
  if (row.bass_at != null) {
    moved.bass_at = at + (row.bass_at - row.at);
    if (moved.bass_at >= next) return;
  }
  return reviseMarker(edits, row, moved);
}

// Work from the saved positions on every preview so toggling and nudging never compound.
export function gridMarkerDraft(
  edits: PhraseOverride[],
  grid: number,
  beat: number,
  length: number,
) {
  let count = 0,
    blocked = false;
  const shifted = edits.map((e) => {
    const p = e.replacement;
    if (!p) return e;
    const at = nearestBeat(p.at, grid, beat, length);
    if (at === p.at) return e;
    count++;
    const replacement = { ...p, at };
    if (p.bass_at != null) replacement.bass_at = at + p.bass_at - p.at;
    return { ...e, replacement };
  });
  const moved = shifted
    .flatMap((e) => (e.replacement ? [e.replacement] : []))
    .sort((a, b) => a.at - b.at);
  blocked = moved.some(
    (p, i) => (p.bass_at ?? p.at) >= (moved[i + 1]?.at ?? length),
  );
  return { count, edits: shifted, blocked };
}

export function legacyPhrases(
  raw: string,
  length: number,
): PhraseOverride[] | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const edits: PhraseOverride[] = [];
    for (const row of parsed) {
      if (
        !row ||
        !Number.isSafeInteger(row.at) ||
        row.at < 0 ||
        row.at >= length
      )
        return;
      if (row.kind === "remove") {
        edits.push({ original: { at: row.at } });
        continue;
      }
      if (!kinds.includes(row.kind)) return;
      if (
        row.bass != null &&
        (row.kind !== "drop" ||
          !Number.isSafeInteger(row.bass) ||
          row.bass <= row.at ||
          row.bass >= length)
      )
        return;
      edits.push({
        replacement: {
          at: row.at,
          kind: row.kind,
          origin: "manual",
          ...(row.bass != null && { bass_at: row.bass }),
        },
      });
    }
    return edits;
  } catch {
    return;
  }
}

export function includeLegacyDrop(
  edits: PhraseOverride[],
  drop: number,
  beat: number,
  rows: PhraseMarker[] = [],
) {
  if (
    !(drop > 0) ||
    edits.some(
      (e) => Math.abs((e.replacement ?? e.original)!.at - drop) <= beat,
    )
  )
    return edits;
  const bass = rows.find((p) => p.kind === "drop" && p.at === drop)?.bass_at;
  return [
    ...edits,
    {
      replacement: {
        at: drop,
        kind: "drop" as const,
        origin: "manual" as const,
        ...(bass != null && { bass_at: bass }),
      },
    },
  ];
}

export function trackOverrides(
  song: Song | undefined,
  drop: number,
  beat: number,
) {
  if (!song || song.phraseReadOnly || "roomGrid" in song) return [];
  return song.mine?.phrases ?? includeLegacyDrop([], drop, beat, song.phrases);
}

export function previewMarkers(
  markers: PhraseMarker[] | undefined,
  selected: PhraseOverride[],
  delta: number | undefined,
  length: number,
) {
  const confirmed = selected.flatMap((e) =>
    e.replacement ? [e.replacement] : [],
  );
  const projected =
    delta == null
      ? []
      : (markers ?? [])
          .filter(
            (p) =>
              p.origin !== "manual" &&
              !selected.some(
                (e) =>
                  e.original &&
                  (e.original.at === p.at || e.original.at === p.at + delta) &&
                  (!e.original.kind || e.original.kind === p.kind),
              ),
          )
          .map((p) => ({
            ...p,
            at: p.at + delta,
            ...(p.bass_at != null && { bass_at: p.bass_at + delta }),
          }))
          .filter(
            (p) =>
              p.at >= 0 &&
              p.at < length &&
              !confirmed.some((c) => c.at === p.at),
          );
  return [...projected, ...confirmed].sort((a, b) => a.at - b.at);
}

export type MarkerDraft = {
  edits: PhraseOverride[];
  primary: number | null;
  anchor: number | null;
};
export type MoveScope = "one" | "following" | "all";

// Work from one snapshot. A shifted marker may land exactly on another
// marker's old frame, so don't apply a series of single-marker edits.
export function shiftMarkers(
  draft: MarkerDraft,
  rows: PhraseMarker[],
  index: number,
  at: number,
  length: number,
  scope: MoveScope,
): MarkerDraft | undefined {
  const row = rows[index];
  if (!row || !Number.isSafeInteger(at) || at === row.at) return;
  const by = at - row.at;
  const first = scope === "all" ? 0 : index;
  let end = scope === "one" ? index + 1 : rows.length;
  if (scope === "following") {
    const stop = rows.findIndex((p, i) => i > index && p.origin === "manual");
    if (stop >= 0) end = stop;
  }
  const left = rows[first - 1],
    last = rows[end - 1];
  if (
    rows[first].at + by <= (left?.bass_at ?? left?.at ?? -1) ||
    (last.bass_at ?? last.at) + by >= (rows[end]?.at ?? length)
  )
    return;
  const batch = rows.slice(first, end);
  const moving = new Set(batch.map((p) => p.at));
  const saved = new Map(draft.edits.map((e) => [e.replacement?.at, e]));
  const edits = draft.edits.filter(
    (e) => !e.replacement || !moving.has(e.replacement.at),
  );
  for (const p of batch) {
    const prior = saved.get(p.at);
    const original = prior ? prior.original : { at: p.at, kind: p.kind };
    edits.push({
      ...(original && { original }),
      replacement: {
        ...p,
        at: p.at + by,
        origin: "manual",
        ...(p.bass_at != null && { bass_at: p.bass_at + by }),
      },
    });
  }
  // An estimate normally counts forward from the preceding observation.
  // Keep the next boundary in place for a single-marker correction.
  const next = rows[end];
  if (scope === "one" && next?.origin === "estimated") {
    edits.push({
      original: { at: next.at, kind: next.kind },
      replacement: { ...next, origin: "manual" },
    });
  }
  const shift = (frame: number | null) =>
    frame != null && moving.has(frame) ? frame + by : frame;
  return { edits, primary: shift(draft.primary), anchor: shift(draft.anchor) };
}
