// Who is in voice chat, and which messages count. No runtime imports, so
// Tests/voice.test.mjs runs this in Node.
import type { Person, Room } from "./api";

const allowed = (p: Person) => p.connected && p.live && p.access !== "listener";

/** The other DJs who could be in voice chat now. Undefined when you cannot. */
export function voiceRoster(room?: Room) {
  if (
    !room?.online ||
    !room.group ||
    room.group.ended ||
    !room.group.people.some((p) => p.role === room.role && allowed(p))
  )
    return;
  return room.group.people.filter((p) => p.role !== room.role && allowed(p));
}
/** Leave at once: there is no room, or you only listen to it. */
export function voiceOver(room?: Room) {
  return (
    !room ||
    room.role === "solo" ||
    !!room.group?.ended ||
    !!room.group?.people.some(
      (p) => p.role === room.role && p.access === "listener",
    )
  );
}
/** Drop this person at once. A lost connection alone is no reason. */
export function voiceGone(room: Room, role: string) {
  if (!room.online || !room.group) return false;
  const person = room.group.people.find((p) => p.role === role);
  return !person || person.access === "listener";
}
export type Signal = {
  kind: "hello" | "bye" | "answer" | "offer";
  session: string;
  target?: string;
  sdp?: string;
  muted?: boolean;
  deaf?: boolean;
  /** `bye`: this call failed and another follows. `hello`: Retry was pressed. */
  again?: boolean;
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
/** How far the glow round a speaker reaches: -45 dB is 0, -10 dB is 1. */
export const ringSize = (db: number) =>
  Math.max(0, Math.min(1, (db + 45) / 35));
/** Seconds before each new try. After the last, the DJ decides. */
const waits = [2, 5, 10];
export const retryIn = (tries: number): number | undefined => waits[tries - 1];
