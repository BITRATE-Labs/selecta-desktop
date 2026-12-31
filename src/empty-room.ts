import { send, type Room } from "./api";
import { withPeople } from "./room-control";

/** A room with nobody else in it. */
export const inEmptyRoom = (room?: Room) =>
  !!room && room.role !== "solo" && !withPeople(room);

/** Leave an empty room, then restart Selecta. The room's clock runs on this
 * computer for a moment longer, and the desk refuses until it is gone. */
export async function leaveAndRestart(start: () => Promise<unknown>) {
  await send("offline", { endShared: true });
  for (let tries = 20; ; tries--)
    try {
      return await start();
    } catch (e) {
      if (!tries || !String(e).includes("keeping a room in time")) throw e;
      await new Promise((done) => setTimeout(done, 250));
    }
}
