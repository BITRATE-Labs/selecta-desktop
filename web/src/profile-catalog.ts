// Serialized browser Shelf. The worklet strips temporary account/visit
// tracks, cues and cuts before saving. Only the local track fields cross
// profile boundaries. Unknown fields always stay with their original owner.
type Row = Record<string, unknown>;
type Track = Row & { id: string };
type Edits = Row & { pinned?: string[]; hidden?: string[] };
type List = Row & { key: string; ids: string[]; rows?: string[] };
type Shelf = {
  entries?: Track[];
  local?: Record<string, Edits>;
  notes?: Record<string, Row>;
  links?: unknown[];
  private?: string[];
  unlocked?: string[];
  copies?: Record<string, string[]>;
  playlists?: List[];
  playlist_references?: Row;
  jumps?: number[];
  jumps2?: number[];
  previews_off?: boolean;
  samples?: unknown[];
};
const pool = [
  "entries",
  "local",
  "notes",
  "links",
  "private",
  "unlocked",
  "copies",
] as const;
const decode = new TextDecoder();
const encode = new TextEncoder();

function shelf(bytes: unknown): Shelf {
  if (bytes === undefined) return {};
  if (bytes instanceof Uint8Array) {
    const data = JSON.parse(decode.decode(bytes));
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  }
  throw Error("Could not read the saved library.");
}

const bytes = (data: Shelf) => encode.encode(JSON.stringify(data));
function tracks(data: Shelf): Shelf {
  return Object.fromEntries(pool.map((key) => [key, data[key]]));
}

function personal(data: Shelf) {
  const own = { ...data };
  for (const field of pool) delete own[field];
  return own;
}

export function openShelf(shared: unknown, own: unknown, scoped: boolean) {
  if (!scoped) return shared as Uint8Array | undefined;
  return bytes({ ...tracks(shelf(shared)), ...personal(shelf(own)) });
}

// Copy playlist order and the identity of each occurrence, never a remote
// label, a missing track reference or a previous visit's account metadata.
function localList(list: List, ids: Set<string>) {
  const keep = list.ids.map((id) => ids.has(id));
  if (keep.length && !keep.some(Boolean)) return [];
  const selected = (_: string, index: number) => keep[index];
  return [
    {
      key: list.key,
      name: list.name,
      folder: list.folder,
      group: list.group,
      ids: list.ids.filter(selected),
      rows: list.rows?.filter(selected),
    },
  ];
}

export function duplicateShelf(
  shared: unknown,
  own: unknown,
  playlists: boolean,
) {
  const current = shelf(own);
  const { jumps, jumps2, previews_off, playlists: lists } = current;
  const copy: Shelf = { jumps, jumps2, previews_off };
  if (playlists && lists?.length) {
    const library = shared === own ? current : shelf(shared);
    const ids = new Set(library.entries?.map((row) => row.id));
    copy.playlists = lists.flatMap((list) => localList(list, ids));
  }
  return bytes(copy);
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

// A stale tab may save its playlist after another DJ edited a cue. Apply
// only changed rows to the latest persisted pool, preserving unrelated edits.
function mergeRows<T>(
  head: Record<string, T> = {},
  old: Record<string, T> = {},
  next: Record<string, T> = {},
  combine?: (saved: T, before: T | undefined, change: T) => T,
) {
  const result = new Map(Object.entries(head));
  for (const key of Object.keys(old))
    if (!Object.hasOwn(next, key)) result.delete(key);
  for (const [key, value] of Object.entries(next)) {
    if (same(value, old[key])) continue;
    const saved = result.get(key);
    const changed =
      combine && saved !== undefined ? combine(saved, old[key], value) : value;
    result.set(key, changed);
  }
  return Object.fromEntries(result);
}

function mergeSet(
  head: string[] = [],
  old: string[] = [],
  next: string[] = [],
) {
  const result = new Set(head);
  const was = new Set(old),
    now = new Set(next);
  for (const id of was) if (!now.has(id)) result.delete(id);
  for (const id of now) if (!was.has(id)) result.add(id);
  return [...result];
}

const indexed = (rows: Track[] = []) =>
  Object.fromEntries(rows.map((row) => [row.id, row]));

// The first cue and the first manual grid edit both create a full Edits
// row. Treat untouched default fields as unchanged when two tabs do this.
function mergeEdits(saved: Edits, before: Edits | undefined, change: Edits) {
  const initial = before ?? { manual: false, pinned: [], cues: [], hidden: [] };
  const edits: Edits = mergeRows(saved, initial, change);
  if (change.pinned)
    edits.pinned = mergeSet(saved.pinned, initial.pinned, change.pinned);
  if (change.hidden)
    edits.hidden = mergeSet(saved.hidden, initial.hidden, change.hidden);
  return edits;
}

function mergeTrack(saved: Track, before: Track | undefined, change: Track) {
  return { ...mergeRows(saved, before, change), id: change.id };
}

function mergeTracks(head: Shelf, old: Shelf, next: Shelf) {
  return {
    entries: Object.values(
      mergeRows(
        indexed(head.entries),
        indexed(old.entries),
        indexed(next.entries),
        mergeTrack,
      ),
    ),
    local: mergeRows(head.local, old.local, next.local, mergeEdits),
    notes: mergeRows(head.notes, old.notes, next.notes, mergeRows),
    copies: mergeRows(head.copies, old.copies, next.copies, mergeSet),
    links: same(old.links, next.links) ? head.links : next.links,
    private: mergeSet(head.private, old.private, next.private),
    unlocked: mergeSet(head.unlocked, old.unlocked, next.unlocked),
  };
}

export function saveShelf(
  shared: unknown,
  own: unknown,
  previous: Uint8Array | undefined,
  update: Uint8Array,
  scoped: boolean,
  concurrent: boolean,
) {
  // In the common case the original single-profile document is already
  // exactly what needs to be stored. Avoid re-serializing a whole library.
  if (!scoped && !concurrent) return { shared: update };
  const head = shelf(shared);
  const next = shelf(update);
  const old = concurrent ? shelf(previous) : undefined;
  const changed = old ? mergeTracks(head, old, next) : tracks(next);
  const owner = scoped ? shelf(own) : head;
  const privateFields = old
    ? mergeRows(personal(owner), personal(old), personal(next))
    : personal(next);
  if (!scoped) return { shared: bytes({ ...changed, ...privateFields }) };
  return {
    shared: bytes({ ...personal(head), ...changed }),
    own: bytes(privateFields),
  };
}
