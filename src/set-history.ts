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
type Saved = SetDraft & { name: string; pairs: Pair[] };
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
export function initialSet(meta: Review, rows: Saved[]): SetDraft {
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
let cached: Pair[] | undefined;
export function subscribeSets(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function recordingPairs() {
  if (!cached) {
    try {
      cached = learnedPairs(readSets());
    } catch {
      cached = [];
    }
  }
  return cached;
}
export function saveSet(
  name: string,
  draft: SetDraft,
  candidates: Overlap[],
  db: Pick<Storage, "getItem" | "setItem"> = localStorage,
) {
  const accepted = new Set(draft.accepted);
  const pairs: Pair[] = [];
  for (const c of candidates) {
    if (
      draft.mode === "Performance" ||
      (draft.mode === "Review" && accepted.has(overlapKey(c)))
    )
      pairs.push([c.a, c.b]);
  }
  const rows = readSets(db).filter((r) => r.name !== name);
  rows.push({ ...draft, name, pairs });
  db.setItem(storage, JSON.stringify(rows));
  cached = undefined;
  listeners.forEach((fn) => fn());
}
