// The only module that knows how the page reaches the room relay. The room
// crate derives the room id and keys; nothing here reads room traffic.
//
// A browser lane is `wss://<relay>/v1?v=1&room=<id>` from an allowed origin
// (Rooms/worker.mjs), and the public list is `GET /v1/rooms`. A listed room
// joins with the invite `listen/<room>/<key>`.
export const RELAY: string =
  import.meta.env.VITE_SELECTA_RELAY || "selecta-rooms.basicbit.net";
// A local `wrangler dev` relay for checks on this computer has no TLS.
const local = /^(127\.0\.0\.1|localhost):\d+$/.test(RELAY);
const http = local ? "http" : "https";
const ws = local ? "ws" : "wss";
// The browser lane format this page speaks. The relay closes an older one
// with 4426.
const LANE = 1;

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
  return `${ws}://${RELAY}/v1?v=${LANE}&room=${endpoint.replace(/^relay:/, "")}`;
}

/** The relay accepts a refused browser lane and closes it with one of these. */
export type Refusal = "invalid" | "missing" | "outdated" | "full";
export function refusal(code: number): Refusal | null {
  if (code === 4400) return "invalid";
  if (code === 4404) return "missing";
  if (code === 4426) return "outdated";
  if (code === 4429) return "full";
  return null;
}

const hex = /^[0-9a-f]{64}$/;
/** The public list, or null when the relay can't be reached. */
export async function publicRooms(): Promise<PublicRoom[] | null> {
  try {
    const r = await fetch(`${http}://${RELAY}/v1/rooms`, { cache: "no-store" });
    if (!r.ok) return null;
    const body = (await r.json()) as { rooms?: PublicRoom[] };
    return (body.rooms ?? []).filter(
      (x) => hex.test(x.room) && hex.test(x.key),
    );
  } catch {
    return null;
  }
}
