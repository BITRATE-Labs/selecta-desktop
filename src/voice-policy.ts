import type { Person, Room } from "./api";
const allowed = (p: Person) =>
  p.connected &&
  p.live &&
  p.access !== "listener" &&
  p.build.network.minor >= 12;

export function voiceRoster(room?: Room) {
  if (
    !room?.online ||
    !room.group ||
    room.group.ended ||
    room.group.network.minor < 12 ||
    !room.group.people.some((p) => p.role === room.role && allowed(p))
  )
    return;
  return room.group.people.filter((p) => p.role !== room.role && allowed(p));
}
export function voiceContext(room: Room) {
  return JSON.stringify([
    room.public_id,
    room.role,
    room.reconnects,
    room.group?.timing.generation,
  ]);
}
export type Signal = {
  kind: "hello" | "bye" | "answer" | "offer";
  session: string;
  target?: string;
  sdp?: string;
};
export function acceptableSignal(
  value: unknown,
  session: string,
): value is Signal {
  if (!value || typeof value !== "object") return false;
  const { kind, session: id, target, sdp } = value as Signal;
  if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) return false;
  if (kind === "hello")
    return (target === undefined || target === session) && sdp === undefined;
  if (target !== session) return false;
  if (kind === "bye") return sdp === undefined;
  if (
    (kind !== "offer" && kind !== "answer") ||
    typeof sdp !== "string" ||
    sdp.length > 15000
  )
    return false;
  const media = sdp.split(/[\r\n]+/).filter((line) => line.startsWith("m="));
  return (
    sdp.startsWith("v=0") &&
    media.length === 1 &&
    media[0].startsWith("m=audio ")
  );
}
