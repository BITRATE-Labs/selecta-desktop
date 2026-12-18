// The only module that knows how the page reaches the room relay. The room
// crate derives the room id and keys; nothing here reads room traffic.
//
// Shapes follow the relay lane (claude/relay, Rooms/worker.mjs): a browser
// lane is `wss://<relay>/v1?room=<id>` from an allowed origin, and the
// public list is `GET /v1/rooms`. Joining a listed room passes the invite
// `listen/<room>/<key>`, which the room crate parses once that lane merges.
export const RELAY: string =
  import.meta.env.VITE_SELECTA_RELAY || "selecta-rooms.basicbit.net";

export type PublicRoom = {
  room: string;
  key: string;
  name: string;
  dj: string;
  listeners: number;
  started: number;
  app: string;
  network: string;
  requests: boolean;
};
export const invite = (r: PublicRoom) => `listen/${r.room}/${r.key}`;

/** A WebSocket URL for one lane of a listener connection. */
export function socketUrl(endpoint: string): string {
  if (endpoint.startsWith("ws://")) return endpoint; // direct loopback invite
  return `wss://${RELAY}/v1?room=${endpoint.replace(/^relay:/, "")}`;
}

/**
 * Close codes a relay could use for a refused join. Today it answers with
 * an HTTP status, which a browser cannot read, so the page falls back to
 * "can't reach this room" after three failed attempts.
 */
export function refusal(code: number): string | null {
  if (code === 4404) return "Room not found. Check the code.";
  if (code === 4429) return "This room is full right now.";
  return null;
}

const hex = /^[0-9a-f]{64}$/;
export async function publicRooms(): Promise<PublicRoom[]> {
  try {
    const r = await fetch(`https://${RELAY}/v1/rooms`, { cache: "no-store" });
    if (!r.ok) return [];
    const body = (await r.json()) as { rooms?: PublicRoom[] };
    return (body.rooms ?? []).filter(
      (x) => hex.test(x.room) && hex.test(x.key),
    );
  } catch {
    return [];
  }
}
