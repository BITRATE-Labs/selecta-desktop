import type { Room } from "./desk-snapshot.ts";
import { localStorage } from "./window-storage.ts";

// Whom this owner never lets ask to play. The room's clock applies the list.
// Only this computer keeps it, for this DJ's later rooms.
export type Nevers = {
  scope: string;
  people: { id: string; name: string; at_ms: number }[];
};
const key = "selecta-never-ask";
let mine: Nevers | undefined;
let told = "";

function read(): Nevers {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "") as Nevers;
    if (/^[0-9a-f]{64}$/.test(saved.scope) && Array.isArray(saved.people))
      return saved;
  } catch {
    // Nothing kept yet.
  }
  const scope = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return { scope, people: [] };
}

function save(list: Nevers) {
  mine = list;
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // The room still applies it until it closes.
  }
}

/** Call with every snapshot's room. */
export function followNevers(
  r: Room | undefined,
  publish: (list: Nevers) => void,
) {
  const g = r?.group;
  const me = g?.people.find((p) => p.role === r?.role);
  if (!r?.online || !g || g.ended || !me?.live || me.access !== "owner") {
    told = "";
    return;
  }
  // Another clock knows nothing of it yet.
  const room = [r.invite, r.role, g.timing.generation].join(" ");
  if (told !== room) {
    told = room;
    if (!mine) save(read());
    publish(mine!);
    return;
  }
  const list = g.nevers;
  if (
    list &&
    list.scope === mine?.scope &&
    JSON.stringify(list) !== JSON.stringify(mine)
  )
    save(list);
}
