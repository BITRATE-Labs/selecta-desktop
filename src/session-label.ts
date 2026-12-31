import type { Review } from "./api";
import { initialSet, readSets, saveSet, type SetDraft } from "./set-history.ts";
import { detectDoubles, suggestRange } from "./set-analysis.ts";
import { setEntries, sustainedMix } from "./set-entries.ts";
import { getSetting } from "./settings-store.ts";

export type SessionTake = Pick<Review, "name" | "info" | "passages">;
export type SessionMode = Exclude<SetDraft["mode"], "Review">;
type DB = Pick<Storage, "getItem" | "setItem">;
const queueKey = "selecta-recording-labels-v2";
// Left by a version without set marks. These recordings keep their play
// history and trim but never appear in Sets by themselves.
const olderKey = "selecta-recording-labels-v1";
type FinishedWindow = { start: number; end: number };
type LiveWindow = { start: number; end?: number; previous?: FinishedWindow };
function validInterval(row: unknown, open = false) {
  if (
    !row ||
    typeof row !== "object" ||
    !("start" in row) ||
    typeof row.start !== "number" ||
    !Number.isSafeInteger(row.start) ||
    row.start < 0
  )
    return false;
  if (!("end" in row)) return open;
  return (
    typeof row.end === "number" &&
    Number.isSafeInteger(row.end) &&
    row.end > row.start
  );
}
// Keep separate shows separate. A brief switch back to Performance at the
// end of the session must not replace a longer, already completed interval.
function longestWindow(
  { start, previous }: LiveWindow,
  end: number,
): FinishedWindow | undefined {
  if (previous && previous.end - previous.start >= end - start) return previous;
  return end > start ? { start, end } : undefined;
}
function pending(
  db: DB,
  key = queueKey,
): Record<string, SessionMode | LiveWindow> {
  const rows = JSON.parse(db.getItem(key) ?? "{}");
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
            validInterval(mode, true) &&
            (!("previous" in mode) || validInterval(mode.previous)))),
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
    labels[name] = longestWindow(prior, frame) ?? "Practice";
  } else if (mode === "Performance") {
    labels[name] = {
      start: frame,
      previous:
        typeof prior === "object" && prior.end !== undefined
          ? { start: prior.start, end: prior.end }
          : undefined,
    };
  } else {
    if (typeof prior === "object") return;
    labels[name] = mode;
  }
  db.setItem(queueKey, JSON.stringify(labels));
}

// Performance mode can stay on for a sound check or a single track, so the
// recording itself has to hold a mix. In Practice the same mix is only offered.
function automaticMark(
  passages: Review["passages"],
  range: { start: number; end: number },
  mode: SessionMode,
): SetDraft["set"] {
  if (!sustainedMix(setEntries(passages, range))) return undefined;
  return mode === "Performance" || "possible";
}

export function labelSet(
  db: DB,
  take: SessionTake,
  mode: SessionMode,
  automatic = false,
  live?: LiveWindow,
  offer = automatic,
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
    set: automatic
      ? offer && automaticMark(passages, { ...draft, ...range }, mode)
      : mode === "Performance",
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
  applyFrom(db, take, queueKey);
  applyFrom(db, take, olderKey);
}
function applyFrom(db: DB, take: SessionTake, key: string) {
  const labels = pending(db, key);
  const offer = key === queueKey;
  const label = labels[take.name];
  if (!label) return;
  if (typeof label === "string")
    labelSet(db, take, label, true, undefined, offer);
  else {
    const window = longestWindow(
      label,
      Math.min(take.info.frames, label.end ?? take.info.frames),
    );
    if (window) labelSet(db, take, "Performance", true, window, offer);
    else labelSet(db, take, "Practice", true, undefined, offer);
  }
  delete labels[take.name];
  db.setItem(key, JSON.stringify(labels));
}

export async function importLabels(
  db: DB,
  active: string | undefined,
  load: (key: string) => Promise<SessionTake | null>,
) {
  const names = { ...pending(db, olderKey), ...pending(db) };
  for (const name of Object.keys(names)) {
    if (name === active) continue;
    const take = await load(name);
    if (take?.name === name) applyPendingLabel(db, take);
  }
}
