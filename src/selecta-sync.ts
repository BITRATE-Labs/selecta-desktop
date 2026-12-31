// Brings the playlists here and on Selecta together, with their files through
// the vault. It goes on while the account window is closed.
import { localStorage } from "./window-storage.ts";
import { useSyncExternalStore } from "react";
import { send, type Library } from "./api";
import { links } from "./music";
import { browse, exactId, rowSource } from "./rekordbox";
import {
  follow,
  localWrite,
  matchLocal,
  mayEdit,
  newName,
  planSend,
  readPage,
  readPlaylist,
  readVault,
  withVault,
  type Folder,
  type Link,
  type Page,
  type Playlist,
  type Summary,
  survivors,
} from "./selecta-data";
import { candidates } from "./vault-work";
import {
  checkpoint,
  syncTransfer,
  type FileBatch,
  type Skip,
} from "./sync-pause";
import type { Moves } from "./selecta-vault";

type State = {
  running: boolean;
  text: string;
  problems: string[];
  /** Closed while this was running, or not. */
  hidden?: boolean;
  /** The last transfer on screen when it was closed. */
  seen?: number;
};
let state: State = { running: false, text: "", problems: [] };
let stopping = new AbortController();
let current: string | undefined;
let session = 0;
const heard = new Set<() => void>();
function tell(next: Partial<State>) {
  state = { ...state, ...next };
  for (const hear of heard) hear();
}
/** Close the progress under the playlists until this work starts or ends. */
export const hideProgress = (hidden?: boolean, seen?: number) =>
  tell({ hidden, seen });
export const useSync = () =>
  useSyncExternalStore(
    (hear) => {
      heard.add(hear);
      return () => void heard.delete(hear);
    },
    () => state,
  );
export function stopSync() {
  stopping.abort();
  if (current)
    void send("selecta_vault", { op: "stop", member: current }).catch(() => {});
}

export function resetSync() {
  session++;
  stopSync();
  current = undefined;
  requests.clear();
  tell({ running: false, text: "", problems: [], hidden: undefined });
}

type List = {
  key: string;
  name: string;
  ids: string[];
  rows?: string[];
  /** Made here. A linked one, as from Rekordbox, is only ever read. */
  own: boolean;
};
let kept: Library | undefined;
/** The library as the window shows it. It costs a second to read again. */
export const keepLibrary = (lib: Library) => void (kept = lib);
type Known = { account: Partial<NonNullable<Library["catalog"]>> };
/** The current library, from memory unless the desk has a newer one. */
export async function readLibrary() {
  const held = kept?.catalog && kept;
  const answer = await send<Library | Known>(
    "library",
    held ? { known: held.generation } : {},
  );
  if (!("account" in answer)) return browse(answer);
  // The kept one can be from before this account signed in.
  const { selecta_links, selecta_files, selecta_vault } = answer.account;
  const account = { selecta_links, selecta_files, selecta_vault };
  return { ...held!, catalog: { ...held!.catalog!, ...account } };
}
/** Every playlist that may leave this computer. */
export function shareable(lib: Library): List[] {
  const locked = new Set(lib.catalog?.private_lists);
  return [
    ...(lib.catalog?.playlists ?? []).map((l) => ({ ...l, own: true })),
    ...links(lib.catalog).flatMap(({ link }) =>
      link.lists.map((l) => ({ ...l, own: false })),
    ),
  ].filter((l) => l.key !== "mine-queue" && !locked.has(l.key));
}
const linkOf = (lib: Library, key: string): Link | undefined =>
  lib.catalog?.selecta_links?.[key];
const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);
// A row whose file can't be read now is left out and stays in the list here.
async function exact(list: List, signal: AbortSignal) {
  const ids: string[] = [];
  for (const id of list.ids) {
    await checkpoint(signal);
    ids.push(await exactId(id).catch(() => id));
  }
  return ids;
}
const quoted = (name: string) => "“" + name + "”";
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const alike = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** One request for each new playlist, so a lost answer can be repeated. */
const requests = new Map<string, string>();

/** Playlists chosen for this account that haven't got there yet. Stopping or
 * closing the app only postpones them. */
function queue(member: string) {
  const place = "selecta-desktop.keep." + member;
  const waiting = () =>
    JSON.parse(localStorage.getItem(place) ?? "[]") as string[];
  const wait = (keys: string[]) =>
    localStorage.setItem(place, JSON.stringify([...new Set(keys)]));
  return { waiting, wait };
}

function rowsOf(list: List) {
  return list.own && list.rows?.length === list.ids.length
    ? list.rows
    : undefined;
}
function localChange(
  list: List,
  link: Link,
  ids: string[],
  free: (id: string) => unknown,
) {
  const sent = link.rows.map(([, id]) => id);
  const keys = rowsOf(list);
  const selected = ids.map((id) => sent.includes(id) || !!free(id));
  if (
    !same(
      ids.filter((_, i) => selected[i]),
      sent,
    )
  )
    return true;
  if (!keys || !link.keys) return false;
  const rows = keys.filter((_, i) => selected[i]);
  return link.rows.some(([entry], i) => link.keys?.[entry] !== rows[i]);
}
function overview(
  here: number,
  there: number,
  missing: number,
  problems: string[],
) {
  return [
    here && here + (here === 1 ? " playlist" : " playlists") + " updated here",
    there &&
      there +
        (there === 1 ? " playlist" : " playlists") +
        " updated on Selecta",
    !here && !there && (problems.length ? "Not finished" : "Up to date"),
    missing && missing + (missing === 1 ? " track" : " tracks") + " missing",
  ]
    .filter(Boolean)
    .join(" · ");
}

function requireSyncSession(
  member: string | undefined,
  scopes: string[] | undefined,
  follow?: { member: string; signal: AbortSignal },
): asserts member is string {
  if (!member) throw new Error("Sign in to Selecta first.");
  if (follow && member !== follow.member)
    throw new Error("The Selecta account changed.");
  follow?.signal.throwIfAborted();
  const needed = [
    "library:read",
    "vault:read",
    "vault:write",
    "playlists:read",
    "playlists:write",
  ];
  if (!needed.every((scope) => scopes?.includes(scope)))
    throw new Error(
      "To sync, open Selecta and allow library, Vault and playlist access.",
    );
}

type Follow = {
  member: string;
  signal: AbortSignal;
  createEmpty?: boolean;
  /** What the Vault holds, when somebody has just looked. */
  folders?: Folder[];
};
/** With an explicit selection send only those playlists. Otherwise bring
 * existing links and the signed-in member’s website playlists up to date. */
export async function sync(
  changed: () => void,
  first?: string[],
  follow?: Follow,
) {
  const started = session;
  try {
    const { member, scopes } = await send<{
      member?: string;
      scopes?: string[];
    }>("selecta", {
      op: "session",
    });
    if (started !== session) return;
    requireSyncSession(member, scopes, follow);
    const { waiting, wait } = queue(member);
    if (first && !follow) wait([...waiting(), ...first]);
    if (state.running) {
      if (follow)
        throw new Error("Playlist sync in progress. Vault will try again.");
      return;
    }
    current = member;
    const controller = (stopping = new AbortController());
    const pause = () => controller.abort();
    follow?.signal.addEventListener("abort", pause);
    try {
      const files = await exchange(
        changed,
        member,
        controller,
        !!first,
        follow ? first : undefined,
        follow,
      );
      if (follow && state.problems.length)
        throw new Error(state.problems.join(" · "));
      return files;
    } finally {
      follow?.signal.removeEventListener("abort", pause);
    }
  } catch (error) {
    if (follow) throw error;
    if (started === session)
      tell({
        running: false,
        text: "Not finished",
        problems: [reason(error)],
        hidden: undefined,
      });
  }
}

async function exchange(
  changed: () => void,
  member: string,
  controller: AbortController,
  selectedOnly: boolean,
  followed?: string[],
  { createEmpty = false, folders: known }: Partial<Follow> = {},
) {
  const { signal } = controller;
  const { waiting, wait } = queue(member);
  const problems: string[] = [];
  let here = 0,
    there = 0,
    missing = 0;
  let folders = known ?? [];
  const files = { skipped: [] as Skip[], uploaded: false };
  let lib!: Library;
  let eligible = new Set<string>();
  const free = (id: string) => eligible.has(id);
  const reread = async () => {
    await checkpoint(signal);
    lib = await readLibrary();
    eligible = new Set(candidates(lib).map((s) => s.id));
    signal.throwIfAborted();
  };
  async function ask<T>(cmd: string, request: object) {
    await checkpoint(signal);
    const answer = await send<T>(cmd, { ...request, member });
    signal.throwIfAborted();
    return answer;
  }
  const look = async () => {
    ({ folders } = readVault(await ask("selecta_vault", { op: "list" })));
  };
  /** Ends with the queue, whoever started it. */
  async function transfer(request: FileBatch) {
    const checking = state.text;
    const update = (text: string) => {
      if (text !== state.text) tell({ text });
    };
    update(
      request.op === "keep" ? "Uploading to Vault…" : "Downloading from Vault…",
    );
    const moves = await syncTransfer(
      signal,
      request,
      (body) => ask<Moves>("selecta_vault", body),
      update,
    );
    if (state.text !== checking) tell({ text: checking });
    if (moves.transfers.some((t) => t.step === "stopped")) controller.abort();
    signal.throwIfAborted();
    files.skipped.push(...(moves.skipped ?? []));
    if (request.op === "keep")
      files.uploaded ||= moves.transfers.some((t) => t.step === "done");
    // The next playlist's queue replaces this one.
    const failed = moves.transfers.filter((t) => t.step === "failed");
    for (const note of new Set(failed.map((t) => t.note))) {
      const names = failed.flatMap((t) => (t.note === note ? t.name : []));
      problems.push(
        (names.length > 1 ? names.length + " files" : names[0]) + ": " + note,
      );
    }
    return moves.transfers.length > 0;
  }
  const get = (source: string) =>
    ask<unknown>("selecta", { op: "get", crateId: source });
  async function match(playlist: Playlist) {
    const held = new Set(folders.flatMap((f) => f.entries.map((e) => e.file)));
    const found = await matchLocal(
      playlist,
      lib.songs,
      // The vault already says which file this is.
      async (fileId) =>
        held.has(fileId) ? null : ask("selecta", { op: "track", fileId }),
      signal,
      undefined,
      lib.catalog?.beatport?.pinned,
    );
    return withVault(found, folders, lib.songs);
  }
  async function pull(source: string, list?: List, before?: Link) {
    let raw = await get(source);
    let preview = await match(readPlaylist(raw, source));
    const away = new Set(
      preview.rows.flatMap((row) => (row.stored ? [row.stored.entry] : [])),
    );
    if (away.size) {
      await transfer({ op: "get", entries: [...away] });
      await reread();
      raw = await get(source);
      preview = await match(readPlaylist(raw, source));
    }
    missing += preview.rows.filter((row) => !row.id).length;
    let next;
    if (list && before) {
      const link = linkOf(lib, list.key) ?? before;
      next = follow(preview, list, link, before);
      if (
        same(next.ids, list.ids) &&
        next.revision === link.revision &&
        next.rows.length === link.rows.length
      )
        return;
    } else if (preview.ids.length) {
      const lists = [
        ...(lib.catalog?.playlists ?? []),
        ...links(lib.catalog).flatMap(({ link }) => link.lists),
      ];
      next = localWrite(preview, raw, newName(lists, preview.playlist.name));
    }
    if (!next?.ids.length) return;
    await ask("selecta_apply", next);
    await reread();
    here++;
    changed();
  }
  /** What Selecta calls them. */
  const kept = () =>
    Object.fromEntries(
      Object.entries(lib.catalog?.selecta_files ?? {}).filter(([id]) =>
        free(id),
      ),
    );
  async function keepMissing(ids: string[], link?: Link) {
    const old = new Set([
      ...(link?.rows ?? []).map(([, id]) => id),
      ...(lib.catalog?.selecta_vault ?? []),
    ]);
    const away = [...new Set(ids)].filter((id) => free(id) && !old.has(id));
    if (away.length && (await transfer({ op: "keep", ids: away })))
      await reread();
  }
  async function commitPlan(
    list: List,
    plan: ReturnType<typeof planSend>,
    playlist?: Playlist,
  ) {
    const request = member + "." + list.key;
    if (!requests.has(request)) requests.set(request, crypto.randomUUID());
    const answer = await ask<{ conflict?: boolean }>("selecta_send", {
      key: list.key,
      name: playlist?.name ?? list.name,
      items: plan.items,
      ...(playlist
        ? { crateId: playlist.id, expectedRevision: playlist.revision }
        : { requestId: requests.get(request) }),
    });
    requests.delete(request);
    if (answer.conflict) throw new Error("Changed on Selecta. Sync again.");
    if (!plan.same) there++;
    await reread();
    changed();
  }
  async function push(list: List, playlist?: Playlist, link?: Link) {
    let ids = await exact(list, signal);
    let rows = rowsOf(list);
    if (link && playlist && list.own)
      ({ ids, rows } = survivors(ids, playlist, link, rows));
    if (ids.length > 500) {
      problems.push(quoted(list.name) + " has over 500 tracks");
      return;
    }
    // While a linked library can't read a row, as on an unplugged drive,
    // nothing tells that track from one that was taken out.
    if (link && ids.some(rowSource))
      link = {
        ...link,
        rows: link.rows.filter(([, id]) => ids.includes(id)),
      };
    await keepMissing(ids, link);
    const plan = planSend(ids, kept(), playlist, link, rows);
    // Sending one that is the same already only links the two.
    // A DJ can explicitly start sharing a new, empty playlist. A list with
    // only unavailable or private entries must never become an empty copy.
    if (
      plan.same
        ? link
        : !playlist && !plan.items.length && !(createEmpty && !ids.length)
    )
      return;
    await commitPlan(list, plan, playlist);
  }
  /** A second computer often has the same playlist already. */
  async function join(list: List, { id }: Summary) {
    const raw = await get(id);
    if (raw === null || !mayEdit(raw)) return false;
    const playlist = readPlaylist(raw, id);
    const plan = planSend(await exact(list, signal), kept(), playlist);
    if (!plan.same || plan.kept || plan.unknown.some(free)) return false;
    await push(list, playlist);
    return true;
  }
  /** False when the playlist is gone from Selecta. */
  async function both(list: List, link: Link, head?: Summary) {
    const moved = localChange(list, link, await exact(list, signal), free);
    if (
      head &&
      !moved &&
      head.revision === link.revision &&
      head.itemCount === link.rows.length
    )
      return true;
    const raw = await get(link.source);
    if (raw === null) return false;
    const playlist = readPlaylist(raw, link.source);
    if (moved && mayEdit(raw)) await push(list, playlist, link);
    if (
      list.own &&
      (playlist.revision > link.revision ||
        playlist.items.length > link.rows.length)
    )
      await pull(link.source, list, link);
    return true;
  }
  async function jobsForSelection() {
    if (!known) await look();
    await reread();
    const lists = new Map(shareable(lib).map((l) => [l.key, l]));
    const linked = Object.entries(lib.catalog?.selecta_links ?? {});
    let page: Page | undefined;
    do {
      page = readPage(
        await ask("selecta", {
          op: "list",
          kind: "owned",
          cursor: page?.cursor ?? null,
        }),
        page,
      );
    } while (page.cursor);
    // A playlist that was deleted here has kept its link, and stays away.
    const fresh = () => {
      const links = Object.values(lib.catalog?.selecta_links ?? {});
      const known = new Set(links.map((link) => link.source));
      return page.rows.filter((p) => !known.has(p.id));
    };
    const heads = new Map(page.rows.map((p) => [p.id, p]));
    const jobs: [name: string, run: () => Promise<unknown>][] = [];
    const bring = async (list: List) => {
      const link = linkOf(lib, list.key);
      // An automatic upload never edits a shared playlist or resurrects
      // one the owner has removed from the website.
      if (link && followed && !heads.has(link.source)) return;
      if (
        link &&
        (await both(list, link, followed ? heads.get(link.source) : undefined))
      )
        return;
      // Sharing a new list must not grant access to a similarly named one.
      if (!createEmpty) {
        for (const p of fresh())
          if (alike(p.name, list.name) && (await join(list, p))) return;
      }
      await push(list);
    };
    const chosen = new Set<string>();
    // Also what is chosen while this runs.
    const choose = async () => {
      if (followed && chosen.size) return;
      const keys = new Set(
        (followed ?? waiting()).filter((key) => !chosen.has(key)),
      );
      if (!keys.size) return;
      await reread();
      for (const key of keys) chosen.add(key);
      for (const list of shareable(lib)) {
        if (!keys.has(list.key)) continue;
        jobs.push([
          list.name,
          async () => {
            await bring(list);
            if (!followed) wait(waiting().filter((key) => key !== list.key));
          },
        ]);
      }
    };
    await choose();
    if (!selectedOnly) {
      for (const [key, link] of linked) {
        const list = lists.get(key);
        if (list && !chosen.has(key))
          jobs.push([
            list.name,
            () => both(list, link, heads.get(link.source)),
          ]);
      }
      for (const p of fresh())
        if (p.itemCount)
          jobs.push([
            p.name,
            async () => {
              // A chosen one above may have joined it.
              if (!fresh().includes(p)) return;
              const twin = [...lists.values()].find(
                (l) => l.own && !linkOf(lib, l.key) && alike(l.name, p.name),
              );
              if (!twin || !(await join(twin, p))) await pull(p.id);
            },
          ]);
    }
    return { jobs, choose };
  }
  tell({
    running: true,
    text: "Checking playlists…",
    problems,
    hidden: undefined,
  });
  try {
    const { jobs, choose } = await jobsForSelection();
    for (const [i, [name, run]] of jobs.entries()) {
      await checkpoint(signal);
      tell({
        text:
          "Checking playlist " + (i + 1) + " of " + jobs.length + " · " + name,
      });
      try {
        await run();
      } catch (error) {
        signal.throwIfAborted();
        // Out of reach or signed out, the others would only fail as well.
        await ask("selecta", { op: "list", kind: "owned", cursor: null });
        problems.push(quoted(name) + ": " + reason(error));
      }
      await choose();
    }
    signal.throwIfAborted();
    tell({ text: overview(here, there, missing, problems) });
  } catch (error) {
    if (current === member && controller === stopping)
      tell({ text: signal.aborted ? "Stopped" : "Not finished" });
    if (!signal.aborted) problems.push(reason(error));
  } finally {
    if (current === member && controller === stopping) {
      current = undefined;
      tell({ running: false, problems: [...problems], hidden: undefined });
    }
  }
  return files;
}
