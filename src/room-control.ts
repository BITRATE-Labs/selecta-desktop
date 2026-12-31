import type { Room, Snapshot } from "./api";

// A disconnected board keeps its last transport flags for resynchronization.
export function roomInterruption(room?: Room) {
  if (!room?.group || room.online !== false) return;
  return room.group.ended ? "Disconnected" : "Reconnecting";
}

/** Another DJ shares this mix. Listeners never count. Before the first roster
 * arrives, assume so. Matches `Status::with_djs` in room/src/lib.rs. */
export function withDjs(room?: Room) {
  if (!room?.group) return !!room && room.role !== "solo";
  return room.group.people.some(
    (p) => p.role !== room.role && p.access !== "listener",
  );
}

/** Anybody else is here, DJ or listener. Before the first roster arrives,
 * assume so. Matches `Status::with_people` in room/src/lib.rs. */
export function withPeople(room?: Room) {
  if (!room?.group) return !!room && room.role !== "solo";
  const { people } = room.group;
  return (
    !people.some((p) => p.role === room.role) ||
    people.some((p) => p.role !== room.role)
  );
}

function admitted(room?: Room) {
  const me = room?.group?.people.find((p) => p.role === room.role);
  return !!(
    me?.connected &&
    me.live &&
    (me.access === "owner" ||
      me.access === "moderator" ||
      me.access === "member")
  );
}

export function mayCloseRoom(room: Room) {
  const group = room.group;
  return !!(
    room.online &&
    group &&
    !group.ended &&
    !group.timing.proposal &&
    room.role.startsWith("dj-") &&
    admitted(room) &&
    ((!group.timing.hosted && group.timing.leader === room.role) ||
      group.people.some((p) => p.role === room.role && p.access === "owner"))
  );
}

export function sharedControl(room?: Room) {
  const settings = room?.group?.settings;
  return (
    admitted(room) &&
    !!(
      settings?.open_control ||
      (room && settings?.deck_grants?.includes(room.role))
    )
  );
}

export function mayEditMixer({ room, view }: Pick<Snapshot, "room" | "view">) {
  if (!room?.group) return true;
  return (
    admitted(room) &&
    (sharedControl(room) ||
      room.group.timing.leader === room.role ||
      view.board.decks.some((d) => d.owner === room.role))
  );
}
