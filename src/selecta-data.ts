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
};
export type Playlist = Summary & { groupId?: string; items: Occurrence[] };
type Reason = "platform" | "unavailable" | "missing" | "unverified";
export type Row = Occurrence &
  ({ id: string; reason?: never } | { reason: Reason; id?: never });
export type Local = { name: string; ids: string[] };
export type Preview = { playlist: Playlist; rows: Row[]; ids: string[] };
export class SelectaError extends Error {}

function valid(ok: unknown): asserts ok {
  if (!ok)
    throw new SelectaError(
      "Selecta returned an incomplete playlist. Refresh to try again.",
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
  return { id: id(s.id), name, itemCount, revision: number(s.revision) };
}
export function readGroups(raw: unknown, previous?: Groups): Groups {
  const p = record(raw);
  valid(
    Array.isArray(p.page) &&
      p.page.length <= 50 &&
      typeof p.isDone === "boolean",
  );
  const cursor = p.isDone ? null : p.continueCursor;
  valid(
    p.isDone ||
      (typeof cursor === "string" &&
        cursor.length > 0 &&
        cursor.length <= 8192 &&
        cursor !== previous?.cursor),
  );
  const rows = new Map(previous?.rows.map((r) => [r.id, r]));
  for (const entry of p.page) {
    const g = record(entry);
    const key = id(g.groupId),
      name = label(g.name);
    valid(name.length && typeof g.closed === "boolean");
    rows.set(key, { id: key, name, closed: g.closed });
  }
  return { rows: [...rows.values()], cursor: cursor as string | null };
}
export function readPage(raw: unknown, previous?: Page): Page {
  const p = record(raw);
  valid(
    Array.isArray(p.page) &&
      p.page.length <= 50 &&
      typeof p.isDone === "boolean",
  );
  let cursor: string | null = null;
  if (!p.isDone) {
    valid(
      typeof p.continueCursor === "string" &&
        p.continueCursor.length > 0 &&
        p.continueCursor !== previous?.cursor,
    );
    cursor = p.continueCursor;
  }
  const rows = new Map(previous?.rows.map((r) => [r.id, r]));
  for (const entry of p.page) {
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
  return { ...head, groupId, items };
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
    throw new SelectaError(
      "The playlist or track availability changed. Your local copy is untouched. Refresh to review it again.",
    );
  if (
    !ids.length ||
    !isName(name) ||
    (existing && existing.name.toLowerCase() !== name.trim().toLowerCase())
  )
    throw new SelectaError(
      "Check the playlist name and local tracks before saving.",
    );
  const links = preview.rows.flatMap((row) =>
    row.beatportId && row.id ? [[row.beatportId, row.id]] : [],
  );
  return {
    name: existing?.name ?? name.trim(),
    source: playlist.id,
    revision: playlist.revision,
    ids,
    ...(links.length ? { beatport: Object.fromEntries(links) } : {}),
    ...(existing ? { expected: existing.ids } : {}),
  };
}
export function connectionOrigin(value: string) {
  const clean = value.trim().toLowerCase().replace(/\/$/, "");
  if (
    !/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.convex\.site$/.test(
      clean,
    )
  )
    throw new SelectaError(
      "Enter the HTTPS address ending in .convex.site, with no path.",
    );
  return clean;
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
