// The only module that knows how the page reaches the room relay. The room
// crate derives the room id and key from the code; nothing here sees audio.
//
// SHIM (relay lane): today's Rooms/worker.mjs refuses any request with an
// Origin header and reads the room and role from custom headers, which a
// browser WebSocket cannot send. The shapes below are what the page needs;
// wire them to the relay lane's final API at merge.
export const RELAY: string =
  import.meta.env.VITE_SELECTA_RELAY || "selecta-rooms.basicbit.net";

export type PublicRoom = {
  name: string;
  code: string;
  djs: string[];
  listeners: number;
};

/** A WebSocket URL for one lane of a listener connection. */
export function socketUrl(endpoint: string): string {
  if (endpoint.startsWith("ws://")) return endpoint; // direct loopback invite
  const room = endpoint.replace(/^relay:/, "");
  return `wss://${RELAY}/v1?room=${room}&role=listener`;
}

/** WebSocket close codes the relay should use for a refused room. */
export function refusal(code: number): string | null {
  if (code === 4404) return "Room not found. Check the code.";
  if (code === 4429) return "This room is full right now.";
  return null;
}

export async function publicRooms(): Promise<PublicRoom[]> {
  try {
    const r = await fetch(`https://${RELAY}/v1/rooms`, { cache: "no-store" });
    if (!r.ok) return [];
    const body = (await r.json()) as { rooms?: PublicRoom[] };
    return Array.isArray(body.rooms) ? body.rooms : [];
  } catch {
    return [];
  }
}
