import type { Playlist } from "./music";
import { queueKey } from "./smart-load.ts";

type Hidden = { hasId(id: string): boolean };
type Queue = Pick<Playlist, "ids" | "rows">;

export function firstVisible(
  ids: readonly string[] | undefined,
  hidden: Hidden,
): number {
  return ids?.findIndex((id) => !!id && !hidden.hasId(id)) ?? -1;
}

// Keep the real playlist position. Hidden tracks stay in the queue.
export function queuePick(list: Queue | undefined, hidden: Hidden) {
  const index = firstVisible(list?.ids, hidden);
  if (!list || index < 0) return;
  return {
    list,
    index,
    id: list.ids[index],
    row: list.rows?.[index],
    more: list.ids.some((id, i) => i > index && !!id && !hidden.hasId(id)),
  };
}

export type QueuePick = NonNullable<ReturnType<typeof queuePick>>;

function repeated({ list, id, index }: QueuePick) {
  return list.ids.lastIndexOf(id) !== index;
}

export function samePick(
  before: QueuePick,
  now: QueuePick | undefined,
): now is QueuePick {
  if (
    before.index !== now?.index ||
    before.id !== now.id ||
    before.row !== now.row
  )
    return false;
  if (before.row || before.list === now.list) return true;
  // Without row keys a changed queue could have promoted another copy.
  return (
    (!repeated(before) && !repeated(now)) ||
    matches(before.list.ids, now.list.ids)
  );
}

export function takePick(pick: QueuePick) {
  const { id, index, list } = pick;
  // An ID alone cannot detect two occurrences trading places in flight.
  if (list.rows?.length && repeated(pick))
    return {
      action: "remove_rows",
      key: queueKey,
      rows: [[index, id]],
      keys: list.rows,
    };
  return { action: "remove_at", key: queueKey, index, id };
}

function matches(before: string[], after: string[], removed?: number) {
  if (before === after) return removed === undefined;
  if (
    after.length !== (removed === undefined ? before.length : before.length - 1)
  )
    return false;
  for (let i = 0; i < after.length; i++) {
    const at = removed !== undefined && i >= removed ? i + 1 : i;
    if (after[i] !== before[at]) return false;
  }
  return true;
}

// Wait for the library to confirm only the requested occurrence disappeared.
export function queueAdvanced(
  { list, index }: QueuePick,
  now: Queue | undefined,
) {
  if (!now) throw Error("Queue changed.");
  const same = (removed?: number) =>
    matches(list.ids, now.ids, removed) &&
    (!list.rows?.length || matches(list.rows, now.rows ?? [], removed));
  if (same()) return false;
  if (same(index)) return true;
  throw Error("Queue changed.");
}
