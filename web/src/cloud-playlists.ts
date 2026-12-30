import {
  readPage,
  readPlaylist,
  type Page,
  type Playlist,
} from "../../src/selecta-data.ts";
import {
  CloudError,
  type libraryRequest,
  type Account,
  type Entry,
} from "./vault-account.ts";

export type Ask = <T>(req: Record<string, unknown>) => Promise<T>;
type Item = Playlist["items"][number];
type Ref =
  | { kind: "file"; fileId: string }
  | { kind: "platform"; platformTrackId: string };
export type DeskList = {
  key: string;
  name: string;
  ids: string[];
  rows?: string[];
  folder: string[];
};
type Binding = { remote: Playlist; local: DeskList };
export type ListChange = { key: string; list: DeskList | null };

export function reference(row: Item): Ref {
  if (row.fileId) return { kind: "file", fileId: row.fileId };
  if (!row.platformId) throw Error("Missing track reference.");
  return { kind: "platform", platformTrackId: row.platformId };
}

export class CloudPlaylists {
  private files = new Map<string, Entry>();
  private copies = new Map<string, string>();
  private missing = new Map<string, string>();
  private linked = new Map<string, Binding>();
  private pending = new Map<string, DeskList | null>();
  private creating = new Map<
    string,
    {
      requestId: string;
      name: string;
      refs: Ref[];
      snapshot: DeskList;
      id?: string;
    }
  >();
  private conflicts = new Set<string>();
  private account: Account;
  private send: typeof libraryRequest;
  private ask: Ask;
  constructor(account: Account, ask: Ask, send: typeof libraryRequest) {
    this.send = send;
    this.account = account;
    this.ask = ask;
  }
  get count() {
    return this.linked.size;
  }
  get busy() {
    return this.pending.size > 0;
  }
  get blocked() {
    return [...this.conflicts].map((key) => ({
      key,
      copy: !!this.pending.get(key),
      name:
        this.pending.get(key)?.name ??
        this.linked.get(key)?.local.name ??
        "Playlist",
    }));
  }
  index(files: Map<string, Entry>) {
    this.files = files;
    this.copies.clear();
    // A File can have several encodings. Keep the existing playable choice
    // while it's here and use the exact encoding for all timing data.
    for (const e of files.values())
      if (e.fileId && !this.copies.has(e.fileId))
        this.copies.set(e.fileId, e.fileSha);
  }
  collect(changes: ListChange[]) {
    for (const { key, list } of changes) this.pending.set(key, list);
  }
  private resolve(row: Item, previous?: string) {
    if (row.fileId) {
      if (row.fileSha && this.files.get(row.fileSha)?.fileId === row.fileId)
        return row.fileSha;
      if (previous && this.files.get(previous)?.fileId === row.fileId)
        return previous;
      const local = this.copies.get(row.fileId);
      if (local) return local;
    }
    if (row.beatportId) return "ref:beatport:" + row.beatportId;
    const key = JSON.stringify(reference(row));
    if (!this.missing.has(key))
      this.missing.set(
        key,
        "waiting:" + crypto.randomUUID().replaceAll("-", "").slice(0, 16),
      );
    return this.missing.get(key)!;
  }
  private async install(
    key: string,
    remote: Playlist | null,
    expected: DeskList | null,
  ) {
    const labels: Record<string, { title: string; artist: string }> = {};
    const byEntry = new Map(
      expected?.rows?.map((id, i) => [id, expected.ids[i]]),
    );
    const list = remote && {
      key,
      name: remote.name,
      folder: ["Selecta Cloud"],
      rows: remote.items.map((item) => item.entryId),
      ids: remote.items.map((item) => {
        const id = this.resolve(item, byEntry.get(item.entryId));
        if (!this.files.has(id))
          labels[id] = { title: item.title, artist: item.artist };
        return id;
      }),
    };
    if (
      remote &&
      expected &&
      expected === this.linked.get(key)?.local &&
      remote.revision === this.linked.get(key)?.remote.revision &&
      expected.ids.length === remote.items.length &&
      list?.ids.every((id, i) => id === expected.ids[i])
    )
      return true;
    const installed = await this.ask<boolean>({
      cmd: "cloud",
      action: "replace",
      key,
      expected,
      list,
      labels,
    });
    if (installed) {
      if (remote && list) this.linked.set(key, { remote, local: list });
      else this.linked.delete(key);
    }
    return installed;
  }
  private async get(crateId: string) {
    const response = await this.send(this.account, "playlist", {
      crateId,
    });
    if (response === null) return null;
    const list = readPlaylist(response, crateId);
    if (
      list.groupId ||
      (list.canManage === false && this.account.sync === "edit")
    )
      throw Error("Choose one of your own playlists.");
    return list;
  }
  async refresh() {
    let page: Page | undefined;
    const seen = new Set<string>();
    do {
      page = readPage(
        await this.send(this.account, "playlists", {
          kind: "owned",
          paginationOpts: { numItems: 40, cursor: page?.cursor ?? null },
        }),
        page,
      );
      if (page.cursor) {
        if (seen.has(page.cursor))
          throw Error("Selecta returned the same playlist page twice.");
        seen.add(page.cursor);
      }
    } while (page.cursor);
    const keys = new Map(
      [...this.linked].map(([key, b]) => [b.remote.id, key]),
    );
    // Do not install a second local key while confirming an earlier create.
    const creating = new Set(
      [...this.creating.values()].map((draft) => draft.id),
    );
    for (const row of page.rows) {
      if (creating.has(row.id)) continue;
      const key = keys.get(row.id) ?? "mine-cloud-" + row.id;
      keys.delete(row.id);
      if (this.pending.has(key)) continue;
      const binding = this.linked.get(key);
      const list =
        binding?.remote.revision === row.revision
          ? binding.remote
          : await this.get(row.id);
      if (list) await this.install(key, list, binding?.local ?? null);
    }
    // Absence is authoritative only after a complete successful traversal.
    for (const key of keys.values()) {
      const linked = this.linked.get(key);
      if (linked && !this.pending.has(key))
        await this.install(key, null, linked.local);
    }
  }
  private items(list: DeskList, base?: Binding) {
    const original = new Map(
      base?.remote.items.map((row, i) => [
        base.local.rows?.[i],
        { row, id: base.local.ids[i] },
      ]),
    );
    return list.ids.map((id, i) => {
      const before = original.get(list.rows?.[i]);
      if (before?.id === id)
        return { entryId: before.row.entryId, ref: reference(before.row) };
      const fileId = this.files.get(id)?.fileId;
      if (fileId) return { ref: { kind: "file" as const, fileId } };
      const source = [...this.linked.values()].find((b) =>
        b.local.ids.includes(id),
      );
      if (!source)
        throw Error(
          "Add this track to your Vault before syncing this playlist.",
        );
      return {
        ref: reference(source.remote.items[source.local.ids.indexOf(id)]),
      };
    });
  }
  // Keep one immutable request until both the write and our local update
  // succeed. A disconnect after the server commits must not add another copy.
  private async created(
    key: string,
    list: DeskList,
    binding?: Binding,
    copy = false,
  ) {
    let draft = this.creating.get(key);
    if (!draft) {
      draft = {
        requestId: crypto.randomUUID(),
        snapshot: list,
        name: copy ? list.name.slice(0, 90) + " (browser copy)" : list.name,
        refs: this.items(list, binding).map((item) => item.ref),
      };
      this.creating.set(key, draft);
    }
    if (!draft.id) {
      const { name, requestId, refs } = draft;
      const id = await this.send<string>(this.account, "create", {
        name,
        requestId,
        refs,
      });
      if (typeof id !== "string" || !id)
        throw Error("Couldn’t verify the new playlist.");
      draft.id = id;
    }
    return { ...draft, id: draft.id };
  }

  private async confirm(crateId: string, name: string, refs: Ref[]) {
    const remote = await this.get(crateId);
    if (
      !remote ||
      remote.name !== name ||
      remote.items.length !== refs.length ||
      remote.items.some(
        (x, i) => JSON.stringify(reference(x)) !== JSON.stringify(refs[i]),
      )
    ) {
      throw new CloudError(409, "Playlist changed on another device.");
    }
    return remote;
  }

  private async write(key: string, list: DeskList | null) {
    let binding = this.linked.get(key);
    const initial = this.creating.get(key)?.snapshot ?? list;
    if (!binding && initial) {
      const draft = await this.created(key, initial);
      const remote = await this.confirm(draft.id, draft.name, draft.refs);
      binding = { remote, local: draft.snapshot };
      this.linked.set(key, binding);
      this.creating.delete(key);
      if (initial === list) return;
    }
    if (!binding) return;
    const { id: crateId, revision: expectedRevision } = binding.remote;
    if (!list) {
      await this.send(this.account, "trash", {
        crateId,
        expectedRevision,
        deleted: true,
      });
      this.linked.delete(key);
      return;
    }
    const items = this.items(list, binding);
    try {
      await this.send(this.account, "edit", {
        crateId,
        expectedRevision,
        name: list.name,
        items,
      });
    } catch (error) {
      // We may have lost the reply to a successful write. Only acknowledge
      // it after comparing the whole playlist, including repeated rows.
      if (!(error instanceof CloudError) || error.status !== 409) throw error;
    }
    const remote = await this.confirm(
      crateId,
      list.name,
      items.map((item) => item.ref),
    );
    if (
      items.some(
        (item, i) => item.entryId && remote.items[i].entryId !== item.entryId,
      )
    )
      throw new CloudError(409, "The order of these tracks has changed.");
    this.linked.set(key, { remote, local: list });
  }
  async flush() {
    for (const [key, list] of this.pending) {
      if (this.conflicts.has(key)) continue;
      try {
        await this.write(key, list);
        if (this.pending.get(key) === list) this.pending.delete(key);
      } catch (e) {
        if (!(e instanceof CloudError) || ![404, 409].includes(e.status))
          throw e;
        this.conflicts.add(key);
      }
    }
  }
  async resolveConflict(key: string, copy: boolean) {
    if (!this.conflicts.has(key)) return;
    const base = this.linked.get(key);
    const draft = this.pending.get(key) ?? null;
    const copyKey = "copy:" + key;
    if (copy && draft) await this.created(copyKey, draft, base, true);
    const id = base?.remote.id ?? this.creating.get(key)?.id;
    let remote: Playlist | null = null;
    if (id) {
      try {
        remote = await this.get(id);
      } catch (error) {
        // A concurrent deletion is a valid decision to restore the cloud
        // state. All other failures keep the local draft and its receipt.
        if (!(error instanceof CloudError) || error.status !== 404) throw error;
      }
    }
    if (
      this.pending.get(key) !== draft ||
      !(await this.install(key, remote, draft))
    )
      throw Error("The playlist changed again. Check your edits.");
    this.creating.delete(key);
    this.creating.delete(copyKey);
    this.conflicts.delete(key);
    this.pending.delete(key);
  }
}
