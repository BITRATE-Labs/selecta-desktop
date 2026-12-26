// Public rooms, requests to play, reactions and the audience. The room sends
// no events: everything here is read from each snapshot's room group.
import { useSyncExternalStore } from "react";
import { complain, issue, send, type PublicRoom, type Room } from "./api";
import { djName, outside, readRoom, type Feed } from "./shell-rules";

import type { Listing } from "./room-preferences";
export type { Listing } from "./room-preferences";
export type Bubble = { kind: string; from: string };

export const listPublicRooms = (code?: string) =>
  send<PublicRoom[]>("public_rooms", code ? { code } : {});
const manage = (change: object) => issue("manage", { change });
// Owner only, and only rooms with a code. The relay's answer arrives as
// settings.listed.
export const setListing = (name: string | null) =>
  manage({ action: "listing", name });
export const setOpenControl = (enabled: boolean) =>
  manage({ action: "open_control", enabled });
export const setAutoApprove = (enabled: boolean) =>
  manage({ action: "auto_approve", enabled });
export const setSettings = (requests: boolean, reactions: boolean) =>
  manage({ action: "settings", requests, reactions });
export const respond = (target: string, accept: boolean) =>
  manage({ action: "answer", target, accept });
export const sendReaction = (kind: string) => issue("react", { kind });

type State = Feed & { hidden: boolean };
let feed: State = {
  ...outside,
  hidden: localStorage.getItem("selecta-hide-reactions") === "1",
};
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
let start: Listing | undefined;
export const startWith = (l: Listing) => void (start = l);
// The public invitation this computer joined with. A listener's name is fixed
// at join, so adding one means joining again.
let joined = "";
export const joinedWith = (invite: string) => void (joined = invite);
let after: (() => void) | undefined;
let askedAt = 0;
/** Between leaving without a name and coming back with one. */
export const rejoining = () => !!after;

// Call with every snapshot's room.
export function roomSnapshot(r: Room | undefined) {
  const { feed: next, bubbles: shown } = readRoom(feed, r);
  if (next.ask === "pending" && !next.queued && Date.now() - askedAt > 5000)
    next.ask = "idle"; // The room refused; its notice says why.
  if (!next.inRoom && !feed.inRoom) return;
  if (!feed.hidden) shown.forEach((b) => bubbles.forEach((show) => show(b)));
  if (next.ask === "accepted" && feed.ask === "pending")
    complain("The host said yes. Take a free deck to play.");
  if (JSON.stringify(next) !== JSON.stringify({ ...feed, hidden: undefined }))
    patch(next);
  if (!next.live) return;
  if (start && next.access === "owner") {
    const l = start;
    start = undefined;
    if (
      next.settings?.open_control != null &&
      next.settings.open_control !== l.openControl
    )
      void setOpenControl(l.openControl);
    if (l.listed) void setListing(djName(l.name) || next.name);
    if (!l.requests || !l.reactions) void setSettings(l.requests, l.reactions);
  }
  if (after && next.name) {
    const then = after;
    after = undefined;
    then();
  }
}

export function request() {
  askedAt = Date.now();
  patch({ ask: "pending" });
  return manage({ action: "request" });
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
    throw e;
  }
}
export function hideReactions(hidden: boolean) {
  try {
    localStorage.setItem("selecta-hide-reactions", hidden ? "1" : "");
  } catch {
    /* optional */
  }
  patch({ hidden });
}
