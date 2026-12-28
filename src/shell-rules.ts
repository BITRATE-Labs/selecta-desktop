// Pure rules for the title-bar update button and the B2B welcome. No imports,
// so Tests/shell.mjs can run them directly in Node.

export type UpdateView = {
  policy: string;
  pending: boolean;
  downloaded?: boolean;
  progress?: number | null;
  update: { build: { app: string } } | null;
};

// null renders nothing.
export function updateButton(s: UpdateView | undefined, restarting: boolean) {
  if (!s?.update) return null;
  const version = s.update.build.app;
  if (s.pending || (s.downloaded && s.policy !== "off"))
    return {
      label: restarting ? "Restarting…" : "Update ready",
      version,
      ready: true,
    };
  if (s.progress != null)
    return {
      label:
        s.progress === 100
          ? "Checking update…"
          : "Downloading " + s.progress + "%",
      version,
      ready: false,
    };
  if (s.policy === "off") return null;
  return { label: "Update " + version, version, ready: false };
}

// What a restart would stop, as one sentence. Empty means restart right away.
// An automatic recording is saved without asking.
// A computer keeping time for others is asked by the existing close guard.
export function restartWarning(
  playing: boolean,
  recording: boolean,
  room: "solo" | "member" | "keeper",
) {
  if (room === "keeper") return "";
  const parts = [
    playing && "stop playback of all tracks",
    recording && "save your current recording",
    room === "member" && "disconnect you from the room",
  ].filter(Boolean);
  if (!parts.length) return "";
  const last = parts.pop();
  return (
    "Restarting now will " +
    (parts.length ? parts.join(", ") + " and " : "") +
    last +
    "."
  );
}

export const nameLimit = 28;
// Control characters and bidirectional overrides can disguise a name in the room.
const hidden = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;
export function djName(raw: string) {
  const clean = raw.replace(hidden, "").replace(/\s+/g, " ").trim();
  return Array.from(clean).slice(0, nameLimit).join("").trim();
}

// The room sends no events. Requests, reactions, the audience and settings
// arrive in each snapshot's room group, and the feed is the difference.
export type Ask = "idle" | "pending" | "accepted" | "declined";
type RoomPerson = {
  role: string;
  name: string;
  access: string;
  live: boolean;
  connected: boolean;
};
export type RoomSettings = {
  listing: string | null;
  listed: string;
  requests: boolean;
  reactions: boolean;
  open_control?: boolean;
  split_decks?: Partial<Record<string, number[]>>;
  auto_approve?: boolean;
  ask_library?: boolean;
  theme?: import("./room-colors").RoomTheme | null;
};
export type RoomRead =
  | {
      role: string;
      group?: {
        ended: string | null;
        people: RoomPerson[];
        settings?: RoomSettings;
        requests?: string[];
        reactions?: { id: number; role: string; kind: string }[];
      };
    }
  | undefined;
export type Feed = {
  inRoom: boolean;
  access: string;
  live: boolean;
  name: string;
  settings: RoomSettings | null;
  count: number;
  names: string[];
  incoming: { role: string; name: string }[];
  ask: Ask;
  // Our own request has appeared in the room's list.
  queued: boolean;
  // Highest reaction id shown or skipped as backlog.
  seen: number;
};
export const outside: Feed = {
  inRoom: false,
  access: "",
  live: false,
  name: "",
  settings: null,
  count: 0,
  names: [],
  incoming: [],
  ask: "idle",
  queued: false,
  seen: -1,
};
export function readRoom(prev: Feed, r: RoomRead) {
  const g = r?.group;
  if (!r || !g || g.ended) return { feed: outside, bubbles: [] };
  const me = g.people.find((p) => p.role === r.role);
  const name = (role: string) =>
    g.people.find((p) => p.role === role)?.name ?? "";
  const listeners = g.people.filter(
    (p) => p.access === "listener" && p.connected,
  );
  const asks = g.requests ?? [];
  const reactions = g.reactions ?? [];
  const top = reactions.reduce((m, x) => Math.max(m, x.id), -1);
  // Joining shows no backlog, and a new session may count from zero again.
  const fresh = !prev.inRoom || top < prev.seen;
  const bubbles = fresh
    ? []
    : reactions
        .filter((x) => x.id > prev.seen)
        .map((x) => ({ kind: x.kind, from: name(x.role) }));
  let { ask, queued } = prev;
  if (asks.includes(r.role)) {
    ask = "pending";
    queued = true;
  } else if (queued) {
    queued = false;
    // Turning requests off clears the list without an answer.
    ask =
      me?.access !== "listener"
        ? "accepted"
        : g.settings?.requests === false
          ? "idle"
          : "declined";
  }
  const feed: Feed = {
    inRoom: true,
    access: me?.access ?? "",
    live: !!me?.live,
    name: me?.name ?? "",
    settings: g.settings ?? null,
    count: listeners.length,
    names: listeners.map((p) => p.name).filter(Boolean),
    incoming: asks.map((role) => ({ role, name: name(role) })),
    ask,
    queued,
    seen: fresh ? top : Math.max(top, prev.seen),
  };
  return { feed, bubbles };
}

// Reaction bubbles reuse a fixed set of nodes. A full set drops the reaction
// rather than growing the page during a set.
export const bubbleCap = 12;
export const bubbleLife = 2600;
export function claimSlot(ends: number[], now: number) {
  return ends.findIndex((end) => end <= now);
}
// The room's fixed set, in its order.
export const reactionKinds = {
  fire: "🔥",
  hands: "🙌",
  heart: "❤️",
  wow: "😮",
  laugh: "😂",
  wave: "👋",
} as const;
export type ReactionKind = keyof typeof reactionKinds;
