import { installProfileStorage } from "../../src/profile-storage.ts";
import {
  profileDatabase,
  selectWindowStorage,
  windowStorageFor,
} from "../../src/window-storage.ts";
import {
  directory,
  profileChoice,
  selectProfile,
  type Choice,
  type Directory,
} from "./profile-choice.ts";
import { savedTransaction } from "./profile-db.ts";

const tabKey = "selecta-active-profile";
let pinned: string;
let committing: Promise<void> | undefined;

const index = "profiles";
function readProfiles(pin?: string | null) {
  return savedTransaction([index], "readonly", (_, [saved]) =>
    directory(saved as Directory | undefined, pin),
  );
}

/** Bind storage before any module can cache defaults, open a database or
 * create the audio worklet. A switch never retargets a running tab. */
export async function openBrowserProfile() {
  const { current } = await readProfiles(sessionStorage.getItem(tabKey));
  sessionStorage.setItem(tabKey, current);
  selectWindowStorage(current);
  pinned = current;
}

export function requireProfile() {
  if (!pinned)
    throw Error("Allow browser storage and reload before opening the decks.");
}

// During a switch, let the current analysis worker finish without writing
// over the new desk. A failed switch releases this tab's pending result.
export function pendingProfileSwitch() {
  return committing;
}

// The profile list, copied preferences and optional playlists publish in
// one transaction. Revalidate names and capacity after other tabs' writes.
async function publish(choice: Choice, id: string) {
  const copy =
    choice.action === "duplicate"
      ? await Promise.all([
          import("./profile-copy.ts"),
          import("./profile-catalog.ts"),
        ])
      : undefined;
  const keys = [index];
  const catalog = profileDatabase("catalog");
  if (copy) {
    keys.push(profileDatabase("settings"), catalog);
    if (
      catalog !== "catalog" &&
      choice.action === "duplicate" &&
      choice.playlists
    )
      keys.push("catalog");
  }
  return savedTransaction(
    keys,
    "readwrite",
    (area, [saved, settings, own, shared]) => {
      const next = selectProfile(
        directory(saved as Directory | undefined),
        choice,
        id,
      );
      if (copy && choice.action === "duplicate") {
        const [{ copySettings }, { duplicateShelf }] = copy;
        area.add(copySettings(settings), profileDatabase("settings", id));
        area.add(
          duplicateShelf(
            catalog === "catalog" ? own : shared,
            own,
            choice.playlists,
          ),
          profileDatabase("catalog", id),
        );
      }
      area.put(next, index);
      // A failed tab write must abort the same transaction. Do not retarget
      // this tab while the copy modules are loading or waiting on a lock.
      sessionStorage.setItem(tabKey, id);
      return next;
    },
  );
}

async function commit(choice: Choice, id: string, check: () => Promise<void>) {
  // Flush any commands that arrived before we took the lock.
  await check();
  const storage =
    choice.action === "duplicate" ? windowStorageFor(id) : undefined;
  if (storage?.length) throw Error("This profile already has window settings.");
  if (choice.action === "duplicate" && storage)
    installProfileStorage(storage, choice.storage);
  try {
    return await publish(choice, id);
  } catch (error) {
    storage?.clear();
    if (sessionStorage.getItem(tabKey) !== pinned)
      sessionStorage.setItem(tabKey, pinned);
    throw error;
  }
}

function reopen() {
  const { pathname } = location;
  // A listener can become a DJ without first navigating to the desk.
  const app = /\/app(?:\.html)?$/.test(pathname)
    ? pathname
    : new URL("app.html", location.href).pathname;
  location.replace(app);
}

/** A reload is deliberate. Worklet, MIDI, visuals and every window reader
 * start together. Do not replay a room invitation from the previous visit. */
export async function profileCommand(
  request: Record<string, unknown>,
  check: () => Promise<void>,
): Promise<Directory> {
  requireProfile();
  const current = await readProfiles(pinned);
  if (request.action === "list") return current;
  const choice = profileChoice(request);
  const id = choice.action === "switch" ? choice.id : crypto.randomUUID();
  selectProfile(current, choice, id);
  if (id === pinned) return current;
  await check();
  if (committing) throw Error("Already switching profiles.");
  let resume!: () => void;
  committing = new Promise<void>((resolve) => {
    resume = resolve;
  });
  try {
    const next = await commit(choice, id, check);
    window.setTimeout(reopen, 0);
    return next;
  } catch (error) {
    committing = undefined;
    resume();
    throw error;
  }
}
