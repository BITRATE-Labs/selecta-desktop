import { validateProfileStorage } from "../../src/profile-storage.ts";
import type { Snapshot } from "../../src/desk-snapshot.ts";

export type BrowserProfile = { id: string; name: string };
export type Directory = { current: string; items: BrowserProfile[] };
export type Choice =
  | { action: "switch"; id: string }
  | { action: "create"; name: string }
  | {
      action: "duplicate";
      name: string;
      playlists: boolean;
      storage: Record<string, string>;
    };

const original = { id: "default", name: "Default" };
const invalid = "Selecta couldn't read the browser's profile list.";

function nameOf(value: unknown) {
  if (typeof value !== "string" || /[\p{Cc}<>:"/\\|?*]/u.test(value))
    throw Error(
      "Remove control characters and file path symbols from the name.",
    );
  const name = value.trim().normalize("NFC");
  if (!name || name === "." || name === ".." || [...name].length > 48)
    throw Error("Choose a profile name with 1 to 48 characters.");
  return name;
}

export function profileChoice(req: Record<string, unknown>): Choice {
  const { action, id, playlists = false } = req;
  if (action === "switch" && typeof id === "string") return { action, id };
  if (action === "create") return { action, name: nameOf(req.name) };
  if (
    action !== "duplicate" ||
    typeof playlists !== "boolean" ||
    Object.hasOwn(req, "library")
  )
    throw Error("Choose a profile action.");
  const storage = req.storage as Record<string, string>;
  validateProfileStorage(storage, playlists);
  return { action, name: nameOf(req.name), playlists, storage: { ...storage } };
}

function checkedItems(items: BrowserProfile[]) {
  if (!Array.isArray(items) || items.length > 32) throw Error(invalid);
  if (items[0]?.id !== original.id || items[0].name !== original.name)
    throw Error(invalid);
  const ids = new Set<string>();
  const names = new Set<string>();
  return items.map(({ id, name }) => {
    if (typeof id !== "string" || !/^[a-z0-9_-]{1,64}$/.test(id) || ids.has(id))
      throw Error(invalid);
    if (nameOf(name) !== name || names.has(name.toLowerCase()))
      throw Error(invalid);
    ids.add(id);
    names.add(name.toLowerCase());
    return { id, name };
  });
}

/** A tab keeps its own choice. Only a new tab takes the last selection. */
export function directory(saved?: Directory, pin?: string | null): Directory {
  const base =
    saved === undefined ? { current: original.id, items: [original] } : saved;
  const items = checkedItems(base.items);
  const current = pin ?? base.current;
  if (!items.some((p) => p.id === current)) throw Error(invalid);
  return { current, items };
}

/** Called again in the committing transaction, after any concurrent edit. */
export function selectProfile(
  state: Directory,
  choice: Choice,
  id: string,
): Directory {
  const { items } = state;
  if (choice.action === "switch") {
    if (!items.some((item) => item.id === choice.id))
      throw Error("Choose an existing profile.");
    return { current: choice.id, items };
  }
  if (items.length >= 32) throw Error("This browser already has 32 profiles.");
  if (
    items.some((item) => item.name.toLowerCase() === choice.name.toLowerCase())
  )
    throw Error("That profile name is already in use.");
  if (items.some((item) => item.id === id))
    throw Error("Profile already exists.");
  return { current: id, items: [...items, { id, name: choice.name }] };
}

export function checkDesk(snapshot: Snapshot) {
  const { room, importing, view } = snapshot;
  if (room && (room.group || room.role !== "solo"))
    throw Error("Leave the room before switching profiles.");
  if (importing.active)
    throw Error("Finish importing tracks before switching profiles.");
  if (snapshot.record || snapshot.review)
    throw Error("Finish recording or playback before switching profiles.");
  if (view.board.decks.some((deck) => deck.playing || deck.holding))
    throw Error("Stop the decks before switching profiles.");
  if (snapshot.audition != null || snapshot.cue_preview != null)
    throw Error("Stop previewing audio before switching profiles.");
}
