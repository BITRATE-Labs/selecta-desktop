import { localStorage } from "./window-storage.ts";
import { getSetting, setSettings } from "./settings-store.ts";
import type { RoomAllocation } from "./room-deck-policy.ts";
export type Listing = RoomAllocation & {
  name: string;
  listed: boolean;
  requests: boolean;
  reactions: boolean;
  openControl: boolean;
  splitDecks: boolean;
  askLibrary?: boolean;
  allowCursors?: boolean;
  offerTheme?: boolean;
};
const title = "selecta-last-room-title-v2";
export function roomDefaults(): Listing {
  let name = "";
  try {
    name =
      localStorage.getItem(title) ??
      JSON.parse(localStorage.getItem("selecta-room-defaults") ?? "{}")?.name ??
      localStorage.getItem("selecta-last-room-title") ??
      "";
  } catch {
    /* The room can still open without a saved name. */
  }
  return {
    name: typeof name === "string" ? name.slice(0, 40) : "",
    listed: getSetting("room.listed"),
    requests: getSetting("room.requests"),
    reactions: getSetting("room.reactions"),
    openControl: getSetting("room.openControl"),
    splitDecks: getSetting("room.splitDecks"),
    defaultDecks: getSetting("room.defaultDecks"),
    maxDecks: getSetting("room.maxDecks"),
    allowCursors: getSetting("room.allowCursors"),
    ...(getSetting("room.askLibrary") && { askLibrary: true }),
    ...(getSetting("room.offerTheme") && { offerTheme: true }),
  };
}
export function rememberRoom({ name, ...change }: Partial<Listing>) {
  if (name !== undefined) {
    try {
      localStorage.setItem(title, name);
    } catch {
      /* Storage is optional. */
    }
  }
  setSettings(
    Object.fromEntries(
      Object.entries(change).map(([k, v]) => ["room." + k, v]),
    ),
  );
}
