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

export function restartWarning(
  playing: boolean,
  recording?: "background" | "manual",
) {
  const actions = [
    playing && "stop playback",
    recording === "manual" && "save your recording",
    recording === "background" && "save your background recording",
    "restart Selecta",
  ].filter((text): text is string => !!text);
  return (
    "This will end your session, " +
    new Intl.ListFormat("en").format(actions) +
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

export function djMessage(raw: string) {
  return Array.from(raw.replace(hidden, "").replace(/[\u2028\u2029]/gu, ""))
    .slice(0, 120)
    .join("");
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
  color?: [number, number, number] | null;
  profile?: { id: string; slug: string } | null;
};
// A side is a logical deck, independent of screen order. A reload of the
// same file is still a new performance of that track.
export type DeckTarget = { side: number; id: string; rev: number };
export type ReactionBubble = { kind: string; from: string; deck?: DeckTarget };
type Play = { id: string; rev: number; playing: boolean };
export function samePlay(target: DeckTarget, track?: Play | null) {
  return !!track?.playing && track.id === target.id && track.rev === target.rev;
}
export type RoomSettings = {
  listing: string | null;
  listed: string;
  requests: boolean;
  reactions: boolean;
  deck_reactions?: boolean;
  dj_colors?: boolean;
  friend_cards?: boolean;
  annotations?: boolean;
  chat_and_pins?: boolean;
  clear_pinned_drawings?: boolean;
  cursors?: boolean;
  open_control?: boolean;
  split_decks?: Partial<Record<string, number[]>>;
  deck_limits?: import("./room-deck-policy").DeckLimits;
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
        nevers?: import("./room-nevers").Nevers;
        timing?: { leader: string | null };
        reactions?: {
          id: number;
          role: string;
          kind: string;
          deck?: DeckTarget;
        }[];
      };
    }
  | undefined;
export type Feed = {
  inRoom: boolean;
  access: string;
  live: boolean;
  name: string;
  settings: RoomSettings | null;
  nevers?: import("./room-nevers").Nevers;
  count: number;
  names: string[];
  /** May answer requests: the owner, a moderator or the leader. */
  host: boolean;
  incoming: { role: string; name: string; person?: RoomPerson }[];
  ask: Ask;
  // Our own request has appeared in the room's list.
  queued: boolean;
  // We took it back. That is not an answer.
  withdrawn: boolean;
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
  host: false,
  incoming: [],
  ask: "idle",
  queued: false,
  withdrawn: false,
  seen: -1,
};
export function readRoom(
  prev: Feed,
  r: RoomRead,
  decks: readonly Play[] = [],
  display: (p: RoomPerson) => string = (p) => p.name,
) {
  const g = r?.group;
  if (!r || !g || g.ended) return { feed: outside, bubbles: [] };
  const me = g.people.find((p) => p.role === r.role);
  const name = (role: string) => {
    const p = g.people.find((p) => p.role === role);
    return p ? display(p) : "";
  };
  const listeners = g.people.filter(
    (p) => p.access === "listener" && p.connected,
  );
  const asks = g.requests ?? [];
  const reactions = g.reactions ?? [];
  const top = reactions.reduce((m, x) => Math.max(m, x.id), -1);
  // Joining shows no backlog, and a new session may count from zero again.
  const fresh = !prev.inRoom || top < prev.seen;
  const bubbles: ReactionBubble[] = fresh
    ? []
    : reactions
        .filter(
          (x) =>
            x.id > prev.seen &&
            (!x.deck || samePlay(x.deck, decks[x.deck.side])),
        )
        .map((x) => ({
          kind: x.kind,
          from: name(x.role),
          ...(x.deck && { deck: x.deck }),
        }));
  const { withdrawn } = prev;
  let { ask, queued } = prev;
  if (asks.includes(r.role)) {
    ask = withdrawn ? "idle" : "pending";
    queued = true;
  } else if (queued) {
    queued = false;
    // Turning requests off clears the list without an answer.
    ask =
      me?.access !== "listener"
        ? "accepted"
        : withdrawn || g.settings?.requests === false
          ? "idle"
          : "declined";
  }
  const feed: Feed = {
    inRoom: true,
    access: me?.access ?? "",
    live: !!me?.live,
    name: me?.name ?? "",
    settings: g.settings ?? null,
    nevers: g.nevers,
    count: listeners.length,
    names: listeners.map(display).filter(Boolean),
    host:
      me?.access === "owner" ||
      me?.access === "moderator" ||
      (me?.access === "member" && g.timing?.leader === r.role),
    incoming: asks.map((role) => ({
      role,
      name: name(role),
      person: g.people.find((p) => p.role === role),
    })),
    ask,
    queued,
    withdrawn,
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

export const reactionNames: Record<ReactionKind, string> = {
  fire: "Fire",
  hands: "Hands up",
  heart: "Heart",
  wow: "Wow",
  laugh: "Laugh",
  wave: "Wave",
};
