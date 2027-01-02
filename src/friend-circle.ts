// The people around this DJ: friends, requests, who is here and with whom they
// played. One report every two minutes says that this app is open and brings
// all of it back, with the sharing state of the Vault.
import { useSyncExternalStore } from "react";
import { send } from "./api";
import { browserMusic } from "./browser-music";
import { refreshFriends, vaultReported } from "./friend-client";
import type { Friends as Sharing } from "./friend-vault";
import {
  readAdded,
  readCircle,
  type Added,
  type Circle,
  type Known,
} from "./selecta-data";

type State = {
  member?: string;
  edit: boolean;
  circle?: Circle;
  problem?: string;
  /** The list is on the screen. */
  open: boolean;
  /** Played with in the room that was just left, and no friends yet. */
  together: Known[];
};
let state: State = { edit: false, open: false, together: [] };
const listeners = new Set<() => void>();
function change(next: Partial<State>) {
  state = { ...state, ...next };
  for (const fn of listeners) fn();
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export const circleState = () => state;
export const useCircle = () => useSyncExternalStore(subscribe, circleState);

const slow = 120_000,
  fast = 30_000;
let timer: number | undefined;
let asked = 0;
let last = 0;
let playing = false;
let watching = false;

export function connectCircle(member?: string, edit = false) {
  if (member === state.member && edit === state.edit) return;
  asked++;
  change({
    member,
    edit,
    circle: undefined,
    problem: undefined,
    together: [],
  });
  clearTimeout(timer);
  if (member) void refreshCircle();
}
/** Asks again now, and after that at the usual pace. */
export async function refreshCircle() {
  const { member, edit } = state;
  if (!member || !watching) return;
  const mine = ++asked;
  last = Date.now();
  clearTimeout(timer);
  try {
    const raw = await send<{ vault?: Sharing }>(
      "selecta",
      edit ? { op: "friend_here", member, playing } : { op: "friends", member },
    );
    if (mine !== asked) return;
    if (raw.vault) vaultReported(member, raw.vault);
    change({ circle: readCircle(raw), problem: undefined });
  } catch (error) {
    if (mine !== asked) return;
    change({ problem: said(error) });
  }
  schedule();
}
function schedule() {
  clearTimeout(timer);
  if (!watching) return;
  const pace = state.problem || state.open ? fast : slow;
  timer = window.setTimeout(
    () => void refreshCircle(),
    Math.max(0, last + pace - Date.now()),
  );
}
export const said = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(
    /^Error: /,
    "",
  );
const soon = () => {
  if (!document.hidden && state.member && Date.now() - last > fast)
    void refreshCircle();
};
/** While the desk is open. */
export function watchCircle() {
  watching = true;
  window.addEventListener("online", soon);
  document.addEventListener("visibilitychange", soon);
  void refreshCircle();
  return () => {
    watching = false;
    clearTimeout(timer);
    window.removeEventListener("online", soon);
    document.removeEventListener("visibilitychange", soon);
  };
}

/** Friends see "Playing" right away, and its end with the next report. */
export function nowPlaying(next: boolean) {
  if (playing === next) return;
  playing = next;
  if (next && state.edit && Date.now() - last > 5000) void refreshCircle();
}

const friendIds = () => state.circle?.friends.map((f) => f.id).join();
/** Every change answers with the whole state. */
export async function changeCircle(
  op: string,
  fields: Record<string, unknown> = {},
): Promise<Added> {
  const { member } = state;
  if (!member) throw Error("Sign in to Selecta.");
  const raw = await send<unknown>("selecta", {
    op: "friend_" + op,
    member,
    ...fields,
  });
  if (member === state.member) {
    asked++;
    last = Date.now();
    const before = friendIds();
    change({ circle: readCircle(raw), problem: undefined });
    // A new friend's library comes at once, and one that ended goes.
    if (friendIds() !== before) void refreshFriends();
    schedule();
  }
  return readAdded(raw);
}
export const addFriend = (args: { text?: string; memberId?: string }) =>
  changeCircle("add", { args });

let show: (() => void) | undefined;
/** The desk makes room for the list, which sits beside the library. */
export function onFriendsOpen(fn: () => void) {
  show = fn;
  return () => {
    if (show === fn) show = undefined;
  };
}
export function openFriends() {
  if (browserMusic.selectaService)
    return browserMusic.selectaService("selecta");
  show?.();
  if (state.open) return;
  change({ open: true });
  void refreshCircle();
}
export const closeFriends = () => change({ open: false });
export const playedTogether = (together: Known[]) => change({ together });
