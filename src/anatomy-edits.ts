import type { Phrase } from "./anatomy.ts";

export type Edit = {
  at: number;
  kind: Phrase["kind"] | "remove";
  bass?: number;
};
export const kinds = [
  "phrase",
  "drop",
  "intro",
  "build",
  "hype",
  "break",
  "outro",
] as const;
const cache = new Map<string, Edit[]>();
const listeners = new Set<() => void>();
const key = (id: string) => "selecta-anatomy-v1:" + id;
const empty: Edit[] = [];
export function subscribeEdits(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}
export function editsFor(id: string): Edit[] {
  if (!id) return empty;
  const prev = cache.get(id);
  if (prev) return prev;
  let rows = empty;
  try {
    const data = JSON.parse(localStorage.getItem(key(id)) ?? "[]");
    if (Array.isArray(data))
      rows = data.filter(
        (p) =>
          p &&
          Number.isSafeInteger(p.at) &&
          p.at >= 0 &&
          (p.kind === "remove" || kinds.includes(p.kind)) &&
          (p.bass === undefined ||
            (p.kind === "drop" &&
              Number.isSafeInteger(p.bass) &&
              p.bass > p.at)),
      );
  } catch {
    /* Missing storage or a corrupt entry leaves analysis available. */
  }
  cache.set(id, rows);
  return rows;
}

export function saveEdits(id: string, rows: Edit[]) {
  if (!id) return false;
  try {
    if (rows.length) localStorage.setItem(key(id), JSON.stringify(rows));
    else localStorage.removeItem(key(id));
  } catch {
    return false;
  }
  cache.set(id, rows);
  for (const notify of listeners) notify();
  return true;
}

export function revise(prev: Edit[], next: Edit, beat: number) {
  return [...prev.filter((p) => Math.abs(p.at - next.at) > beat), next];
}

export function phraseLabels(rows: Phrase[]) {
  let drop = 0;
  return rows.map(({ at, kind }, i) => ({
    at,
    drop: kind === "drop",
    label: "P" + (i + 1) + (kind === "drop" ? " · D" + ++drop : ""),
  }));
}
