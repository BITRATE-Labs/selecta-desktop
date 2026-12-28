import { localStorage } from "./window-storage.ts";
import type { Review } from "./api";
type Pair = [string, string];
type Overlap = { a: string; b: string; start: number; end: number };
export type SetDraft = {
  frames: number;
  start: number;
  end: number;
  mode: "Review" | "Practice" | "Performance";
  gap: number;
  edge: number;
  minimum: number;
  accepted: string[];
};
type Saved = SetDraft & { name: string; pairs: Pair[]; tracks?: string[] };
const storage = "selecta-reviewed-sets-v1";
export function overlapKey({ a, b, start, end }: Overlap) {
  return JSON.stringify([a, b, start, end]);
}
export function readSets(db: Pick<Storage, "getItem"> = localStorage): Saved[] {
  const rows = JSON.parse(db.getItem(storage) ?? "[]");
  if (
    !Array.isArray(rows) ||
    !rows.every(
      (r) =>
        r &&
        typeof r.name === "string" &&
        ["Review", "Practice", "Performance"].includes(r.mode) &&
        [r.frames, r.start, r.end, r.gap, r.edge, r.minimum].every(
          Number.isSafeInteger,
        ) &&
        r.start >= 0 &&
        r.end <= r.frames &&
        r.start < r.end &&
        r.gap >= 1 &&
        r.minimum >= 1 &&
        r.edge >= 0 &&
        Array.isArray(r.accepted) &&
        r.accepted.every((k: unknown) => typeof k === "string") &&
        Array.isArray(r.pairs) &&
        (r.tracks === undefined ||
          (Array.isArray(r.tracks) &&
            r.tracks.every((id: unknown) => typeof id === "string"))) &&
        r.pairs.every(
          (p: unknown) =>
            Array.isArray(p) &&
            p.length === 2 &&
            p.every((id) => typeof id === "string"),
        ),
    )
  )
    throw new Error("Can't read saved sets.");
  return rows;
}
export function initialSet(
  meta: Pick<Review, "name" | "info">,
  rows: Saved[],
): SetDraft {
  const frames = meta.info.frames;
  const saved = rows.find((s) => s.name === meta.name && s.frames === frames);
  if (saved) return saved;
  return {
    frames,
    start: 0,
    end: frames,
    mode: "Review",
    gap: 10,
    edge: 30,
    minimum: 16,
    accepted: [],
  };
}
export function learnedPairs(rows: Saved[]) {
  const pairs = new Map<string, Pair>();
  for (const r of rows)
    if (r.mode !== "Practice")
      for (const p of r.pairs) pairs.set(JSON.stringify(p), p);
  return [...pairs.values()];
}
const listeners = new Set<() => void>();
export function listeningHistory(rows: Saved[]) {
  const practiced = new Set<string>();
  const performed = new Set<string>();
  const livePairs = new Map<string, Map<string, number>>();
  const practicePairs = new Map<string, Map<string, number>>();
  for (const row of rows) {
    if (row.mode === "Review") continue;
    const into = row.mode === "Performance" ? performed : practiced;
    for (const id of row.tracks ?? row.pairs.flat()) into.add(id);
    const index = row.mode === "Performance" ? livePairs : practicePairs;
    // Count distinct sets. Repeated passages and swapped decks are one vote.
    const seen = new Set<string>();
    for (const [a, b] of row.pairs) {
      const key = JSON.stringify(a < b ? [a, b] : [b, a]);
      if (a === b || seen.has(key)) continue;
      seen.add(key);
      for (const [left, right] of [
        [a, b],
        [b, a],
      ]) {
        const partners = index.get(left) ?? new Map<string, number>();
        partners.set(right, (partners.get(right) ?? 0) + 1);
        index.set(left, partners);
      }
    }
  }
  return { practiced, performed, livePairs, practicePairs };
}
export type ListeningHistory = ReturnType<typeof listeningHistory>;
type RecordingId = (id: string) => string;
type History = ListeningHistory & { pairs: Pair[] };
let cached:
  { rows: Saved[]; byRecording: WeakMap<RecordingId, History> } | undefined;
const original: RecordingId = (id) => id;

// Resolve copies before counting sets. Two encodes in one performance still
// represent one pairing, and splitting the copies restores the original sets.
export function historyFor(
  rows: Saved[],
  recordingId: RecordingId = original,
): History {
  const projected =
    recordingId === original
      ? rows
      : rows.map((row) => ({
          ...row,
          tracks: row.tracks?.map(recordingId),
          pairs: row.pairs.map(([a, b]): Pair => [
            recordingId(a),
            recordingId(b),
          ]),
        }));
  return {
    pairs: learnedPairs(projected).filter(([a, b]) => a !== b),
    ...listeningHistory(projected),
  };
}
export function subscribeSets(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function recordingHistory(recordingId: RecordingId = original) {
  if (!cached) {
    let rows: Saved[] = [];
    try {
      rows = readSets();
    } catch {
      /* Leave damaged set history untouched. */
    }
    cached = { rows, byRecording: new WeakMap() };
  }
  let result = cached.byRecording.get(recordingId);
  if (!result) {
    result = historyFor(cached.rows, recordingId);
    cached.byRecording.set(recordingId, result);
  }
  return result;
}
export function saveSet(
  name: string,
  draft: SetDraft,
  candidates: Overlap[],
  db: Pick<Storage, "getItem" | "setItem"> = localStorage,
  passages?: Review["passages"],
) {
  const accepted = new Set(draft.accepted);
  const pairs: Pair[] = [];
  for (const c of candidates) {
    if (draft.mode !== "Review" || accepted.has(overlapKey(c)))
      pairs.push([c.a, c.b]);
  }
  const rows = readSets(db).filter((r) => r.name !== name);
  const tracks = passages && [
    ...new Set(
      passages
        .filter((p) => p.start < draft.end && p.end > draft.start)
        .map((p) => p.id),
    ),
  ];
  rows.push({ ...draft, name, pairs, tracks });
  db.setItem(storage, JSON.stringify(rows));
  cached = undefined;
  listeners.forEach((fn) => fn());
}
