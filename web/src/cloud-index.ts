import { checkFile, owned, type Entry, type Page } from "./vault-account.ts";

type Cursor = string | undefined;
type Query = { folderId?: string; folderCursor?: string; entryCursor?: string };
type Read = (query: Query) => Promise<Page>;

function advance(seen: Set<string>, cursor?: string | null) {
  if (!cursor) return;
  if (seen.has(cursor))
    throw Error("Vault returned the same page twice. Refresh to try again.");
  seen.add(cursor);
  return cursor;
}

// The folder and audio cursors advance independently. An omitted cursor
// starts that half again, so never read a finished half a second time.
export async function vaultIndex(read: Read, progress?: (n: number) => void) {
  const folders = new Set<string | undefined>([undefined]);
  const files = new Map<string, Entry>();
  for (const folderId of folders) {
    const children = new Set<string>();
    const entries = new Set<string>();
    let folderCursor: Cursor,
      entryCursor: Cursor,
      first = true;
    do {
      const page = owned(await read({ folderId, folderCursor, entryCursor }));
      if (first || folderCursor) {
        for (const folder of page.folders)
          if (folder.folderId) folders.add(folder.folderId);
        folderCursor = advance(children, page.nextFolderCursor);
      }
      if (first || entryCursor) {
        for (const row of page.entries) {
          if (!row.entryId || !row.fileId || files.has(row.fileSha)) continue;
          try {
            checkFile(row.filename, row.sizeBytes);
          } catch {
            continue;
          }
          files.set(row.fileSha, row);
        }
        entryCursor = advance(entries, page.nextEntryCursor);
      }
      progress?.(files.size);
      first = false;
    } while (folderCursor || entryCursor);
  }
  return files;
}

// The library is searchable before a single audio download. The real file's
// tags and detected beatgrid take over once a deck actually needs the audio.
export function indexRow(entry: Entry) {
  const filename = entry.filename.replace(/[\\/]/g, "_");
  const { credit, purchase } = entry;
  const bpm = credit?.bpm;
  const tagged = typeof bpm === "number" && bpm >= 10 && bpm <= 500;
  return {
    id: entry.fileSha,
    path: "Vault/" + filename,
    title:
      credit?.title?.trim() ||
      purchase?.title?.trim() ||
      filename.replace(/\.[^.]*$/, ""),
    artist: credit?.artist?.trim() || purchase?.artist?.trim() || "",
    key: credit?.musicalKey?.trim() || "",
    marks: { bpm: tagged ? bpm : 120, grid: 0, drop: 0, cue: 0 },
    tagged,
    has_grid: false,
  };
}
