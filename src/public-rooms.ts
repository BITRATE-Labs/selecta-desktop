// Public rooms, requests to play, reactions and the audience. Everything that
// talks to the relay is a stub, wired in the public-rooms merge. Until then
// nothing here touches the network and no event arrives.
import { useSyncExternalStore } from "react";
import { askNext, type Ask, type ReactionKind } from "./shell-rules";

export type PublicRoom = {
  id: string;
  name: string;
  host: string;
  listeners: number;
  startedAt: number;
};
export type Listing = {
  name: string;
  listed: boolean;
  requests: boolean;
  reactions: boolean;
};
export type PlayRequest = { id: string; from: string };
export type Reaction = { kind: ReactionKind; from: string };
export type RoomEvent =
  | { type: "room"; listener: boolean; requests: boolean; reactions: boolean }
  | { type: "audience"; count: number; names: string[] }
  | { type: "request"; request: PlayRequest }
  | { type: "withdrawn"; id: string }
  | { type: "answer"; accepted: boolean }
  | { type: "reaction"; reaction: Reaction }
  | { type: "left" };

// wired in the public-rooms merge
export async function listPublicRooms(): Promise<PublicRoom[]> {
  return [];
}
// wired in the public-rooms merge: extra fields for the host flow's "room" command.
export const listing: (room: Listing) => object = () => ({});
// wired in the public-rooms merge: a listener asks the host for a deck.
async function sendRequest(): Promise<void> {}
// wired in the public-rooms merge: the host answers one request.
const sendAnswer: (
  id: string,
  accept: boolean,
) => Promise<void> = async () => {};
// wired in the public-rooms merge: one reaction from the fixed set.
export const sendReaction: (
  kind: ReactionKind,
) => Promise<void> = async () => {};

type Feed = {
  listener: boolean;
  requests: boolean;
  reactions: boolean;
  count: number;
  names: string[];
  incoming: PlayRequest[];
  ask: Ask;
  hidden: boolean;
};
const outside = {
  listener: false,
  requests: false,
  reactions: false,
  count: 0,
  names: [],
  incoming: [],
};
let feed: Feed = {
  ...outside,
  ask: "idle",
  hidden: localStorage.getItem("selecta-hide-reactions") === "1",
};
const watchers = new Set<() => void>();
const bubbles = new Set<(r: Reaction) => void>();
function patch(next: Partial<Feed>) {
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
export function onReaction(show: (r: Reaction) => void) {
  bubbles.add(show);
  return () => void bubbles.delete(show);
}

// wired in the public-rooms merge: call for each event from the room stream.
export function roomEvent(e: RoomEvent) {
  if (e.type === "room") patch(e);
  else if (e.type === "audience") patch({ count: e.count, names: e.names });
  else if (e.type === "request")
    patch({ incoming: [...feed.incoming, e.request] });
  else if (e.type === "withdrawn")
    patch({ incoming: feed.incoming.filter((r) => r.id !== e.id) });
  else if (e.type === "answer")
    patch({ ask: askNext(feed.ask, e.accepted ? "accepted" : "declined") });
  else if (e.type === "reaction") {
    if (!feed.hidden) bubbles.forEach((show) => show(e.reaction));
  } else patch({ ...outside, ask: askNext(feed.ask, "left") });
}

export async function request() {
  patch({ ask: askNext(feed.ask, "ask") });
  try {
    await sendRequest();
  } catch (e) {
    patch({ ask: askNext(feed.ask, "failed") });
    throw e;
  }
}
export async function respond(requestId: string, accept: boolean) {
  await sendAnswer(requestId, accept);
  patch({ incoming: feed.incoming.filter((r) => r.id !== requestId) });
}
export function hideReactions(hidden: boolean) {
  try {
    localStorage.setItem("selecta-hide-reactions", hidden ? "1" : "");
  } catch {
    /* optional */
  }
  patch({ hidden });
}
