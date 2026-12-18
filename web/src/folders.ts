// Music folders through the File System Access API (Chromium), which a
// browser remembers between visits but asks permission for again. Kept apart
// from music.ts (Workers, the DOM) so web/test can run it with a stand-in.
/** The File System Access API where the browser has it (Chromium). */
export type Permission = "granted" | "denied" | "prompt";
export type Handle = {
  kind: "file" | "directory";
  name: string;
  queryPermission?(o: { mode: "read" }): Promise<Permission>;
  requestPermission?(o: { mode: "read" }): Promise<Permission>;
};
export type FileHandle = Handle & { kind: "file"; getFile(): Promise<File> };
export type FolderHandle = Handle & {
  kind: "directory";
  values(): AsyncIterable<FileHandle | FolderHandle>;
  getDirectoryHandle(name: string): Promise<FolderHandle>;
  getFileHandle(name: string): Promise<FileHandle>;
  isSameEntry(other: Handle): Promise<boolean>;
};
/** Where a track's file is: inside a remembered folder, or a dropped file. */
export type Place = { folder: number; path: string } | { handle: FileHandle };
export type Found = { file: Blob; path: string; place?: Place };

/** WAV, FLAC and MP3, as the desktop reads them. */
export const AUDIO = /\.(wav|wave|flac|mp3)$/i;
export const RECONNECT =
  "Reconnect your music folder (the button at the bottom of the page), then load the track again.";

/**
 * Every audio file under `dir`. Paths start with the folder's own name, as
 * the library groups tracks by folder; a place is relative to the folder.
 */
export async function walk(
  dir: FolderHandle,
  nested: boolean,
  folder: number,
  base = dir.name + "/",
  found: Found[] = [],
) {
  for await (const h of dir.values()) {
    const path = base + h.name;
    if (h.kind === "directory") {
      if (nested) await walk(h, nested, folder, path + "/", found);
    } else if (AUDIO.test(h.name) && !h.name.startsWith("._"))
      found.push({
        file: await h.getFile(),
        path,
        place: { folder, path: path.slice(path.indexOf("/") + 1) },
      });
  }
  return found;
}
/** The file at `path` inside `dir`, if reading it is allowed. */
export async function locate(dir: FolderHandle, path: string) {
  if (!(await allowed(dir))) throw RECONNECT;
  const parts = path.split("/");
  let at = dir;
  for (const part of parts.slice(0, -1)) at = await at.getDirectoryHandle(part);
  return (await at.getFileHandle(parts.at(-1)!)).getFile();
}
export async function allowed(h: Handle) {
  return (
    !h.queryPermission ||
    (await h.queryPermission({ mode: "read" })) === "granted"
  );
}
