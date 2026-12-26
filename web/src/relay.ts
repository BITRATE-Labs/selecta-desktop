// The only module that knows how the page reaches the room relay. The room
// crate derives the room id and keys; nothing here reads room traffic.
//
// A browser lane is `wss://<relay>/v1?v=1&room=<id>` from an allowed origin
// (Rooms/worker.mjs), and the public list is `GET /v1/rooms`. A listed room
// joins with the invite `listen/<room>/<key>`.
import { findPublic } from "../../src/room-link.ts";
export const RELAY: string =
  import.meta.env?.VITE_SELECTA_RELAY || "selecta-rooms.basicbit.net";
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
/** Null means offline, undefined means no unique listener match. */
export async function lookupRoom(
  raw: string,
): Promise<PublicRoom | null | undefined> {
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) return undefined;
  const base = `${http}://${RELAY}`;
  try {
    // The old relay returns a 404 without CORS, which fetch treats as a
    // network error. Confirm the old version before trying its public list.
    const response = await fetch(base + "/v1/rooms/" + code, {
      cache: "no-store",
    }).catch(() => null);
    if (!response || response.status === 404) {
      const health = await fetch(base + "/health", { cache: "no-store" });
      if (!health.ok) return null;
      const info = await health.json();
      if (
        info.service !== "selecta-rooms" ||
        info.relay !== 2 ||
        "listenerCodes" in info
      )
        return null;
      const rooms = await publicRooms();
      return rooms ? findPublic(rooms, code) : null;
    }
    if (!response.ok) return null;
    const { rooms } = (await response.json()) as { rooms: PublicRoom[] };
    if (!Array.isArray(rooms)) return null;
    if (rooms.length !== 1 || !hex.test(rooms[0]?.key)) return undefined;
    return findPublic(rooms, code);
  } catch {
    return null;
  }
}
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
