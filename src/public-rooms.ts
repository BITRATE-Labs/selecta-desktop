import { readActivity, type Activity } from "./chat-activity";
import { deckLimits, type RoomAllocation } from "./room-deck-policy";
import { contacts } from "./room-social-session";
import { myRoomTheme } from "./theme-session";
import { followNevers } from "./room-nevers";
import { displayName, followIdentity, rememberColor } from "./room-identity";
import { bytes } from "./room-colors";
import type { Hex } from "./color-value";
import { getSetting, setSetting, subscribeSettings } from "./settings-store";
// Public rooms, requests to play, reactions and the audience. The room sends
// no events: everything here is read from each snapshot's room group.
import { useSyncExternalStore } from "react";
import { complain, issue, send, type PublicRoom, type Room } from "./api";
import {
  djName,
  outside,
  readRoom,
  type Feed,
  type DeckTarget,
  type ReactionBubble,
} from "./shell-rules";
import type {
  Deck,
  Person,
  RoomAnnotation,
  RoomPointer,
} from "./desk-snapshot";

import type { Listing } from "./room-preferences";
export type { Listing } from "./room-preferences";
export type Bubble = ReactionBubble;

export const listPublicRooms = (code?: string) =>
  send<PublicRoom[]>("public_rooms", code ? { code } : {});
const manage = (change: object) => issue("manage", { change });
const publishColor = (color: Hex | null) =>
  manage({ action: "dj_color", color: color ? bytes(color) : null });
export function chooseDjColor(color: Hex | null) {
  rememberColor(color);
  return publishColor(color);
}
// Owner only, and only rooms with a code. The relay's answer arrives as
// settings.listed.
export const setListing = (name: string | null) =>
  manage({ action: "listing", name });
export const setOpenControl = (enabled: boolean) =>
  manage({ action: "open_control", enabled });
export const setSplitDecks = (enabled: boolean, allocation: RoomAllocation) =>
  manage({
    action: "split_decks",
    enabled,
    ...(enabled && { deck_limits: deckLimits(allocation) }),
  });
export const setThemeOffer = (enabled: boolean) =>
  manage({ action: "theme", theme: enabled ? myRoomTheme() : null });
export const setLibraryPrompt = (enabled: boolean) =>
  manage({ action: "ask_library", enabled });
export const setRoomCursors = (enabled: boolean) =>
  manage({ action: "cursors", enabled });
export const setAutoApprove = (enabled: boolean) =>
  manage({ action: "auto_approve", enabled });
export const setSettings = (requests: boolean, reactions: boolean) =>
  manage({ action: "settings", requests, reactions });
export const respond = (target: string, accept: boolean, never = false) =>
  manage({ action: "answer", target, accept, never });
export const forgive = (id: string) => manage({ action: "forgive", id });
export const setAnnotations = (enabled: boolean) =>
  manage({ action: "annotations", enabled });
export const sendReaction = (kind: string, deck?: DeckTarget) =>
  issue("react", deck ? { kind, deck } : { kind });
export const sendAnnotation = (message: RoomAnnotation) =>
  issue("annotate", { message });
export const sendCut = (deck: DeckTarget) =>
  void sendAnnotation({ kind: "cut", deck });
type Places = RoomPointer["places"];
const ownPings = new Set<(places: Places) => void>();
export function onOwnPing(show: (places: Places) => void) {
  ownPings.add(show);
  return () => void ownPings.delete(show);
}
export function sendPing(places: Places) {
  ownPings.forEach((show) => show(places));
  if (feed.live) void sendAnnotation({ kind: "ping", places });
}

// Something a listener did that needs a deck: a track or a deck's name, and
// what the room's next DJ will do with it.
type Wish = { what: string; verb?: "load" | "play"; run: () => void };
type State = Feed & {
  hidden: boolean;
  wish?: Wish;
  activity: Activity[];
  gone: Person[];
};
let feed: State = {
  ...outside,
  hidden: getSetting("room.hideReactions"),
  activity: [],
  gone: [],
};
const empty = { lines: [], gone: [] };
let log: ReturnType<typeof readActivity>;
const watchers = new Set<() => void>();
const bubbles = new Set<(r: Bubble) => void>();
function patch(next: Partial<State>) {
  feed = { ...feed, ...next };
  watchers.forEach((w) => w());
}
export function useRoomFeed() {
  return useSyncExternalStore(
    (w) => {
      watchers.add(w);
      return () => watchers.delete(w);
    },
    () => feed,
  );
}
export function onReaction(show: (r: Bubble) => void) {
  bubbles.add(show);
  return () => void bubbles.delete(show);
}

// Start-a-room choices wait until the new owner is live in the room.
let start: (Listing & { showFriends: boolean }) | undefined;
export const startWith = (l: Listing, showFriends = false) =>
  void (start = { ...l, showFriends });
// The public invitation this computer joined with. A listener's name is fixed
// at join, so adding one means joining again.
let joined = "";
export const joinedWith = (invite: string) => void (joined = invite);
let after: (() => void) | undefined;
let askedAt = 0;
/** Between leaving without a name and coming back with one. */
export const rejoining = () => !!after;

function announceRoom(next: Feed, shown: Bubble[]) {
  if (!feed.hidden) shown.forEach((b) => bubbles.forEach((show) => show(b)));
  if (feed.wish && !next.inRoom && !after) dropWish();
  if (next.ask === "accepted" && feed.ask === "pending" && !feed.wish)
    complain("The host said yes. Take a free deck to play.");
  if (
    JSON.stringify(next) !==
    JSON.stringify({
      ...feed,
      hidden: undefined,
      wish: undefined,
      activity: undefined,
      gone: undefined,
    })
  )
    patch(next);
}

function inviteGuests(l: Listing, settings: Feed["settings"]) {
  if (l.allowCursors === false) {
    if (settings?.cursors != null) void setRoomCursors(false);
    else complain("This room version can’t turn off cursors for everyone.");
  }
  if (l.offerTheme) {
    if (settings?.theme !== undefined) void setThemeOffer(true);
    else complain("This room version can’t offer a theme.");
  }
  if (l.askLibrary) {
    if (settings?.ask_library != null) void setLibraryPrompt(true);
    else complain("This room version can’t ask DJs to share libraries.");
  }
}

function startRoom(next: Feed) {
  if (start && next.access === "owner") {
    const l = start;
    start = undefined;
    if (
      next.settings?.open_control != null &&
      next.settings.open_control !== l.openControl
    )
      void setOpenControl(l.openControl);
    if (l.splitDecks) void setSplitDecks(true, l);
    inviteGuests(l, next.settings);
    if (l.listed) void setListing(djName(l.name) || next.name);
    else if (l.showFriends) {
      if (next.settings?.friend_cards)
        void contacts.discover(djName(l.name) || next.name || "Room");
      else complain("Update the room to show it to friends.");
    }
    if (!l.requests || !l.reactions) void setSettings(l.requests, l.reactions);
  }
}

// Call with every snapshot's room.
export function roomSnapshot(r: Room | undefined, decks: Deck[]) {
  followIdentity(r, publishColor);
  followNevers(r, (list) => void manage({ action: "nevers", list }));
  const { feed: next, bubbles: shown } = readRoom(feed, r, decks, (p) =>
    displayName(p, r?.group?.people),
  );
  if (next.ask === "pending" && !next.queued && Date.now() - askedAt > 5000)
    next.ask = "idle"; // The room refused; its notice says why.
  if (!next.inRoom && !feed.inRoom) return;
  contacts.follow(r, next.count);
  announceRoom(next, shown);
  log = readActivity(log, r, decks, Date.now());
  const { lines: activity, gone } = log ?? empty;
  if (activity !== feed.activity || gone !== feed.gone)
    patch({ activity, gone });
  if (!next.live) return;
  startRoom(next);
  if (after && next.name) {
    const then = after;
    after = undefined;
    then();
  }
}

/** Everything a listener needs a deck for passes here. True means "Join as DJ?"
 * is open (audience.tsx) and `run` follows once they are a DJ. */
export function asDj(what: string, verb: Wish["verb"], run: () => void) {
  if (feed.access !== "listener") return false;
  patch({
    wish: { what, verb, run },
    ask: feed.ask === "declined" ? "idle" : feed.ask,
  });
  return true;
}
export const dropWish = () => patch({ wish: undefined });
/** Call once the page has drawn this person as a DJ, so `run` sees the new rights. */
export function runWish() {
  const { wish, live, access, ask } = feed;
  if (!wish || !live || access === "listener") return;
  dropWish();
  if (ask !== "declined") wish.run();
}

export function request() {
  askedAt = Date.now();
  patch({ ask: "pending", withdrawn: false });
  return manage({ action: "request" });
}
export function withdraw() {
  patch({ ask: "idle", withdrawn: true });
  return manage({ action: "withdraw" });
}
// Anonymous listeners choose a name, rejoin with it, then do what they asked.
export async function named(name: string, then: () => void) {
  if (feed.name) return then();
  if (!joined) throw Error("Leave the room and join again with a name.");
  after = then;
  try {
    // A listener is renaming themselves, even if other DJs are playing.
    await send("offline", {
      endShared: feed.live && feed.access === "listener",
    });
    await send("join", { invite: joined, name, attempt: Date.now() });
  } catch (e) {
    after = undefined;
    dropWish();
    throw e;
  }
}
subscribeSettings(() => {
  const hidden = getSetting("room.hideReactions");
  if (hidden !== feed.hidden) patch({ hidden });
});
export function hideReactions(hidden: boolean) {
  setSetting("room.hideReactions", hidden);
}
