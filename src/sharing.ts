import {
  createElement,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  send,
  complain,
  offerUndo,
  onSettingsChanged,
  type Role,
  type Side,
  type Song,
} from "./api";
import {
  addPage,
  indexCrates,
  opened,
  roomBrowser,
  type ElsewhereList,
} from "./shared-browser";
import { missingRecording, roomCopies, type CopyPage } from "./room-copies";
import { SharingPanel } from "./sharing-panel";

type Access = {
  preview: boolean;
  dj: boolean;
  download: boolean;
  contribute: boolean;
  organize: boolean;
};
export type ShareRule = Access & {
  scope: string;
  audience: string;
  browse: boolean;
};
export type Friend = { device: string; name: string; trusted: boolean };
export type SharedCrate = Access & {
  owner: Role;
  name: string;
  key: string;
  title: string;
  /** Folders around it, outermost first. */
  folder?: string[];
  tracks: Song[];
  /** Pages of this list that are not shown yet. */
  coming: Song[];
  loading: boolean;
  /** The owner's revision for writes. Revision below tracks local refetches. */
  version: number;
  revision: number;
  loaded: boolean;
};
export type SharingState = {
  epoch: number;
  inRoom?: boolean;
  contributions?: number;
  device: string;
  friends: Friend[];
  rules: ShareRule[];
  people: { role: Role; name: string; device?: string }[];
  lists: { key: string; title: string; folder?: string[]; entries?: number }[];
};
export type SharedIndex = {
  op: "index";
  owner: Role;
  offset: number;
  revision: number;
  more: boolean;
  lists: (Access & { key: string; title: string; folder?: string[] })[];
};
export type SharedPage = {
  op: "page";
  owner: Role;
  key: string;
  tracks: (Song & { seconds?: number })[];
  more: boolean;
};
type Update =
  | EditReply
  | { op: "suppliers"; files: Record<string, Role> }
  | SharedIndex
  | SharedPage
  | CopyPage
  | { op: "saved"; path: string }
  | { op: "added" }
  | { op: "opened"; id: string; file: string }
  | { op: "refused" }
  | { op: "denied"; owner: Role }
  | { op: "sound"; owner: Role; data: string };
type Response = {
  room: number;
  people: SharingState["people"];
  settings?: SharingState;
  events: Update[];
  active?: boolean;
  roomShare?: boolean;
  reviewDownloads?: boolean;
};
let crates: SharedCrate[] = [];
const listeners = new Set<() => void>();
const snapshot = () => crates;
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function publish(next: SharedCrate[]) {
  crates = next;
  listeners.forEach((fn) => fn());
}
export function useSharedCrates() {
  return useSyncExternalStore(subscribe, snapshot);
}
let generation = 0;
let room = 0;
export const roomSession = () => room;
let here: SharingState["people"] = [];
/** A DJ in the room by their device, which stays the same in every room. */
export const deviceOf = (role: Role) =>
  here.find((p) => p.role === role)?.device ?? "";
export const roleOf = (device: string) =>
  here.find((p) => p.device === device)?.role;
let sharingHere = false;
export function useRoomShare() {
  return useSyncExternalStore(subscribe, () => sharingHere);
}
export function useSharingRoom() {
  return useSyncExternalStore(subscribe, () => room);
}
export function setRoomShare(enabled: boolean, expected: number) {
  if (!expected || expected !== room)
    return Promise.reject(
      Error("Room changed. Open the room to check your library."),
    );
  return request("room_share", { enabled });
}
let indexGeneration = 0;
const waiting = new Map<Role, SharedIndex["lists"]>();
let audio: AudioContext | undefined;
let playing: AudioBufferSourceNode | undefined;
let requested: Role | undefined;
function listen(data: string) {
  if (!audio) return;
  const bytes = atob(data);
  if (!bytes.length || bytes.length > 44000) return;
  const buffer = audio.createBuffer(1, bytes.length, 8000);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < bytes.length; i++)
    samples[i] = (bytes.charCodeAt(i) - 128) / 256;
  playing?.stop();
  playing = audio.createBufferSource();
  playing.buffer = buffer;
  playing.connect(audio.destination);
  playing.start();
}
function apply(response: Response) {
  here = response.people;
  const people = new Map(here.map((p) => [p.role, p.name]));
  const entered = room !== response.room;
  for (const { owner, finish } of edits.values())
    if (!people.has(owner))
      finish(undefined, Error("The playlist owner left the room."));
  if (entered) clearPeers();
  else {
    for (const { owner } of crates)
      if (!people.has(owner)) {
        roomCopies.forget(owner);
        waiting.delete(owner);
      }
  }
  let next = entered ? [] : crates.filter((c) => people.has(c.owner));
  // A load acknowledgement can omit the sharing state.
  const shared = response.roomShare ?? (!entered && sharingHere);
  let changed =
    entered || next.length !== crates.length || sharingHere !== shared;
  room = response.room;
  sharingHere = shared;
  for (const event of response.events) {
    const previous = next;
    next = applyEvent(previous, event, people);
    changed ||= previous !== next;
  }
  if (changed) publish(next);
}

function handleReply(
  event: Extract<
    Update,
    { op: "sound" | "edited" | "added" | "saved" | "refused" }
  >,
) {
  switch (event.op) {
    case "sound":
      if (requested === event.owner) {
        requested = undefined;
        listen(event.data);
      }
      break;
    case "edited": {
      const edit = edits.get(event.request);
      if (edit?.owner === event.owner) edit.finish(event.result);
      break;
    }
    case "added":
      complain("Added to the shared playlist.");
      break;
    case "saved":
      complain("Saved to " + event.path);
      break;
    case "refused":
      complain("Shared track unavailable");
      break;
  }
}

function applyEvent(
  crates: SharedCrate[],
  event: Update,
  people: ReadonlyMap<Role, string>,
): SharedCrate[] {
  switch (event.op) {
    case "suppliers":
      roomCopies.updateExact(event.files, people);
      return [...crates];
    case "copies":
      return roomCopies.accept(event) ? [...crates] : crates;
    case "index": {
      const name = people.get(event.owner);
      if (name != null) roomCopies.index(event, name);
      if (!event.offset) indexGeneration++;
      return indexCrates(crates, event, people, indexGeneration, waiting);
    }
    case "page":
      return addPage(crates, event);
    case "denied":
      roomCopies.forget(event.owner);
      complain("Shared track unavailable");
      return crates.map((c) =>
        c.owner === event.owner && c.loading
          ? { ...c, loading: false, loaded: true }
          : c,
      );
    case "opened":
      opened.set(event.id, event.file);
      return [...crates];
    default:
      handleReply(event);
  }
  return crates;
}
let queue: Promise<unknown> = Promise.resolve();
function request(action: string, params: Record<string, unknown> = {}) {
  const current = room;
  const session = generation;
  const task = queue.then(async () => {
    const reply = await send<Response>("sharing", {
      action,
      room: current,
      ...params,
    });
    if (session === generation) apply(reply);
    return reply;
  });
  queue = task.catch(() => {});
  return task;
}
function clearPeers() {
  for (const { finish } of edits.values())
    finish(undefined, Error("That room has ended."));
  waiting.clear();
  opened.clear();
  roomCopies.clear();
}

/** A playlist keeps its original rows. Borrowed audio is a room-only view. */
export function useRoomAudio(rows: Song[], localList: boolean) {
  const all = useSharedCrates();
  const shared = localList && all.length > 0;
  const wanted = useMemo(
    () => shared && rows.some(missingRecording),
    [rows, shared],
  );
  useEffect(() => {
    if (wanted && all.length)
      roomCopies.request((owner) => request("copies", { owner }));
  }, [wanted, all]);
  return useMemo(() => {
    if ((!wanted || !all.length) && !(localList && roomCopies.hasExact()))
      return rows;
    return rows.map((row) => roomCopies.resolve(row));
  }, [rows, wanted, all, localList]);
}

function readCrate(owner: string | undefined, key: string | undefined) {
  const current = crates.find((c) => c.owner === owner && c.key === key);
  if (!current || current.loaded || current.loading) return;
  publish(crates.map((c) => (c === current ? { ...c, loading: true } : c)));
  void request("fetch", { owner, key }).catch((e) => {
    publish(
      crates.map((c) =>
        c.owner === owner && c.key === key ? { ...c, loading: false } : c,
      ),
    );
    complain(e);
  });
}
export function useSharedContents(crate: SharedCrate | undefined) {
  const owner = crate?.owner,
    key = crate?.key,
    revision = crate?.revision;
  useEffect(() => readCrate(owner, key), [owner, key, revision]);
}
/** All tracks of a shared playlist, once they have arrived. */
export function sharedTracks({
  owner,
  key,
}: Pick<ElsewhereList, "owner" | "key">) {
  return new Promise<Song[]>((resolve, reject) => {
    let asked = -1;
    const look = () => {
      const crate = crates.find((c) => c.owner === owner && c.key === key);
      if (crate?.loading) return;
      // A changed library is read again. A failed read is not.
      if (crate && !crate.loaded && crate.revision !== asked) {
        asked = crate.revision;
        readCrate(owner, key);
        return;
      }
      stop();
      const [source] = crate?.loaded
        ? roomBrowser([crate]).sources.values()
        : [];
      if (source) resolve(source.tracks);
      else reject(Error("That playlist is no longer shared"));
    };
    const stop = subscribe(look);
    look();
  });
}
export async function sharedLoad(
  owner: Role,
  id: string,
  side: Side,
  replace?: import("./deck-load").LoadReplacement,
) {
  await request("load", { owner, id, side, replace });
}
export async function sharedPreview(owner: Role, id: string) {
  audio ??= new AudioContext();
  await audio.resume();
  requested = owner;
  await request("preview", { owner, id });
}
export async function sharedDownload(owner: Role, id: string) {
  await request("download", { owner, id });
  complain("Downloading…");
}
type EntryRef = { id: string; row: string };
type Change =
  | { action: "append"; ids: string[] }
  | { action: "move"; row: EntryRef; anchor: EntryRef; after: boolean }
  | { action: "remove"; rows: EntryRef[] }
  | { action: "undo"; removal: number };
type EditResult = "saved" | "duplicate" | "stale" | "denied" | "failed";
type EditReply = {
  op: "edited";
  owner: Role;
  request: number;
  result: EditResult;
};
type Target = Pick<SharedCrate, "owner" | "key" | "version">;
let sequence = 0;
const edits = new Map<
  number,
  { owner: Role; finish: (result?: EditResult, error?: unknown) => void }
>();

function edit(target: Target, change: Change, sharePlayback = false) {
  const { owner, key, version } = target;
  const current = crates.find((c) => c.owner === owner && c.key === key);
  const append = change.action === "append";
  if (!room || !current || !(append ? current.contribute : current.organize))
    return Promise.reject(Error("This playlist is no longer editable."));
  if (
    !append &&
    change.action !== "undo" &&
    (!current.loaded || current.version !== version)
  )
    return Promise.reject(
      Error("The playlist changed. Select the tracks again."),
    );
  const id = ++sequence;
  return new Promise<number>((resolve, reject) => {
    const timer = window.setTimeout(
      () =>
        finish(
          undefined,
          Error(
            "No reply from the playlist owner. Check the playlist before trying again.",
          ),
        ),
      12000,
    );
    function finish(result?: EditResult, error?: unknown) {
      if (!edits.delete(id)) return;
      window.clearTimeout(timer);
      if (error) reject(error);
      else if (result === "saved") resolve(id);
      else if (result === "duplicate") {
        complain("Already in the shared playlist.");
        resolve(0);
      } else if (result === "stale")
        reject(Error("The playlist changed. Select the tracks again."));
      else if (result === "denied")
        reject(Error("You no longer have permission to edit this playlist."));
      else
        reject(
          Error(
            "Couldn’t save the shared playlist. Check that the tracks are available.",
          ),
        );
    }
    edits.set(id, { owner, finish });
    // Polling uses the same send queue. The reply must be awaited outside it.
    void request("edit", {
      owner,
      key,
      revision: current.version ?? 0,
      request: id,
      change,
      sharePlayback,
    }).catch((error) => finish(undefined, error));
  });
}

function row(t: Song): EntryRef {
  if (!t.room_row)
    throw Error("This row can’t be edited. Refresh the playlist.");
  return { id: t.id, row: t.room_row };
}

export async function sharedMove(
  crate: Target,
  song: Song,
  anchor: Song,
  after: boolean,
) {
  if (song.room_row === anchor.room_row) return;
  await edit(crate, {
    action: "move",
    row: row(song),
    anchor: row(anchor),
    after,
  });
}

export async function sharedRemove(crate: SharedCrate, songs: Song[]) {
  if (songs.length > 256) throw Error("Remove up to 256 tracks at a time.");
  const session = room;
  const removal = await edit(crate, { action: "remove", rows: songs.map(row) });
  if (removal && session === room)
    offerUndo({
      text: `Removed ${songs.length} ${songs.length === 1 ? "track" : "tracks"} from ${crate.title}`,
      undo: () =>
        session === room
          ? edit(crate, { action: "undo", removal })
          : Promise.reject(Error("That room has ended.")),
    });
}

export async function sharedContribute(
  target: Target,
  ids: string[],
  sharePlayback: boolean,
) {
  if (!ids.length) return;
  const session = room;
  const step = sharePlayback ? 24 : 128;
  let changed = false;
  for (let n = 0; n < ids.length; n += step) {
    if (session !== room) throw Error("That room has ended.");
    const saved = await edit(
      target,
      { action: "append", ids: ids.slice(n, n + step) },
      sharePlayback,
    );
    changed ||= !!saved;
  }
  if (changed) complain("Added to the shared playlist.");
}
export async function roomShareCount() {
  const r = await request("settings");
  return r.settings?.rules.filter(
    (rule) => rule.audience === "room" && rule.browse,
  ).length;
}
export function openSharing(scope: string) {
  window.dispatchEvent(new CustomEvent("selecta-sharing", { detail: scope }));
}
export function SharingHost({ active }: { active: boolean }) {
  const [panel, set] = useState<{ state: SharingState; scope: string }>();
  useEffect(() => {
    function open(e: Event) {
      const scope = (e as CustomEvent<string>).detail;
      void request("settings")
        .then((r) => {
          if (!r.settings) return;
          if (
            scope !== "all" &&
            !r.settings.lists.some((l) => l.key === scope)
          ) {
            complain("Choose a public playlist with local tracks to share.");
            return;
          }
          set({ scope, state: r.settings });
        })
        .catch(complain);
    }
    window.addEventListener("selecta-sharing", open);
    return () => window.removeEventListener("selecta-sharing", open);
  }, []);
  useEffect(() => {
    if (!active) {
      sharingHere = false;
      room = 0;
      here = [];
      playing?.stop();
      requested = undefined;
      clearPeers();
      publish([]);
      return;
    }
    let stopped = false;
    let timer = 0;
    let failed = false;
    let refresh = true;
    async function poll() {
      let delay = 250;
      try {
        const result = await request("poll", { refresh });
        refresh = false;
        failed = false;
        if (result.active || result.events.length) delay = 25;
      } catch (e) {
        if (!failed && !stopped) complain(e);
        failed = true;
        delay = 2500;
      }
      if (!stopped) timer = window.setTimeout(poll, delay);
    }
    void poll();
    return () => {
      generation++;
      stopped = true;
      window.clearTimeout(timer);
      playing?.stop();
      requested = undefined;
      clearPeers();
      publish([]);
    };
  }, [active]);
  // An agent saved sharing or trust while the panel is open: show its
  // rules, not the ones read at open.
  const scope = panel?.scope;
  useEffect(() => {
    if (scope === undefined) return;
    return onSettingsChanged(() => {
      void request("settings").then((r) => {
        if (r.settings) set({ scope, state: r.settings });
      }, complain);
    });
  }, [scope]);
  if (!panel) return null;
  return createElement(SharingPanel, {
    key: panel.state.epoch,
    ...panel,
    close: () => set(undefined),
    stopContributions: async () => {
      await request("stop_contributions");
      set((p) => p && { ...p, state: { ...p.state, contributions: 0 } });
    },
    save: async (
      rules: ShareRule[],
      friends: Friend[],
      confirmDownloads: boolean,
    ) => {
      const result = await request("save", {
        epoch: panel.state.epoch,
        policy: { rules, friends },
        confirmDownloads,
      });
      return !result.reviewDownloads;
    },
  });
}
