import { useEffect, useMemo, useState } from "react";
import { complain, send, type Song } from "./api";
import type { RoomCard } from "./desk-snapshot";
import type { SessionTracks } from "./session-loads";
import { sourceIndex, historyTracks } from "./playable-sources";
import { getSetting } from "./settings-store";
import { useHistoryOffers } from "./friend-client";
import { useSharingRoom } from "./sharing";
import { historyIndex, loadSession, useHistoryIndex } from "./history-store";
import { takeTitle } from "./recording-title";

const stamp = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
export const historyKey = (key: string) => /^(session|set|replay):/.test(key);
export const historyGroup = (key: string) =>
  key.startsWith("set:") ? "history-sets" : "history-sessions";

function time(name: string, started?: number | null) {
  return started || Number(name.split("-")[1]) || 0;
}
function label(started: number, name?: string) {
  const date = started ? stamp.format(started) : "Undated recording";
  return name ? name + " · " + date : date;
}
type HistoryList = { key: string; name: string; started: number };
function verifiedSets(
  saved: ReturnType<typeof historyIndex>["saved"],
  recorded: ReturnType<typeof historyIndex>["recorded"],
) {
  const sets: HistoryList[] = [];
  const recordedByKey = new Map(recorded.map((t) => [t.name, t]));
  for (const row of saved) {
    if (row.set !== true || !row.verified?.length || !row.tracks?.length)
      continue;
    const take = recordedByKey.get(row.name);
    const started = time(row.name, row.started ?? take?.info.started);
    sets.push({
      key: "set:" + row.name,
      name: label(
        started,
        takeTitle({ name: row.name, info: { started, frames: row.frames } }),
      ),
      started,
    });
  }
  return sets;
}
function historyLists({
  currentKey,
  logs,
  saved,
  recorded,
}: ReturnType<typeof historyIndex>) {
  const covered = new Set<string>();
  const sessions: HistoryList[] = [];
  for (const item of logs.values()) {
    for (const take of item.takes) covered.add(take);
    if (item.key === currentKey) continue;
    sessions.push({
      key: item.key,
      name: label(item.started),
      started: item.started,
    });
  }
  for (const take of recorded) {
    if (take.name === "example" || covered.has(take.name)) continue;
    const started = time(take.name, take.info.started);
    sessions.push({
      key: "replay:" + take.name,
      name: label(started, takeTitle(take)),
      started,
    });
  }
  const newest = (a: HistoryList, b: HistoryList) => b.started - a.started;
  sessions.sort(newest);
  sessions.unshift({
    key: currentKey,
    name: "Current session",
    started: logs.get(currentKey)?.started ?? 0,
  });
  return { sessions, sets: verifiedSets(saved, recorded).sort(newest) };
}
export function useHistoryLists(enabled: boolean) {
  const index = useHistoryIndex(enabled);
  return useMemo(
    () => (index ? historyLists(index) : { sessions: [], sets: [] }),
    [index],
  );
}
type Contents = SessionTracks & { credits?: RoomCard[] };

async function contents(key: string): Promise<Contents> {
  if (key.startsWith("session:")) return loadSession(key);
  const { saved } = historyIndex();
  const name = key.slice(key.indexOf(":") + 1);
  if (key.startsWith("set:")) {
    const set = saved.find(
      (s) => s.name === name && s.set === true && s.verified?.length,
    );
    const ids = set?.tracks ?? [];
    return { ids: getSetting("record.repeats") ? ids : [...new Set(ids)] };
  }
  const take = await send<{ loads?: string[]; credits?: RoomCard[] } | null>(
    "recordings",
    { action: "passages", key: name, includeLoads: true, recover: false },
  );
  if (!take?.loads) throw Error("This session’s replay is unavailable.");
  return { ids: take.loads, credits: take.credits };
}
export function useHistorySource(
  source: string,
  library: ReadonlyMap<string, Song>,
) {
  const enabled = historyKey(source);
  const version = useHistoryIndex(enabled);
  const [result, load] = useState<Contents & { key: string }>();
  const refresh = source.startsWith("replay:") ? 0 : version;
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void contents(source).then(
      (value) => {
        if (active) load({ ...value, key: source });
      },
      (err) => {
        if (active) complain(err);
      },
    );
    return () => {
      active = false;
    };
  }, [enabled, source, refresh]);
  const resolve = useMemo(
    () => (enabled ? sourceIndex(library) : undefined),
    [enabled, library],
  );
  const view = useMemo(() => {
    if (!resolve) return;
    if (!result || result.key !== source)
      return historyTracks({ ids: [] }, source, resolve);
    const credits = new Map(result.credits?.map((c) => [c.id, c]));
    const details =
      result.details ??
      Object.fromEntries(
        result.ids.flatMap((id, i) => {
          const credit = credits.get(id);
          return credit ? [[i, credit]] : [];
        }),
      );
    return historyTracks({ ids: result.ids, details }, source, resolve);
  }, [source, resolve, result]);
  const room = useSharingRoom();
  return useHistoryOffers(view, !room);
}
