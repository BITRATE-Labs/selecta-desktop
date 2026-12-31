import type { Person, Room } from "./desk-snapshot.ts";
import { djName } from "./shell-rules.ts";
import { isHex, type Hex } from "./color-value.ts";
import { hex } from "./room-colors.ts";
import { localStorage } from "./window-storage.ts";

// A role identifies a participant only within this room. Keep nicknames
// outside snapshots, recordings, stream titles and network commands.
type Named = { name: string; role: string };
type Roster = readonly Named[];
const names = new WeakMap<Roster, Map<string, string>>();
let current:
  | {
      room: string;
      role: string;
      aliases: Map<string, string>;
      announced: boolean;
    }
  | undefined;

export function displayName(p: Named, roster?: Roster) {
  return (roster && names.get(roster)?.get(p.role)) || p.name;
}

export function nickname(p: Named, roster: Roster, value: string) {
  const aliases = names.get(roster);
  if (!aliases || aliases !== current?.aliases || p.role === current.role)
    return;
  const label = djName(value);
  if (label && label !== p.name) aliases.set(p.role, label);
  else aliases.delete(p.role);
}

const key = "selecta-dj-color";
export function rememberColor(color: Hex | null) {
  try {
    if (color) localStorage.setItem(key, color);
    else localStorage.removeItem(key);
  } catch {
    // A storage restriction needn't prevent a choice in this room.
  }
}

export function savedColor() {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

const colors: Hex[] = [
  "#86e9cb",
  "#ffae74",
  "#9ccaff",
  "#ccaaff",
  "#ff9fbd",
  "#e3cf78",
];
export function djColor(p: Pick<Person, "role" | "color">): Hex {
  const n = Number(p.role.split("-")[1]) || 1;
  return p.color ? hex(p.color) : colors[(n - 1) % colors.length];
}

export function followIdentity(
  r: Room | undefined,
  publish: (color: Hex) => void,
) {
  if (!r || r.role === "solo" || r.group?.ended) {
    current = undefined;
    return;
  }
  if (!r.group) return;
  const room = r.public_id || r.invite;
  if (!current || current.room !== room || current.role !== r.role)
    current = { room, role: r.role, aliases: new Map(), announced: false };
  const g = r.group;
  names.set(g.people, current.aliases);
  if (!r.online || !g.settings?.dj_colors || current.announced) return;
  const me = g.people.find((p) => p.role === r.role);
  if (!me?.live || !me.connected || me.access === "listener") return;
  current.announced = true;
  let saved;
  try {
    saved = localStorage.getItem(key);
  } catch {
    return;
  }
  if (isHex(saved) && (!me.color || hex(me.color) !== saved)) publish(saved);
}
