import {
  createElement,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  send,
  complain,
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
import { SharingPanel } from "./sharing-panel";

type Access = {
  preview: boolean;
  dj: boolean;
  download: boolean;
  contribute: boolean;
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
  revision: number;
  loaded: boolean;
};
export type SharingState = {
  epoch: number;
  device: string;
  friends: Friend[];
  rules: ShareRule[];
  people: { role: Role; name: string; device?: string }[];
  lists: { key: string; title: string }[];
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
  | SharedIndex
  | SharedPage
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
export function setRoomShare(enabled: boolean) {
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
  let next =
    room === response.room ? crates.filter((c) => people.has(c.owner)) : [];
  room = response.room;
  let changed =
    next.length !== crates.length || sharingHere !== !!response.roomShare;
  sharingHere = !!response.roomShare;
  for (const event of response.events) {
    const previous = next;
    next = applyEvent(previous, event, people);
    changed ||= previous !== next;
  }
  if (changed) publish(next);
}

function applyEvent(
  crates: SharedCrate[],
  event: Update,
  people: ReadonlyMap<Role, string>,
): SharedCrate[] {
  switch (event.op) {
    case "index":
      if (!event.offset) indexGeneration++;
      return indexCrates(crates, event, people, indexGeneration, waiting);
    case "page":
      return addPage(crates, event);
    case "sound":
      if (requested === event.owner) {
        requested = undefined;
        listen(event.data);
      }
      break;
    case "added":
      complain("Added to the shared playlist.");
      break;
    case "saved":
      complain("Saved to " + event.path);
      break;
    case "denied":
      complain("Shared track unavailable");
      return crates.map((c) =>
        c.owner === event.owner && c.loading
          ? { ...c, loading: false, loaded: true }
          : c,
      );
    case "opened":
      opened.set(event.id, event.file);
      return [...crates];
    case "refused":
      complain("Shared track unavailable");
      break;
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
export async function sharedLoad(owner: Role, id: string, side: Side) {
  await request("load", { owner, id, side });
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
export async function sharedContribute(
  owner: Role,
  key: string,
  ids: string[],
) {
  await request("add", { owner, key, ids });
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
    save: async (rules: ShareRule[], friends: Friend[]) => {
      await request("save", {
        epoch: panel.state.epoch,
        policy: { rules, friends },
      });
    },
  });
}
