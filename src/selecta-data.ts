// Exact file identities can come from a member's library or from a specific
// available Group occurrence. A target's audio hash alone cannot select bytes.
export type Kind = "owned" | "shared" | "groups";
export type Group = { id: string; name: string; closed: boolean };
export type Groups = { rows: Group[]; cursor: string | null };
export type Summary = {
  id: string;
  name: string;
  itemCount: number;
  revision: number;
  owner?: string;
};
export type Page = { rows: Summary[]; cursor: string | null };
type Track = {
  id: string;
  title: string;
  artist: string;
  remote?: boolean;
  unavailable?: string;
};
type Target = {
  fileId?: string;
  audioSha?: string;
  platformId?: string;
  beatportId?: string;
  service?: string;
  title: string;
  artist: string;
};
type Occurrence = Target & {
  entryId: string;
  groupEntryId?: string;
  fileSha?: string;
  sizeBytes?: number;
  position: number;
  available?: boolean;
  /** A copy in the vault that this computer doesn't have. */
  stored?: Stored;
};
export type Playlist = Summary & {
  groupId?: string;
  items: Occurrence[];
  canManage?: boolean;
};
type Reason = "platform" | "unavailable" | "missing" | "unverified";
export type Row = Occurrence &
  ({ id: string; reason?: never } | { reason: Reason; id?: never });
export type Local = {
  name: string;
  ids: string[];
  key?: string;
  rows?: string[];
};
export type Preview = { playlist: Playlist; rows: Row[]; ids: string[] };
export class SelectaError extends Error {}

function valid(ok: unknown): asserts ok {
  if (!ok)
    throw new SelectaError(
      "Selecta returned an incomplete answer. Refresh to try again.",
    );
}
function record(o: unknown) {
  valid(o && typeof o === "object" && !Array.isArray(o));
  return o as Record<string, unknown>;
}
function id(v: unknown) {
  valid(typeof v === "string" && /^[A-Za-z0-9_:-]{1,240}$/.test(v));
  return v;
}
function number(value: unknown) {
  valid(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
  return value;
}
function label(value: unknown) {
  valid(value == null || typeof value === "string");
  return (value ?? "").trim().slice(0, 320);
}
function hash(value: unknown) {
  if (value == null) return;
  valid(
    typeof value === "string" &&
      /^[a-f0-9]{64}$/i.test(value) &&
      !/^0+$/.test(value),
  );
  return value.toLowerCase();
}
function summary(value: unknown): Summary {
  const s = record(value);
  const name = label(s.name),
    itemCount = number(s.itemCount);
  valid(isName(name) && itemCount <= 500);
  return {
    id: id(s.id),
    name,
    itemCount,
    revision: number(s.revision),
    ...(s.ownerId === undefined ? {} : { owner: id(s.ownerId) }),
  };
}
function resultPage(raw: unknown, last?: string | null) {
  const p = record(raw);
  valid(
    Array.isArray(p.page) &&
      p.page.length <= 50 &&
      typeof p.isDone === "boolean",
  );
  if (p.isDone) return { page: p.page, cursor: null };
  const cursor = p.continueCursor;
  valid(
    typeof cursor === "string" &&
      cursor.length > 0 &&
      cursor.length <= 8192 &&
      cursor !== last,
  );
  return { page: p.page, cursor };
}

export function readGroups(raw: unknown, previous?: Groups): Groups {
  const { page, cursor } = resultPage(raw, previous?.cursor);
  const rows = new Map(previous?.rows.map((r) => [r.id, r]));
  for (const entry of page) {
    const g = record(entry);
    const key = id(g.groupId),
      name = label(g.name);
    valid(name.length && typeof g.closed === "boolean");
    rows.set(key, { id: key, name, closed: g.closed });
  }
  return { rows: [...rows.values()], cursor };
}
export function readPage(raw: unknown, previous?: Page): Page {
  const { page, cursor } = resultPage(raw, previous?.cursor);
  const rows = new Map(previous?.rows.map((r) => [r.id, r]));
  for (const entry of page) {
    const row = summary(entry);
    rows.set(row.id, row);
  }
  return { rows: [...rows.values()], cursor };
}
function refKey(value: unknown) {
  const ref = record(value);
  if (ref.kind === "file") return "file:" + id(ref.fileId);
  valid(ref.kind === "platform");
  return "platform:" + id(ref.platformTrackId);
}

export function readPlaylist(raw: unknown, source: string): Playlist {
  if (raw === null)
    throw new SelectaError(
      "This playlist is no longer available. Check who shared it or browse again.",
    );
  const p = record(raw),
    head = summary(p);
  const groupId = p.groupId === undefined ? undefined : id(p.groupId);
  valid(
    head.id === source &&
      Array.isArray(p.items) &&
      p.items.length === head.itemCount &&
      Array.isArray(p.targets) &&
      p.targets.length <= head.itemCount,
  );
  const targets = new Map<string, Target>();
  for (const value of p.targets) {
    const t = record(value),
      k = refKey(t.ref);
    valid(!targets.has(k));
    const file = k.startsWith("file:");
    const info = file ? t : t.platform == null ? {} : record(t.platform);
    targets.set(k, {
      title: label(info.title),
      artist: label(info.artist),
      ...(file
        ? { fileId: k.slice(5), audioSha: hash(t.audioSha) }
        : {
            platformId: k.slice(9),
            service: label(info.service),
            beatportId:
              info.service === "beatport" &&
              typeof info.externalRef === "string"
                ? /^\/v4\/catalog\/tracks\/([1-9]\d{0,9})\/?$/.exec(
                    info.externalRef,
                  )?.[1]
                : undefined,
          }),
    });
  }
  const occurrences = new Set<string>();
  const items = p.items
    .map((value): Occurrence => {
      const it = record(value),
        entryId = id(it.entryId);
      const target = targets.get(refKey(it.ref));
      valid(
        target &&
          !occurrences.has(entryId) &&
          (it.available === undefined || typeof it.available === "boolean"),
      );
      occurrences.add(entryId);
      let fileSha: string | undefined;
      let sizeBytes: number | undefined;
      if (
        groupId &&
        it.groupEntryId &&
        it.available === true &&
        target.fileId &&
        it.fileSha != null
      ) {
        fileSha = hash(it.fileSha);
        sizeBytes = number(it.sizeBytes);
        valid(sizeBytes > 0);
      }
      return {
        fileSha,
        sizeBytes,
        ...target,
        entryId,
        groupEntryId:
          it.groupEntryId === undefined ? undefined : id(it.groupEntryId),
        position: number(it.position),
        available: it.available,
      };
    })
    .sort((a, b) => a.position - b.position);
  valid(items.every((it, i) => it.position === i));
  return {
    ...head,
    groupId,
    items,
    canManage: p.canManage === true,
  };
}

// A group row must be explicitly available to this viewer. A playlist
// share cannot grant access to audio, even if a friend is in the room.
function available(playlist: Playlist, row: Occurrence) {
  if (playlist.groupId || row.groupEntryId)
    return Boolean(
      playlist.groupId && row.groupEntryId && row.available === true,
    );
  return row.available !== false;
}

function exact(raw: unknown, reference: Occurrence) {
  if (raw === null) return;
  const data = record(raw),
    file = record(data.file);
  valid(
    file._id === reference.fileId && hash(file.audioSha) === reference.audioSha,
  );
  if (data.entry == null) return;
  const entry = record(data.entry);
  valid(entry.fileId === reference.fileId);
  return hash(entry.fileSha);
}

// Bound concurrent service calls and request each file just once even when
// the same track appears in several places. Discard unfinished previews.
export async function matchLocal(
  playlist: Playlist,
  tracks: Track[],
  lookup: (fileId: string) => Promise<unknown>,
  signal: AbortSignal,
  progress?: (done: number, total: number) => void,
  beatport: Record<string, string | null> = {},
): Promise<Preview> {
  const local = new Map(
    tracks.filter((t) => !t.remote && !t.unavailable).map((t) => [t.id, t]),
  );
  const needed = new Map<string, Occurrence>();
  for (const row of playlist.items)
    if (row.fileId && !row.fileSha && available(playlist, row) && row.audioSha)
      needed.set(row.fileId, row);
  const files = new Map<string, string | undefined>(),
    queue = needed.entries();
  let stopped = false;
  async function resolve() {
    for (const [fileId, reference] of queue) {
      if (stopped) return;
      signal.throwIfAborted();
      const detail = await lookup(fileId);
      signal.throwIfAborted();
      if (stopped) return;
      files.set(fileId, exact(detail, reference));
      progress?.(files.size, needed.size);
    }
  }
  try {
    await Promise.all(
      Array.from({ length: Math.min(4, needed.size) }, resolve),
    );
  } finally {
    stopped = true;
  }
  signal.throwIfAborted();
  const ids: string[] = [];
  const rows = playlist.items.map((row): Row => {
    if (!available(playlist, row)) return { ...row, reason: "unavailable" };
    if (!row.fileId) {
      const key = row.beatportId && beatport[row.beatportId];
      if (key && local.has(key)) {
        const song = local.get(key)!;
        ids.push(key);
        return {
          ...row,
          id: key,
          title: song.title || row.title,
          artist: song.artist || row.artist,
        };
      }
      return { ...row, reason: "platform" };
    }
    if (!row.audioSha && !row.fileSha) return { ...row, reason: "unavailable" };
    const digest = row.fileSha ?? files.get(row.fileId);
    if (!digest) return { ...row, reason: "unverified" };
    const song = local.get(digest);
    if (!song) return { ...row, reason: "missing" };
    ids.push(digest);
    return {
      ...row,
      id: digest,
      title: song.title || row.title,
      artist: song.artist || row.artist,
    };
  });
  return { playlist, rows, ids };
}

// Ask for one verified file per distinct edit. Keep all occurrences in the
// playlist, including repeats and two different files with the same audio.
export function downloads(view: Preview) {
  const out = new Map<
    string,
    Record<string, unknown> & { sizeBytes: number; fileSha: string }
  >();
  const { groupId, id: crateId, revision } = view.playlist;
  if (groupId)
    for (const {
      entryId,
      groupEntryId,
      fileId,
      fileSha,
      sizeBytes,
      available,
      reason,
    } of view.rows) {
      if (
        reason !== "missing" ||
        !available ||
        !fileId ||
        !fileSha ||
        !sizeBytes ||
        sizeBytes > 1024 ** 3 ||
        !groupEntryId ||
        out.has(fileSha)
      )
        continue;
      out.set(fileSha, {
        groupId,
        crateId,
        revision,
        entryId,
        groupEntryId,
        fileId,
        fileSha,
        sizeBytes,
      });
    }
  return [...out.values()];
}
type VaultCredit = {
  artist: string;
  title: string;
  musicalKey: string;
  durationMs?: number;
  bpm?: number;
};
function creditFor(row: unknown): VaultCredit | undefined {
  if (!row || typeof row !== "object" || Array.isArray(row)) return;
  const { artist, title, musicalKey, bpm, durationMs } = record(row);
  return {
    artist: label(artist),
    title: label(title),
    musicalKey: label(musicalKey),
    bpm: typeof bpm === "number" && bpm >= 10 && bpm <= 500 ? bpm : undefined,
    durationMs:
      typeof durationMs === "number" && durationMs > 0 && durationMs <= 86400000
        ? durationMs
        : undefined,
  };
}
export type Stored = {
  credit?: VaultCredit;
  shareable?: boolean;
  entry: string;
  name: string;
  size: number;
  /** The exact edit and the website's file. */
  id: string;
  file: string;
  here: boolean;
  /** Somebody shared this one track. Older servers leave it out. */
  share?: string;
};
export type Folder = { name: string; owner: string | null; entries: Stored[] };
/** What this account stores and may store. Older servers leave it out. */
export type Usage = { usedBytes: number; limitBytes: number };
export function readVault(raw: unknown) {
  const v = record(raw);
  valid(Array.isArray(v.folders));
  const usage = v.usage == null ? undefined : record(v.usage);
  return {
    complete: v.complete === true,
    usage: usage && {
      usedBytes: number(usage.usedBytes),
      limitBytes: number(usage.limitBytes),
    },
    folders: v.folders.map((value): Folder => {
      const f = record(value);
      valid(Array.isArray(f.entries));
      return {
        name: label(f.name) || "Folder",
        owner: f.owner == null ? null : label(f.owner) || "another member",
        entries: f.entries.map((value): Stored => {
          const e = record(value);
          const sha = hash(e.id);
          valid(sha);
          return {
            entry: id(e.entry),
            name: label(e.name) || "Unnamed file",
            size: number(e.size),
            id: sha,
            file: id(e.file),
            here: e.here === true,
            ...(e.share != null && { share: id(e.share) }),
            ...(e.shareable === true && f.owner == null && { shareable: true }),
            ...(e.credit != null && { credit: creditFor(e.credit) }),
          };
        }),
      };
    }),
  };
}
/** A row this computer can't fill may have a copy in the vault. The website
 * names both by the same recording, so that copy stands for the row. */
export function withVault(
  view: Preview,
  folders: Folder[],
  tracks: Track[],
): Preview {
  const copies = new Map<string, Stored>();
  // Someone else's copy only fills in for a missing one of our own.
  for (const own of [false, true])
    for (const folder of folders)
      if (!folder.owner === own)
        for (const e of folder.entries) copies.set(e.file, e);
  const local = new Map(
    tracks.filter((t) => !t.remote && !t.unavailable).map((t) => [t.id, t]),
  );
  const rows = view.rows.map((row): Row => {
    const copy =
      (row.reason === "missing" || row.reason === "unverified") && row.fileId
        ? copies.get(row.fileId)
        : undefined;
    if (!copy) return row;
    const song = local.get(copy.id);
    if (song)
      return {
        ...row,
        reason: undefined,
        id: copy.id,
        title: song.title || row.title,
        artist: song.artist || row.artist,
      };
    return {
      ...row,
      id: undefined,
      reason: "missing",
      title: row.title || copy.name.replace(/\.[^.]+$/, ""),
      stored: copy,
    };
  });
  return { ...view, rows, ids: rows.flatMap((r) => (r.id ? [r.id] : [])) };
}
export function isName(name: string) {
  const chars = [...name.trim()];
  return (
    chars.length > 0 &&
    chars.length <= 120 &&
    !chars.some((c) => c < " " || c === "\u007f")
  );
}
export function findLocal(lists: Local[], name: string) {
  const wanted = name.trim().toLowerCase();
  return lists.find((l) => l.name.toLowerCase() === wanted);
}
export function newName(lists: Local[], name: string) {
  for (let i = 0; ; i++) {
    const suffix =
      i === 0 ? "" : i === 1 ? " (Selecta)" : " (Selecta " + i + ")";
    const candidate = [...name].slice(0, 120 - suffix.length).join("") + suffix;
    if (!findLocal(lists, candidate)) return candidate;
  }
}

export function localWrite(
  preview: Preview,
  current: unknown,
  name: string,
  existing?: Local,
) {
  const { playlist, ids } = preview;
  const fresh = readPlaylist(current, playlist.id);
  // Compare the entire normalized projection. Visibility and the backing
  // group entry can change without a revision bump.
  if (JSON.stringify(fresh) !== JSON.stringify(playlist))
    throw new SelectaError("The playlist changed. Refresh it.");
  if (
    !ids.length ||
    !isName(name) ||
    (existing && existing.name.toLowerCase() !== name.trim().toLowerCase())
  )
    throw new SelectaError(
      "Check the playlist name and local tracks before saving.",
    );
  return written(preview, existing?.name ?? name.trim(), ids, existing);
}
function written(
  preview: Preview,
  name: string,
  ids: string[],
  existing?: Local,
) {
  const links = preview.rows.flatMap((row) =>
    row.beatportId && row.id ? [[row.beatportId, row.id]] : [],
  );
  return {
    name,
    source: preview.playlist.id,
    revision: preview.playlist.revision,
    ids,
    // Which website entry each local row stands for, so a later send can
    // tell a track removed here from one that was never here.
    rows: preview.rows.flatMap((row) =>
      row.id ? [[row.entryId, row.id]] : [],
    ),
    files: Object.fromEntries(
      preview.rows.flatMap((row) =>
        row.id && row.fileId ? [[row.id, row.fileId]] : [],
      ),
    ),
    ...(links.length ? { beatport: Object.fromEntries(links) } : {}),
    ...(existing ? { expected: existing.ids } : {}),
    ...(existing?.key ? { expected_key: existing.key } : {}),
    ...(existing?.rows ? { expected_rows: existing.rows } : {}),
  };
}
/** A linked local list brought up to the website's order. A track that was
 * never on the website stays where it was, and so does one whose file can't
 * be found right now. `before` is the link from before a send, which knows
 * the rows that were taken out there meanwhile. */
export function follow(
  preview: Preview,
  list: Local,
  link: Link,
  before: Link,
) {
  const known = new Map(link.rows);
  const rows = preview.rows.map((row): Row => {
    const id = row.id ?? known.get(row.entryId);
    return id && list.ids.includes(id)
      ? { ...row, id, reason: undefined }
      : row;
  });
  const ids = rows.flatMap((row) => (row.id ? [row.id] : []));
  const there = new Set([
    ...ids,
    ...[...link.rows, ...before.rows].map(([, id]) => id),
  ]);
  list.ids.forEach((id, i) => {
    if (there.has(id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0 && !at; j--)
      at = ids.lastIndexOf(list.ids[j]) + 1;
    ids.splice(at, 0, id);
  });
  return written({ ...preview, rows }, list.name, ids, list);
}
/** This computer's order without what was taken out on the website. */
export function survivors(
  ids: string[],
  playlist: Playlist,
  link: Link,
  rows?: string[],
) {
  const there = new Set(playlist.items.map((row) => row.entryId));
  const gone = new Map<string, boolean[]>();
  const removed = new Set<string>();
  for (const [entry, id] of link.rows) {
    const key = link.keys?.[entry];
    if (key && rows) {
      if (!there.has(entry)) removed.add(key);
    } else gone.set(id, [...(gone.get(id) ?? []), !there.has(entry)]);
  }
  const kept = ids.map(
    (id, i) => !(rows && removed.has(rows[i])) && !gone.get(id)?.shift(),
  );
  return {
    ids: ids.filter((_, i) => kept[i]),
    rows: rows?.filter((_, i) => kept[i]),
  };
}
export function changes(existing: Local, ids: string[]) {
  const held = new Map<string, number>();
  for (const id of existing.ids) held.set(id, (held.get(id) ?? 0) + 1);
  let added = 0;
  for (const id of ids) {
    const left = held.get(id) ?? 0;
    if (left) held.set(id, left - 1);
    else added++;
  }
  return {
    added,
    removed: existing.ids.length - ids.length + added,
    same:
      existing.ids.length === ids.length &&
      ids.every((id, i) => existing.ids[i] === id),
  };
}

export type Link = {
  source: string;
  revision: number;
  rows: [entry: string, id: string][];
  keys?: Record<string, string>;
};
type Ref =
  | { kind: "file"; fileId: string }
  | { kind: "platform"; platformTrackId: string };
export type SendItem = {
  /** Used only by the desktop to retain each occurrence’s own notes. */
  localRow?: string;
  entryId?: string;
  groupEntryId?: string;
  ref: Ref;
  /** The local edit in this row. Absent for a row this computer doesn't hold. */
  id?: string;
};
export type Plan = {
  items: SendItem[];
  /** Local edits the website playlist gains. */
  added: string[];
  /** Website rows the send takes out. */
  removed: Occurrence[];
  /** Website rows that stay although this computer doesn't hold them. */
  kept: number;
  /** Local edits the website has no file for. They are left out. */
  unknown: string[];
  same: boolean;
};
const sentRow = (row: Occurrence, id?: string): SendItem => ({
  entryId: row.entryId,
  ...(row.groupEntryId ? { groupEntryId: row.groupEntryId } : {}),
  ref: row.fileId
    ? { kind: "file", fileId: row.fileId }
    : { kind: "platform", platformTrackId: row.platformId! },
  ...(id ? { id } : {}),
});

function occurrences(remote?: Playlist, link?: Link, rows?: string[]) {
  const ours = new Map(link?.rows);
  const mine = new Map<string, Occurrence[]>(),
    others = new Map<string, Occurrence[]>(),
    keyed = new Map<string, Occurrence>();
  for (const row of remote?.items ?? []) {
    const id = ours.get(row.entryId);
    const key = link?.keys?.[row.entryId];
    if (key && rows && id) {
      keyed.set(key, row);
      continue;
    }
    const [pool, label] = id ? [mine, id] : [others, row.fileId];
    if (label) pool.set(label, [...(pool.get(label) ?? []), row]);
  }
  return { mine, others, keyed, ours };
}

/** Keep the website's rows that have not been on this computer. */
function preserve(
  all: Occurrence[],
  items: SendItem[],
  used: Set<string>,
  ours: Map<string, string>,
) {
  const removed: Occurrence[] = [];
  let kept = 0;
  all.forEach((row, i) => {
    if (used.has(row.entryId)) return;
    if (ours.has(row.entryId)) {
      removed.push(row);
      return;
    }
    kept++;
    let at = 0;
    for (let j = i - 1; j >= 0 && !at; j--)
      at = items.findIndex((item) => item.entryId === all[j].entryId) + 1;
    items.splice(at, 0, sentRow(row));
  });
  return { removed, kept };
}

/** A Group row must name the Group's own copy of the file. */
function newEntry(
  id: string,
  fileId: string | undefined,
  remote?: Playlist,
): SendItem | undefined {
  if (!fileId) return;
  const source =
    remote?.groupId === undefined
      ? undefined
      : remote.items.find((r) => r.fileId === fileId && r.available);
  if (remote?.groupId !== undefined && !source) return;
  return {
    ...(source ? { groupEntryId: source.groupEntryId } : {}),
    ref: { kind: "file", fileId },
    id,
  };
}
/** The website playlist that this local order asks for. An edit replaces the
 * whole list, so every row that isn't ours to change has to be sent back. */
export function planSend(
  ids: string[],
  files: Record<string, string>,
  remote?: Playlist,
  link?: Link,
  rows?: string[],
): Plan {
  const { mine, others, keyed, ours } = occurrences(remote, link, rows);
  const used = new Set<string>(),
    added: string[] = [],
    unknown: string[] = [],
    items: SendItem[] = [];
  // A repeated track keeps the occurrence that follows the last row, so
  // removing an early one doesn't look like a reorder.
  let last = -1;
  const take = (pool?: Occurrence[]) => {
    if (!pool?.length) return;
    const next = pool.findIndex((row) => row.position > last);
    return pool.splice(Math.max(0, next), 1)[0];
  };
  for (const [i, id] of ids.entries()) {
    const fileId = files[id];
    const localRow = rows?.[i];
    const exact = localRow ? keyed.get(localRow) : undefined;
    const mark = localRow ? { localRow } : {};
    // A lost answer, or the same track added on both sides, already has a row.
    const row =
      exact && ours.get(exact.entryId) === id
        ? exact
        : (take(mine.get(id)) ?? take(others.get(fileId)));
    if (row) {
      last = row.position;
      used.add(row.entryId);
      items.push({ ...sentRow(row, id), ...mark });
      continue;
    }
    const item = newEntry(id, fileId, remote);
    if (item) {
      added.push(id);
      items.push({ ...item, ...mark });
    } else unknown.push(id);
  }
  const all = remote?.items ?? [];
  const { removed, kept } = preserve(all, items, used, ours);
  return {
    items,
    added,
    removed,
    kept,
    unknown,
    same:
      remote !== undefined &&
      items.length === all.length &&
      items.every((item, i) => item.entryId === all[i].entryId),
  };
}
export const mayEdit = (raw: unknown) => record(raw).canEdit === true;

export type Person = { id: string; name: string; about: string };
export type Request = Person & { request: string };
export type Friends = {
  me: Person;
  /** This member's own link, once they made one on the website. */
  link: string | null;
  friends: Person[];
  incoming: Request[];
  outgoing: Request[];
};
function person(value: unknown): Person {
  const p = record(value);
  return {
    id: id(p.memberId),
    name: label(p.displayName).slice(0, 80) || "Unnamed",
    about: label(p.about),
  };
}
function each<T>(value: unknown, read: (entry: unknown) => T): T[] {
  valid(Array.isArray(value) && value.length <= 10_000);
  return value.map(read);
}
const request = (value: unknown): Request => ({
  ...person(value),
  request: id(record(value).requestId),
});
export function readFriends(raw: unknown): Friends {
  const f = record(raw);
  return {
    me: person(f.me),
    link: f.link == null ? null : id(f.link),
    friends: each(f.friends, person),
    incoming: each(f.incoming, request),
    outgoing: each(f.outgoing, request),
  };
}

export type Room = {
  code: string;
  title: string;
  djs: number;
  listeners: number;
};
export type Known = Person & { profile?: { id: string; slug: string } };
export type Friend = Known & {
  /** Nothing for somebody who is not here, or appears offline. */
  here?: "online" | "playing";
  room?: Room;
  /** The last back-to-back. */
  played?: number;
};
export type Circle = Omit<Friends, "friends"> & {
  hidden: boolean;
  friends: Friend[];
  met: (Known & { played: number })[];
  blocked: Person[];
};
/** What came of a name, link or code. */
export type Added = {
  added?: { name: string; friend: boolean };
  /** Several DJs with one name, or nobody. */
  choices?: Known[];
};
function known(value: unknown): Known {
  const { vrdex } = record(value);
  if (!vrdex) return person(value);
  const { id: profile, slug } = record(vrdex);
  return { ...person(value), profile: { id: id(profile), slug: id(slug) } };
}
function friend(value: unknown): Friend {
  const { here, room, playedAt } = record(value);
  valid(here == null || here === "online" || here === "playing");
  const open = room == null ? undefined : record(room);
  return {
    ...known(value),
    ...(here && { here }),
    ...(open && {
      room: {
        code: id(open.code),
        title: label(open.title),
        djs: number(open.djs),
        listeners: number(open.listeners),
      },
    }),
    ...(playedAt != null && { played: Math.round(Number(playedAt)) }),
  };
}
export function readCircle(raw: unknown): Circle {
  const f = record(raw);
  return {
    ...readFriends(raw),
    hidden: f.hidden === true,
    friends: each(f.friends, friend),
    met: each(f.met, (value) => ({
      ...known(value),
      played: Math.round(Number(record(value).playedAt)),
    })),
    blocked: each(f.blocked, person),
  };
}
export function readAdded(raw: unknown): Added {
  const { added, choices } = record(raw);
  if (choices != null) return { choices: each(choices, known) };
  if (added == null) return {};
  const { displayName, state } = record(added);
  return {
    added: {
      name: label(displayName).slice(0, 80),
      friend: state === "friend",
    },
  };
}

export type Viewer = { id: string; name: string; role: "viewer" | "editor" };
export type Viewers = { rows: Viewer[]; cursor: string | null };
export function readViewers(raw: unknown, before?: Viewers): Viewers {
  const { page, cursor } = resultPage(raw, before?.cursor);
  const rows = new Map(before?.rows.map((r) => [r.id, r]));
  for (const entry of page) {
    const row = record(entry);
    const key = id(row.memberId);
    valid(row.role === "viewer" || row.role === "editor");
    rows.set(key, {
      id: key,
      role: row.role,
      name: label(row.displayName) || "Account unavailable",
    });
  }
  return { rows: [...rows.values()], cursor };
}
