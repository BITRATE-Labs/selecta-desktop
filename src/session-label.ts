import type { Review } from "./api";
import { initialSet, readSets, saveSet, type SetDraft } from "./set-history.ts";
import { detectDoubles, suggestRange } from "./set-analysis.ts";
import { getSetting } from "./settings-store.ts";

export type SessionTake = Pick<Review, "name" | "info" | "passages">;
export type SessionMode = Exclude<SetDraft["mode"], "Review">;
type DB = Pick<Storage, "getItem" | "setItem">;
const queueKey = "selecta-recording-labels-v1";
type LiveWindow = { start: number; end?: number };
function pending(db: DB): Record<string, SessionMode | LiveWindow> {
  const rows = JSON.parse(db.getItem(queueKey) ?? "{}");
  if (
    !rows ||
    typeof rows !== "object" ||
    Array.isArray(rows) ||
    !Object.entries(rows).every(
      ([name, mode]) =>
        /^take-\d+-[a-f0-9]{4}$/.test(name) &&
        (mode === "Practice" ||
          mode === "Performance" ||
          (mode &&
            typeof mode === "object" &&
            "start" in mode &&
            typeof mode.start === "number" &&
            Number.isSafeInteger(mode.start) &&
            mode.start >= 0 &&
            (!("end" in mode) ||
              (typeof mode.end === "number" &&
                Number.isSafeInteger(mode.end) &&
                mode.end > mode.start)))),
    )
  )
    throw Error("Unreadable recording labels.");
  return rows;
}
// A normal exit can finalize the recording after the webview closes. Keep
// only the outstanding labels until the next session can read the replay.
export function queueLabel(db: DB, name: string, mode: SessionMode, frame = 0) {
  const labels = pending(db);
  const prior = labels[name];
  if (prior === mode) return;
  if (typeof prior === "object" && prior.end === undefined) {
    if (mode === "Performance") return;
    labels[name] = frame > prior.start ? { ...prior, end: frame } : "Practice";
  } else if (mode === "Performance") {
    labels[name] = { start: frame };
  } else {
    if (typeof prior === "object") return;
    labels[name] = mode;
  }
  db.setItem(queueKey, JSON.stringify(labels));
}

export function labelSet(
  db: DB,
  take: SessionTake,
  mode: SessionMode,
  automatic = false,
  live?: LiveWindow,
) {
  const { name, info, passages } = take;
  if (info.frames <= 0) return;
  const rows = readSets(db);
  const prior = rows.find(
    (r) =>
      r.name === name &&
      r.frames === info.frames &&
      (r.started == null || info.started == null || r.started === info.started),
  );
  if (automatic && prior) return;
  const draft = initialSet(take, rows);
  const end = Math.min(info.frames, live?.end ?? info.frames);
  const start = live?.start ?? 0;
  if (start >= end) return;
  const range = prior
    ? {}
    : suggestRange(passages, end, draft.gap, draft.edge, start);
  const next = {
    ...draft,
    ...range,
    mode,
    automatic,
    minimumBars: getSetting("record.minimumBars"),
  };
  saveSet(
    name,
    next,
    detectDoubles(passages, next, next.minimum),
    db,
    passages,
  );
}

// Opening a just-finished replay can beat the background importer. Use its
// passages immediately and let either path consume the pending label once.
export function applyPendingLabel(db: DB, take: SessionTake) {
  const labels = pending(db);
  const label = labels[take.name];
  if (!label) return;
  if (typeof label === "string") labelSet(db, take, label, true);
  else labelSet(db, take, "Performance", true, label);
  delete labels[take.name];
  db.setItem(queueKey, JSON.stringify(labels));
}

export async function importLabels(
  db: DB,
  active: string | undefined,
  load: (key: string) => Promise<SessionTake | null>,
) {
  for (const name of Object.keys(pending(db))) {
    if (name === active) continue;
    const take = await load(name);
    if (take?.name === name) applyPendingLabel(db, take);
  }
}
