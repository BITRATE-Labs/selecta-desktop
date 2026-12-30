import {
  readPage,
  readPlaylist,
  readGroups,
  readViewers,
  type Summary,
  type Viewer,
  type Playlist,
} from "../selecta-data";
import { shareable, sync } from "../selecta-sync";
import { address } from "../share-contacts";
import { type Desk, receipt, refresh, stale } from "./desk";
import {
  label,
  normalize,
  oneOf,
  only,
  requireThat,
  word,
  type Args,
} from "./input";
import { page } from "./library";
import { References } from "./references";
import type { People } from "./people";
import type { Approval } from "./turn";

type More = {
  kind: "owned" | "shared" | "groups" | "viewers";
  cursor: string;
  group?: string;
  playlist?: string;
  query?: string;
};
export function cloudLists(desk: Desk, people: People) {
  const { account, dir } = desk;
  const { member, ask } = account;
  const lists = new References<Summary>("c");
  const groups = new References<string>("group");
  const viewers = new References<Viewer & { playlist: string }>("viewer");
  const cursors = new References<More>("page");
  const describe = (s: Summary) => ({
    playlist: lists.show(s),
    name: label(s.name),
    count: s.itemCount,
    mine: s.owner === member,
  });
  function selection(a: Args) {
    only(a, "action kind group query after");
    const prior = a.after ? cursors.read(a.after) : undefined;
    const kind =
      prior?.kind ??
      oneOf(a.kind ?? "owned", ["owned", "shared", "groups"] as const);
    requireThat(kind !== "viewers");
    const group = prior?.group ?? (a.group ? groups.read(a.group) : undefined);
    const query = prior?.query ?? (a.query ? normalize(word(a.query)) : "");
    const cursor = prior?.cursor ?? null;
    return { kind, group, query, cursor };
  }
  async function browse(a: Args) {
    const { kind, group, query, cursor } = selection(a);
    const next = (more: string | null) =>
      more ? cursors.show({ kind, cursor: more, group, query }) : null;
    if (kind === "groups" && !group) {
      const result = readGroups(await ask("groups", { cursor }));
      return {
        result: {
          next: next(result.cursor),
          rows: result.rows
            .filter((g) => !g.closed && normalize(g.name).includes(query))
            .map((g) => ({ group: groups.show(g.id), name: label(g.name) })),
        },
      };
    }
    const result = readPage(
      await ask(group ? "group" : "list", { kind, groupId: group, cursor }),
    );
    return {
      result: {
        next: next(result.cursor),
        rows: result.rows
          .filter((p) => normalize(p.name).includes(query))
          .map(describe),
      },
    };
  }
  async function publish(a: Args, approve: Approval) {
    only(a, "action local");
    requireThat(
      account.has("playlists:write"),
      "Sign in with playlist editing enabled.",
    );
    const selected = dir.list(a.local);
    const eligible = () =>
      shareable(desk.read().lib).some((l) => l.key === selected.key);
    requireThat(eligible(), "Choose an unlocked playlist.");
    await approve({
      kind: "change",
      title: "Sync this playlist with Selecta?",
      lines: [
        selected.name,
        "Updates the linked playlist, including the order of available tracks.",
      ],
    });
    requireThat(dir.list(a.local) === selected && eligible(), stale);
    await sync(
      () => window.dispatchEvent(new Event("vault-library")),
      [selected.key],
      { member, signal: desk.signal, createEmpty: true },
    );
    await refresh(desk);
    const source =
      desk.read().lib.catalog?.selecta_links?.[selected.key]?.source;
    requireThat(source, "Check playlist sync for files that need attention.");
    const cloud = readPlaylist(await ask("get", { crateId: source }), source);
    const summary = "Synced " + label(selected.name) + ".";
    return {
      receipt: summary,
      result: { completed: summary, ...describe(cloud) },
    };
  }
  function contents(a: Args, current: Playlist) {
    only(a, "action playlist offset limit");
    const view = page(current.items, a);
    const local = dir.read();
    return {
      result: {
        ...view,
        name: label(current.name),
        rows: view.rows.map((row, i) => {
          if (row.fileSha && !local.permitted(row.fileSha))
            return { position: view.offset + i + 1, unavailable: true };
          const song = local.track(row.fileSha);
          return {
            position: view.offset + i + 1,
            title: label(row.title),
            artist: label(row.artist),
            ...(song && { track: dir.tracks.show(song.id) }),
          };
        }),
      },
    };
  }

  async function listViewers(a: Args, crateId: string) {
    only(a, "action playlist after");
    const more = a.after ? cursors.read(a.after) : undefined;
    if (more)
      requireThat(more.kind === "viewers" && more.playlist === crateId, stale);
    const view = readViewers(
      await ask("friend_viewers", { crateId, cursor: more?.cursor ?? null }),
    );
    return {
      result: {
        rows: view.rows.map((row) => ({
          viewer: viewers.show({ ...row, playlist: crateId }),
          name: label(row.name),
          role: row.role,
        })),
        next: view.cursor
          ? cursors.show({
              kind: "viewers",
              playlist: crateId,
              cursor: view.cursor,
            })
          : null,
      },
    };
  }

  async function currentList(ref: unknown) {
    const saved = lists.read(ref);
    const crateId = saved.id;
    const current = readPlaylist(await ask("get", { crateId }), crateId);
    requireThat(
      current.revision === saved.revision && saved.name === current.name,
      stale,
    );
    return current;
  }

  return async (a: Args, approve: Approval) => {
    requireThat(
      account.has("playlists:read"),
      "Sign in to Selecta with playlist access.",
    );
    const action = oneOf(a.action ?? "list", [
      "list",
      "sync",
      "contents",
      "viewers",
      "share",
      "revoke",
    ] as const);
    if (action === "list") return browse(a);
    if (action === "sync") return publish(a, approve);
    const current = await currentList(a.playlist);
    const crateId = current.id;
    if (action === "contents") return contents(a, current);
    requireThat(
      current.owner === member && current.canManage && !current.groupId,
      "Only the owner can manage access to this playlist.",
    );
    if (action === "viewers") return listViewers(a, crateId);
    requireThat(
      account.has("playlists:write"),
      "Sign in with playlist editing enabled.",
    );
    const share = action === "share";
    only(a, share ? "action playlist person" : "action playlist viewer");
    const person = share ? people.friend(a.person) : viewers.read(a.viewer);
    if ("playlist" in person) requireThat(person.playlist === crateId, stale);
    await approve({
      kind: share ? "change" : "delete",
      title: share ? "Share playlist for viewing?" : "Remove playlist access?",
      lines: [
        current.name,
        address(person.name, person.id),
        share
          ? "Shares titles and order only."
          : "Removes this person’s access to the playlist.",
      ],
    });
    await ask("friend_grant", {
      memberId: person.id,
      crateId,
      expectedRevision: current.revision,
      share,
    });
    return receipt(
      (share ? "Shared playlist with " : "Removed playlist access for ") +
        label(person.name) +
        ".",
    );
  };
}
