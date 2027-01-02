import { connectCircle } from "./friend-circle";
import { readVrdexAccount } from "./vrdex-account.ts";
import { useSyncExternalStore } from "react";
import { assistantSession } from "./assistant/session";
import {
  connectFriends,
  desktopFriends,
  pauseFriends,
  updateFriendShelf,
} from "./friend-client";
import { send, type Song } from "./api";
import { exactId } from "./rekordbox";
import { readVault } from "./selecta-data";
import type { Status } from "./selecta-account";
import type { Moves } from "./selecta-vault";
import { readLibrary, resetSync, shareable, sync } from "./selecta-sync";
import {
  pauseChecks,
  syncTransfer,
  type Batch,
  type FileProgress,
  type Skip,
} from "./sync-pause";
import {
  checking,
  emptyPlan,
  pending,
  reconcile,
  type Plan,
  type PlanEdit,
  type Shelf,
} from "./vault-work";

export type Progress = FileProgress & {
  running: boolean;
  bytes: number;
  total: number;
  current: string;
  background: boolean;
};
type Cloud = {
  member?: string;
  friendAccess?: "read" | "edit";
  signInToShare: boolean;
  plan: Plan;
  planReady: boolean;
  ready: boolean;
  shelf?: Shelf;
  listing: boolean;
  problem: string;
  note: string;
  /** Left out of the last sync. */
  skipped: Skip[];
  working: boolean;
  batch?: Batch;
  reporting: boolean;
  sessionPaused: boolean;
  fetching: number;
};
const initial: Cloud = {
  member: undefined,
  friendAccess: undefined,
  signInToShare: false,
  shelf: undefined,
  plan: emptyPlan,
  planReady: false,
  ready: false,
  listing: false,
  problem: "",
  note: "",
  skipped: [],
  working: false,
  batch: undefined,
  reporting: false,
  sessionPaused: false,
  fetching: 0,
};
let cloud = initial,
  suspended = false,
  generation = 0;
const observers = new Set<() => void>();
function subscribe(fn: () => void) {
  observers.add(fn);
  return () => void observers.delete(fn);
}
function publish(next: Partial<Cloud>) {
  const previous = cloud.shelf;
  cloud = { ...cloud, ...next };
  if (cloud.member) {
    // Saying which tracks are open moves no files, so the saved pause of the
    // sync doesn't stop it. A pause of all background work does.
    pauseFriends(!cloud.planReady || cloud.sessionPaused || suspended);
    if (cloud.shelf !== previous) updateFriendShelf();
  }
  for (const fn of observers) fn();
}
const visible = () => (suspended ? initial : cloud);
export const useVault = () => useSyncExternalStore(subscribe, visible);
export const vaultState = visible;
// null opens sign-in. An unverified, suspended or restricted account has no sharing action.
function shareMember() {
  const { member, friendAccess, signInToShare } = visible();
  if (signInToShare) return null;
  return friendAccess === "edit" ? member : undefined;
}
export const useShareMember = () =>
  useSyncExternalStore(subscribe, shareMember);
// Only mounted panes showing the Vault need to repaint for a listing change.
export const useShelf = (active: boolean) =>
  useSyncExternalStore(subscribe, () => (active ? visible().shelf : undefined));
async function request<T>(member: string, op: string, body: object = {}) {
  const current = generation;
  try {
    return await send<T>("selecta_vault", { op, member, ...body });
  } catch (error) {
    // A bridge call can be the first to learn that this computer was revoked.
    if (current === generation && member === cloud.member) {
      const info = await send<Status>("selecta", { op: "session" }).catch(
        () => undefined,
      );
      if (current === generation && info) vaultAccount(info);
    }
    throw error;
  }
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const report = (e: unknown) => publish({ problem: message(e) });
const libraryChanged = () => window.dispatchEvent(new Event("vault-library"));
let trial: AbortController | undefined;
let clock: number | undefined;
let listing: Promise<Shelf> | undefined;
let again = false;
let editing = 0;
function schedule(delay = 0) {
  if (
    suspended ||
    !cloud.planReady ||
    editing ||
    !cloud.member ||
    cloud.sessionPaused ||
    (!pending(cloud.plan) && !!cloud.shelf) ||
    cloud.plan.paused
  )
    return;
  if (trial) {
    if (delay === 0) again = true;
    return;
  }
  clearTimeout(clock);
  clock = window.setTimeout(() => void run(), delay);
}
export function checkVault() {
  schedule();
}
export function libraryForVaultChanged() {
  // Unlike a check that was asked for, never a second one after this.
  schedule(1);
}

function reset() {
  generation++;
  suspended = false;
  editing = 0;
  clearTimeout(clock);
  trial?.abort();
  if (cloud.member) {
    resetSync();
    connectFriends();
  }
  pauseChecks(false);
  trial = undefined;
  again = false;
  listing = undefined;
  publish(initial);
}

// Keep fast toggles in order. Resume can only release our temporary hold,
// never the separate, saved pause in Vault settings.
let toggling = Promise.resolve();
export function setVaultPaused(paused: boolean) {
  const current = generation;
  const ticket = toggling.then(async () => {
    const { member, sessionPaused } = cloud;
    if (
      suspended ||
      current !== generation ||
      !member ||
      paused === sessionPaused
    )
      return;
    if (paused) pauseChecks(true);
    try {
      await request(member, "hold_sync", { paused });
      if (current === generation) {
        if (suspended && !paused) reset();
        else {
          publish({ sessionPaused: paused });
          if (paused) clearTimeout(clock);
          else if (!trial) schedule();
        }
      } else if (paused)
        await send("selecta_vault", {
          member,
          op: "hold_sync",
          paused: false,
        }).catch(() => {});
    } finally {
      if (current === generation) pauseChecks(cloud.sessionPaused);
    }
  });
  toggling = ticket.catch(() => {});
  return ticket;
}

// An explicit Resume on Vault can clear both holds. Group resume uses only
// setVaultPaused(false), so it never changes a saved sync preference.
export async function resumeVaultSync() {
  const current = generation;
  const saved = cloud.plan.paused;
  if (cloud.sessionPaused) await setVaultPaused(false);
  if (current === generation && saved && cloud.plan.paused)
    await chooseVault({ paused: false });
}

export function toggleVaultPause() {
  return cloud.sessionPaused || cloud.plan.paused
    ? resumeVaultSync()
    : chooseVault({ paused: true });
}

function friendAccessFor(scopes: Status["scopes"]) {
  if (!scopes?.includes("friends:read") || !scopes.includes("vault:read"))
    return;
  return scopes.includes("friends:write") && scopes.includes("vault:write")
    ? "edit"
    : "read";
}

function friendShelf() {
  return cloud.shelf?.complete ? Promise.resolve(cloud.shelf) : refreshVault();
}

function connectAccess(
  member: string | undefined,
  access: Cloud["friendAccess"],
) {
  if (!member || !access) return connectFriends();
  const edit = access === "edit";
  connectFriends(desktopFriends(member), edit, edit ? friendShelf : undefined);
}

export function sharingSession(info: Status) {
  const signInToShare =
    info.configured === false && !info.lab && !info.revoked && !info.member;
  const member =
    (info.configured &&
      info.vault &&
      !info.revoked &&
      !info.lab &&
      info.member) ||
    undefined;
  const friendAccess = member ? friendAccessFor(info.scopes) : undefined;

  return { member, friendAccess, signInToShare } as const;
}

export function vaultAccount(info: Status) {
  readVrdexAccount(info);
  assistantSession(info);
  const { member, friendAccess, signInToShare } = sharingSession(info);
  const { scopes = [] } = info;
  connectCircle(
    scopes.includes("friends:read") ? member : undefined,
    scopes.includes("friends:write"),
  );
  if (member === cloud.member && cloud.ready) {
    // Friend permissions can change without ending the signed-in session.
    // Keep the user's local transfer pause and the queue intact.
    const changed = cloud.friendAccess !== friendAccess;
    if (changed) connectAccess(member, friendAccess);
    if (suspended || changed || signInToShare !== cloud.signInToShare) {
      suspended = false;
      publish({ friendAccess, signInToShare });
    }
    return;
  }
  reset();
  if (friendAccess) connectAccess(member, friendAccess);
  publish({ member, friendAccess, signInToShare, ready: true });
  loadVaultPlan();
}
export function loadVaultPlan() {
  const { member } = cloud;
  if (!member) return;
  publish({ problem: "" });
  const current = generation;
  void changePlan(member).then(
    () => {
      if (current === generation) schedule(1500);
    },
    (e) => {
      if (current === generation) report(e);
    },
  );
}

/** Only the live desktop owns background work. Reading session and plan is local.
 * A signed-in account is then read once from the website. */
export function startVault() {
  const current = generation;
  let mounted = true;
  // An invitation shows up without a visit to the account window. One look.
  // Being out of reach is no news.
  async function look() {
    const checked = generation;
    const fresh = await send<Status>("selecta", { op: "account" }).catch(() =>
      send<Status>("selecta", { op: "session" }),
    );
    if (mounted && checked === generation && fresh) vaultAccount(fresh);
  }
  void send<Status>("selecta", { op: "session" }).then(
    (info) => {
      if (current !== generation || !info) return;
      vaultAccount(info);
      if (info.configured && !info.lab) look().catch(() => {});
    },
    () => {
      if (current === generation) publish({ ready: true });
    },
  );
  window.addEventListener("online", checkVault);
  return () => {
    mounted = false;
    window.removeEventListener("online", checkVault);
    assistantSession();
    // Recording review temporarily unmounts the live desk. Keep paused
    // callers and their queue parked until the same account returns.
    if (cloud.sessionPaused) {
      suspended = true;
      publish({});
    } else reset();
  };
}

// Apply edits in submission order, including completions racing new selections.
let saved = Promise.resolve();
function changePlan(member: string, edit?: PlanEdit) {
  const current = generation;
  const ticket = saved.then(async () => {
    if (generation !== current || member !== cloud.member)
      throw new Error("The Selecta account changed.");
    const plan = await request<Plan>(member, "plan", edit ? { edit } : {});
    if (current === generation) publish({ plan, planReady: true });
  });
  saved = ticket.catch(() => {});
  return ticket;
}
export async function chooseVault(edit: PlanEdit) {
  const member = cloud.member;
  if (!member) throw new Error("Sign in to Selecta to sync your Vault.");
  const current = generation;
  const stop =
    edit.paused ||
    edit.clear ||
    edit.whole === false ||
    !!edit.unfollow?.length;
  const interrupt = stop && (!!trial || !!edit.paused || !!edit.clear);
  editing++;
  if (stop) {
    clearTimeout(clock);
    trial?.abort();
    again = false;
  }
  try {
    if (interrupt) await request(member, "stop");
    if (generation !== current) return;
    await changePlan(member, edit);
    if (generation === current) publish({ problem: "", note: "" });
  } finally {
    if (generation === current) {
      editing--;
      schedule();
    }
  }
}

export function refreshVault() {
  if (listing) return listing;
  const { member } = cloud;
  if (!member) return Promise.reject(new Error("Sign in to Selecta first."));
  const current = generation;
  publish({ listing: true });
  listing = request(member, "list")
    .then((raw) => {
      if (current !== generation)
        throw new Error("The Selecta account changed.");
      const shelf = readVault(raw);
      publish({ shelf, problem: "" });
      return shelf;
    })
    .catch((e) => {
      if (current === generation) report(e);
      throw e;
    })
    .finally(() => {
      if (current === generation) {
        listing = undefined;
        publish({ listing: false });
      }
    });
  return listing;
}

async function run() {
  const { plan, member } = cloud;
  if (
    suspended ||
    !cloud.planReady ||
    editing ||
    !member ||
    trial ||
    cloud.sessionPaused ||
    plan.paused
  )
    return;
  if (!pending(plan)) {
    if (!cloud.shelf) await refreshVault().catch(() => {});
    return;
  }
  const token = (trial = new AbortController());
  const { signal } = token;
  let retry = 15 * 60_000;
  const message = (note: string) => {
    if (!signal.aborted && note !== cloud.note) publish({ note });
  };
  publish({ working: true, problem: "", note: checking(plan) });
  try {
    await reconcile(plan, {
      signal,
      message,
      list: refreshVault,
      read: readLibrary,
      resolve: exactId,
      change: (edit) => changePlan(member, edit),
      transfer: async (job, batch) => {
        publish({ batch });
        try {
          const moves = await syncTransfer(
            signal,
            job,
            (body) => request<Moves>(member, body.op, body),
            (note) => {
              if (!signal.aborted && (!cloud.reporting || note !== cloud.note))
                publish({ note, reporting: true });
            },
            batch,
          );
          return moves;
        } finally {
          if (trial === token) publish({ batch: undefined, reporting: false });
        }
      },
      lists: shareable,
      follow: async (keys, folders) =>
        (await sync(libraryChanged, keys, { member, signal, folders })) ?? {
          skipped: [],
          uploaded: false,
        },
      skipped: (skipped) => publish({ skipped }),
    });
    const full = cloud.skipped.some((row) => row.reason === "full");
    if (!signal.aborted) publish({ note: full ? "Vault full" : "Up to date" });
  } catch (e) {
    if (!signal.aborted) {
      report(e);
      retry = 5 * 60_000;
    }
  } finally {
    if (trial === token) {
      trial = undefined;
      publish({ working: false });
      schedule(again ? 0 : retry);
      again = false;
    }
  }
}

export function vaultProgress(member: string) {
  return request<Progress>(member, "progress");
}

/** Take one track that somebody shared off this member's list. */
export async function dismissShare(shareId: string) {
  const { member } = cloud;
  if (!member) throw new Error("Sign in to Selecta first.");
  const current = generation;
  await send("selecta", {
    op: "friend_track_dismiss",
    member,
    args: { shareId },
  });
  if (current !== generation || !cloud.shelf) return;
  const gone = cloud.shelf.folders.flatMap((folder) =>
    folder.entries.flatMap((row) => (row.share === shareId ? row.entry : [])),
  );
  publish({
    shelf: {
      ...cloud.shelf,
      folders: cloud.shelf.folders.map((folder) => ({
        ...folder,
        entries: folder.entries.filter((row) => row.share !== shareId),
      })),
    },
  });
  // It can no longer arrive, so stop waiting for it.
  if (gone.some((entry) => cloud.plan.downloads.includes(entry)))
    await chooseVault({ downloaded: gone });
}

/** Download and verify an exact edit through the same queue used by Sync. */
export async function fetchVaultTrack(song: Song) {
  const { member } = cloud;
  const current = generation;
  if (!member || !song.vaultEntry)
    throw new Error("Refresh your Vault and try again.");
  publish({ fetching: cloud.fetching + 1 });
  try {
    const file = await request<{ id: string; private: boolean }>(
      member,
      "fetch",
      { id: song.fileId ?? song.id, entry: song.vaultEntry },
    );
    if (current !== generation || file.id !== (song.fileId ?? song.id))
      throw new Error("The Vault selection changed.");
    libraryChanged();
    if (cloud.shelf) {
      publish({
        shelf: {
          ...cloud.shelf,
          folders: cloud.shelf.folders.map((folder) => ({
            ...folder,
            entries: folder.entries.map((row) =>
              row.id === file.id ? { ...row, here: true } : row,
            ),
          })),
        },
      });
    }
    return {
      ...song,
      id: file.id,
      away: undefined,
      vaultEntry: undefined,
      remote: false,
      privateTrack: file.private,
    };
  } finally {
    if (current === generation) publish({ fetching: cloud.fetching - 1 });
  }
}
