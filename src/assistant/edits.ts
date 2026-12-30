import { offerUndo, send, type Song } from "../api";
import type { Playlist } from "../library-catalog";
import { moveTo } from "../library-source-rows";
import { queueKey } from "../smart-load";
import { addRows } from "../track-drag";
import { removeRows } from "../track-selection";
import { exactId } from "../rekordbox";
import {
  readTags,
  saveTagEdits,
  tagKey,
  linkedTags,
  type LocalTags,
} from "../local-tags";
import { songMap } from "../library-data";
import { localStorage } from "../window-storage";
import {
  count,
  items,
  object,
  only,
  requireThat,
  word,
  oneOf,
  type Args,
} from "./input";
import { nameOf, playable } from "./library";
import { receipt, refresh, stale, type Desk } from "./desk";
import type { Approval } from "./turn";

function selected(desk: Desk, input: unknown) {
  const songs = desk.dir.selection(input);
  requireThat(
    songs.every(playable),
    "Choose playable copies from this computer.",
  );
  return songs;
}
function unchanged(desk: Desk, rows: Song[]) {
  desk.account.valid();
  for (const t of rows) {
    const next = desk.dir.read().track(t.id);
    requireThat(
      next &&
        playable(next) &&
        next.path === t.path &&
        nameOf(t) === nameOf(next),
      stale,
    );
  }
}
function queue(desk: Desk): Playlist {
  const { lib } = desk.read();
  requireThat(
    !lib.catalog?.private_lists?.includes(queueKey),
    "The queue is private.",
  );
  return (
    lib.catalog?.playlists.find((l) => l.key === queueKey) ?? {
      key: queueKey,
      name: "Play queue",
      folder: [],
      ids: [],
    }
  );
}
function signature(l: Playlist) {
  return JSON.stringify([l.key, l.name, l.group, l.ids, l.rows]);
}
function editable(desk: Desk, ref: unknown) {
  const l = desk.dir.list(ref);
  requireThat(
    desk.dir.read().personal.has(l.key) && !l.overlay,
    "Choose a playlist from My playlists.",
  );
  return l;
}

function anchor(list: Playlist, index: number, after = false) {
  if (index >= list.ids.length) return;
  return { index, id: list.ids[index], row: list.rows?.[index], after };
}

async function editFolder(
  desk: Desk,
  a: Args,
  approve: Approval,
  remove: boolean,
) {
  only(a, remove ? "action folder" : "action folder name");
  const key = desk.dir.folders.read(a.folder);
  const current = () => desk.dir.read().folders.find((f) => f.key === key);
  const folder = current();
  requireThat(folder, "Look up the folder in playlists first.");
  const next = remove ? undefined : word(a.name, 120);
  await approve({
    kind: remove ? "delete" : "change",
    title: (remove ? "Delete folder" : "Rename folder") + ` “${folder.name}”`,
    lines: [
      remove ? "Keep its playlists in My playlists." : "New name: " + next,
    ],
  });
  requireThat(current()?.name === folder.name, stale);
  await send("playlist", {
    action: remove ? "folder_delete" : "folder_name",
    key,
    name: next,
  });
  await refresh(desk);
  return receipt(
    remove
      ? `Deleted folder “${folder.name}”`
      : `Renamed folder “${folder.name}” to “${next}”`,
  );
}

function selectedRow(desk: Desk, a: Args, substitute: boolean) {
  only(
    a,
    substitute ? "action playlist position track" : "action playlist from to",
  );
  const current = () => editable(desk, a.playlist);
  const list = current(),
    before = signature(list);
  const { name, ids } = list;
  const from = count(substitute ? a.position : a.from, 1, ids.length) - 1;
  const to = substitute ? from : count(a.to, 1, ids.length) - 1;
  const source = desk.dir.read().track(ids[from]);
  const row = list.rows?.[from];
  requireThat(source && row, "Choose an available playlist row.");
  const other = substitute
    ? desk.dir.track(a.track)
    : desk.dir.read().track(ids[to]);
  requireThat(other, "Choose a visible destination.");
  requireThat(substitute || from !== to, "Choose a different position.");
  const title = substitute
    ? `Replace track ${from + 1} in “${name}”`
    : `Move track ${from + 1} to ${to + 1} in “${name}”`;
  return { current, list, before, from, to, row, source, other, title };
}

type Selection = ReturnType<typeof selectedRow>;
function undoRow(desk: Desk, selection: Selection, replacement?: string) {
  const { current, list, from, to, row, title } = selection;
  const { key, ids } = list;
  const after = current(),
    saved = signature(after);
  if (after.ids[to] === (replacement ?? ids[from]) && after.rows?.[to]) {
    offerUndo({
      text: title,
      undo: async () => {
        desk.account.valid();
        requireThat(signature(current()) === saved, stale);
        await send(
          "playlist",
          replacement
            ? {
                action: "substitute",
                key,
                index: to,
                row: after.rows?.[to],
                id: replacement,
                replacement: ids[from],
                allow_duplicates: true,
              }
            : {
                action: "place",
                key,
                id: ids[from],
                row,
                from: to,
                anchor: anchor(after, from, to < from),
              },
        );
        await desk.read().reload();
      },
    });
  }
}

async function rearrange(
  desk: Desk,
  a: Args,
  approve: Approval,
  substitute: boolean,
) {
  const selection = selectedRow(desk, a, substitute);
  const { current, list, before, from, to, row, source, other, title } =
    selection;
  const { key, name, ids } = list;
  let replacement: string | undefined;
  if (substitute) {
    requireThat(
      playable(source) && playable(other) && source.id === ids[from],
      "Choose two local recordings.",
    );
    replacement = await exactId(other.id);
    desk.account.valid();
    requireThat(
      !ids.includes(replacement),
      "That track is already in the playlist.",
    );
  }
  await approve({
    kind: "change",
    title,
    lines: substitute
      ? [
          nameOf(source) + " → " + nameOf(other),
          "Keep the note at this position.",
        ]
      : [nameOf(source), (from < to ? "After " : "Before ") + nameOf(other)],
  });
  requireThat(
    signature(current()) === before &&
      desk.dir.read().track(ids[from]) &&
      desk.dir.read().track(ids[to]),
    stale,
  );
  if (replacement) {
    unchanged(desk, [source, other]);
    requireThat(
      (await exactId(other.id)) === replacement &&
        signature(current()) === before,
      stale,
    );
    desk.account.valid();
    await send("playlist", {
      action: "substitute",
      key,
      index: from,
      row,
      id: ids[from],
      replacement,
    });
  } else {
    await send("playlist", {
      action: "place",
      key,
      id: ids[from],
      row,
      from,
      anchor: anchor(list, to, from < to),
    });
  }
  await refresh(desk);
  undoRow(desk, selection, replacement);
  return receipt(
    substitute
      ? `Replaced track ${from + 1} in “${name}” with ${nameOf(other)}`
      : `Moved ${nameOf(source)} to ${to + 1} in “${name}”`,
  );
}

async function createList(
  desk: Desk,
  a: Args,
  approve: Approval,
  folder: boolean,
) {
  only(a, folder ? "action name" : "action name tracks");
  const name = word(a.name, 120);
  const rows = a.tracks ? selected(desk, a.tracks) : [];
  await approve({
    kind: "change",
    title: `Create ${folder ? "folder" : "playlist"} “${name}”`,
    lines: rows.map(nameOf),
  });
  unchanged(desk, rows);
  const ids = await Promise.all(rows.map((t) => exactId(t.id)));
  unchanged(desk, rows);
  await send("playlist", {
    action: folder ? "folder_new" : "create",
    name,
    ids,
  });
  await refresh(desk);
  return receipt(
    `Created ${folder ? "folder" : "playlist"} “${name}”${rows.length ? " with " + rows.length + " tracks" : ""}`,
  );
}

type ListEdit = {
  desk: Desk;
  a: Args;
  approve: Approval;
  list: Playlist;
  validate: () => void;
};
async function insertTracks(
  { desk, a, approve, list, validate }: ListEdit,
  enqueue: boolean,
) {
  const { name } = list;
  only(a, enqueue ? "tracks" : "action playlist tracks position");
  const at =
    a.position == null
      ? undefined
      : count(a.position, 1, list.ids.length + 1) - 1;
  const songs = selected(desk, a.tracks);
  await approve({
    kind: "change",
    title: `Add to “${name}”` + (at == null ? "" : ` at position ${at + 1}`),
    lines: [...songs.map(nameOf), "Skip tracks already in the list."],
  });
  validate();
  unchanged(desk, songs);
  const inserted = await addRows(
    list,
    songs,
    at == null ? undefined : anchor(list, at),
    "skip",
  );
  return `Added ${inserted.length} of ${songs.length} to “${name}”`;
}
async function removeTracks({ desk, a, approve, list, validate }: ListEdit) {
  const { name } = list,
    { dir } = desk;
  only(a, "action playlist positions");
  const positions = items(a.positions).map(
    (n) => count(n, 1, list.ids.length) - 1,
  );
  requireThat(new Set(positions).size === positions.length);
  const rows: [number, string][] = positions.map((i) => [i, list.ids[i]]);
  const lines = rows.map(([i, id]) => {
    const t = dir.read().track(id);
    requireThat(t, "Choose visible tracks from the playlist.");
    return `${i + 1}. ${nameOf(t)}`;
  });
  await approve({ kind: "delete", title: `Remove from “${name}”`, lines });
  validate();
  await removeRows(list, rows);
  return `Removed ${rows.length} from “${name}”`;
}
async function fileList({ desk, a, approve, list, validate }: ListEdit) {
  const { name, key } = list,
    { dir } = desk;
  only(a, "action playlist folder");
  const find = () =>
    a.folder === "root"
      ? { key: "", name: "My playlists" }
      : dir.read().folders.find((f) => f.key === dir.folders.read(a.folder));
  const folder = find();
  requireThat(folder, "Look up the folder in playlists first.");
  await approve({
    kind: "change",
    title: `Move “${name}”`,
    lines: ["To " + folder.name],
  });
  validate();
  requireThat(find()?.name === folder.name, stale);
  await moveTo(key, folder.key);
  return `Moved “${name}” to “${folder.name}”`;
}
async function renameOrDelete(
  { a, approve, list, validate }: ListEdit,
  action: "rename" | "delete",
) {
  const { key, name } = list;
  requireThat(key !== queueKey, "Keep the built-in queue.");
  const remove = action === "delete";
  only(a, remove ? "action playlist" : "action playlist name");
  const next = remove ? name : word(a.name, 120);
  await approve({
    kind: remove ? "delete" : "change",
    title: (remove ? "Delete" : "Rename") + ` “${name}”`,
    lines: remove
      ? [`${list.ids.length} entries. Audio files stay in the library.`]
      : ["New name: " + next],
  });
  validate();
  await send("playlist", { action, key, name: next });
  return remove
    ? `Deleted playlist “${name}”`
    : `Renamed “${name}” to “${next}”`;
}
export async function editList(
  desk: Desk,
  a: Args,
  approve: Approval,
  enqueue = false,
) {
  const action = enqueue
    ? "add"
    : oneOf(a.action, [
        "create",
        "create_folder",
        "rename_folder",
        "delete_folder",
        "reorder",
        "substitute",
        "rename",
        "move",
        "delete",
        "add",
        "remove",
      ]);
  if (action === "rename_folder" || action === "delete_folder")
    return editFolder(desk, a, approve, action === "delete_folder");
  if (action === "substitute" || action === "reorder")
    return rearrange(desk, a, approve, action === "substitute");
  if (action === "create" || action === "create_folder")
    return createList(desk, a, approve, action === "create_folder");
  const current = () => (enqueue ? queue(desk) : editable(desk, a.playlist));
  const list = current(),
    before = signature(list);
  const validate = () => {
    desk.account.valid();
    requireThat(before === signature(current()), stale);
  };
  let message: string;
  const edit = { desk, a, approve, list, validate };
  switch (action) {
    case "add":
      message = await insertTracks(edit, enqueue);
      break;
    case "remove":
      message = await removeTracks(edit);
      break;
    case "move":
      message = await fileList(edit);
      break;
    default:
      message = await renameOrDelete(edit, action);
  }
  await refresh(desk);
  return receipt(message);
}
export async function editMetadata(desk: Desk, a: Args, approve: Approval) {
  only(a, "tracks values");
  const rows = selected(desk, a.tracks);
  const patch = object(a.values);
  only(patch, "title artist key genre energy");
  requireThat(Object.keys(patch).length);
  const changes: LocalTags = {};
  for (const k of ["title", "artist", "genre", "key"] as const)
    if (k in patch) changes[k] = word(patch[k]);
  if (changes.key)
    requireThat(
      /^(?:[1-9]|1[0-2])[AB]$/.test(changes.key),
      "Choose a Camelot key.",
    );
  if ("energy" in patch) changes.energy = count(patch.energy, 1, 5);
  const { lib } = desk.read();
  const bindings = lib.catalog?.native_ids;
  const read = () =>
    linkedTags(readTags(localStorage), bindings, songMap(lib.songs));
  const edits = (tags: Map<string, LocalTags>) =>
    rows.map((song) => ({
      song,
      patch: { ...tags.get(tagKey(song)), ...changes },
    }));
  const before = read();
  await approve({
    kind: "change",
    title: "Change local tags",
    lines: [
      ...Object.entries(changes).map(([key, value]) => key + " → " + value),
      ...rows.map(nameOf),
      "The source files stay unchanged.",
    ],
  });
  unchanged(desk, rows);
  const now = read();
  requireThat(
    rows.every(
      (s) =>
        JSON.stringify(before.get(tagKey(s))) ===
        JSON.stringify(now.get(tagKey(s))),
    ),
    stale,
  );
  desk.read().setTags(saveTagEdits(localStorage, edits(now), bindings));
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  return receipt(
    `Changed ${Object.keys(changes).join(", ")} on ${rows.length} tracks`,
  );
}
