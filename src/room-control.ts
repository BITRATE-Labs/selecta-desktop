import type { Room, Snapshot } from "./api";

// A disconnected board keeps its last transport flags for resynchronization.
export function roomInterruption(room?: Room) {
  if (!room?.group || room.online !== false) return;
  return room.group.ended ? "Disconnected" : "Reconnecting";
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

export function sharedControl(room?: Room) {
  return !!room?.group?.settings?.open_control && admitted(room);
}

export function mayEditMixer({ room, view }: Pick<Snapshot, "room" | "view">) {
  if (!room?.group) return true;
  return (
    admitted(room) &&
    (!!room.group.settings?.open_control ||
      room.group.timing.leader === room.role ||
      view.board.decks.some((d) => d.owner === room.role))
  );
}
