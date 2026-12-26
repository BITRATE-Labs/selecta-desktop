import type { RoomRead } from "./shell-rules";
type Member = { name: string; gone?: number };

// Compare only confirmed rosters. A local reconnect can temporarily hide everyone.
export function roomPresence() {
  const peers = new Map<string, Member>();
  let self = "";
  return (room: RoomRead, now: number) => {
    const group = room?.group;
    if (
      !room ||
      !group ||
      group.ended ||
      !group.people.some((p) => p.role === room.role && p.live && p.connected)
    ) {
      peers.clear();
      self = "";
      return "";
    }
    const fresh = self !== room.role;
    self = room.role;
    if (fresh) peers.clear();
    const present = new Set<string>();
    const joined: string[] = [],
      left: string[] = [];
    for (const p of group.people) {
      if (p.role === self || !p.connected || !p.live) continue;
      present.add(p.role);
      const name =
        p.name.trim() || (p.access === "listener" ? "A listener" : "A DJ");
      const previous = peers.get(p.role);
      if (!previous && !fresh) joined.push(name);
      if (!previous || previous.gone != null || previous.name !== name)
        peers.set(p.role, { name });
    }
    for (const [role, member] of peers) {
      if (present.has(role)) continue;
      member.gone ??= now;
      if (now - member.gone >= 3000) {
        left.push(member.name);
        peers.delete(role);
      }
    }
    const label = (names: string[], verb: string) =>
      names.length === 0
        ? ""
        : (names.length === 1
            ? names[0]
            : names.length === 2 && names[0] !== names[1]
              ? names.join(" and ")
              : names.length + " people") +
          " " +
          verb;
    return [label(joined, "joined"), label(left, "left")]
      .filter(Boolean)
      .join(" · ");
  };
}
