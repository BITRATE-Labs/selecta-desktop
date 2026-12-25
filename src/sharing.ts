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
  tracks: Song[];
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
type Update =
  | {
      op: "index";
      owner: Role;
      offset: number;
      revision: number;
      lists: (Access & { key: string; title: string })[];
    }
  | { op: "page"; owner: Role; key: string; tracks: Song[]; more: boolean }
  | { op: "saved"; path: string }
  | { op: "added" }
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
let sharingHere = false;
export function useRoomShare() {
  return useSyncExternalStore(subscribe, () => sharingHere);
}
export function setRoomShare(enabled: boolean) {
  return request("room_share", { enabled });
}
let indexGeneration = 0;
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
  const people = new Map(response.people.map((p) => [p.role, p.name]));
  let next =
    room === response.room ? crates.filter((c) => people.has(c.owner)) : [];
  room = response.room;
  let changed =
    next.length !== crates.length || sharingHere !== !!response.roomShare;
  sharingHere = !!response.roomShare;
  for (const event of response.events) {
    switch (event.op) {
      case "index": {
        if (!event.offset) {
          indexGeneration++;
          next = next.filter((c) => c.owner !== event.owner);
        }
        const name = people.get(event.owner);
        if (name)
          for (const item of event.lists) {
            if (
              !next.some((c) => c.owner === event.owner && c.key === item.key)
            )
              next.push({
                ...item,
                name,
                owner: event.owner,
                tracks: [],
                loading: false,
                loaded: false,
                revision: indexGeneration,
              });
          }
        changed = true;
        break;
      }
      case "page":
        next = next.map((c) =>
          c.owner === event.owner && c.key === event.key
            ? {
                ...c,
                loaded: !event.more,
                loading: event.more,
                tracks: c.tracks.concat(
                  event.tracks.map((t) => ({ ...t, path: "", remote: true })),
                ),
              }
            : c,
        );
        changed = true;
        break;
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
        next = next.map((c) =>
          c.owner === event.owner && c.loading
            ? { ...c, loading: false, loaded: true }
            : c,
        );
        changed = true;
        complain("Shared track unavailable. Check access with the DJ.");
        break;
    }
  }
  if (changed) publish(next);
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
export function useSharedContents(crate: SharedCrate | undefined) {
  const owner = crate?.owner,
    key = crate?.key,
    revision = crate?.revision;
  useEffect(() => {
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
  }, [owner, key, revision]);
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
  complain("Downloading to Selecta’s Downloads folder…");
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
