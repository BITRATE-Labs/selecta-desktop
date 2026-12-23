import type { Review } from "./api";
import { initialSet, readSets, saveSet, type SetDraft } from "./set-history.ts";
import { detectDoubles, suggestRange } from "./set-analysis.ts";

export type SessionTake = Pick<Review, "name" | "info" | "passages">;
export type SessionMode = Exclude<SetDraft["mode"], "Review">;
type DB = Pick<Storage, "getItem" | "setItem">;
const queueKey = "selecta-recording-labels-v1";
function pending(db: DB): Record<string, SessionMode> {
  const rows = JSON.parse(db.getItem(queueKey) ?? "{}");
  if (
    !rows ||
    typeof rows !== "object" ||
    Array.isArray(rows) ||
    !Object.entries(rows).every(
      ([name, mode]) =>
        /^take-\d+-[a-f0-9]{4}$/.test(name) &&
        (mode === "Practice" || mode === "Performance"),
    )
  )
    throw Error("Unreadable recording labels.");
  return rows;
}
// A normal exit can finalize the recording after the webview closes. Keep
// only the outstanding labels until the next session can read the replay.
export function queueLabel(db: DB, name: string, mode: SessionMode) {
  const labels = pending(db);
  if (labels[name] === mode) return;
  labels[name] = mode;
  db.setItem(queueKey, JSON.stringify(labels));
}

export function labelSet(
  db: DB,
  take: SessionTake,
  mode: SessionMode,
  automatic = false,
) {
  const { name, info, passages } = take;
  if (info.frames <= 0) return;
  const rows = readSets(db);
  const prior = rows.find((r) => r.name === name && r.frames === info.frames);
  if (automatic && prior) return;
  const draft = initialSet(take, rows);
  const range = prior
    ? {}
    : suggestRange(passages, info.frames, draft.gap, draft.edge);
  const next = { ...draft, ...range, mode };
  saveSet(
    name,
    next,
    detectDoubles(passages, next, next.minimum),
    db,
    passages,
  );
}

export async function importLabels(
  db: DB,
  active: string | undefined,
  load: (key: string) => Promise<SessionTake | null>,
) {
  for (const name of Object.keys(pending(db))) {
    if (name === active) continue;
    const take = await load(name);
    const labels = pending(db);
    if (!take || take.name !== name || !labels[name]) continue;
    labelSet(db, take, labels[name], true);
    delete labels[name];
    db.setItem(queueKey, JSON.stringify(labels));
  }
}
