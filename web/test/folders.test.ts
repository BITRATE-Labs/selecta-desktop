// A remembered music folder, through a stand-in for the File System Access
// API's directory handle (a headless browser can't pick a real one).
import assert from "node:assert/strict";
import test from "node:test";
import {
  RECONNECT,
  locate,
  walk,
  type FileHandle,
  type FolderHandle,
} from "../src/folders.ts";

let permission: "granted" | "prompt" = "granted";
const ask = async () => permission;
function file(name: string): FileHandle {
  return {
    kind: "file",
    name,
    queryPermission: ask,
    getFile: async () => new File([name], name),
  };
}
function folder(
  name: string,
  items: (FileHandle | FolderHandle)[],
): FolderHandle {
  const find = <T>(kind: string, n: string) => {
    const h = items.find((i) => i.kind === kind && i.name === n);
    if (!h) throw new DOMException(n, "NotFoundError");
    return h as T;
  };
  return {
    kind: "directory",
    name,
    queryPermission: ask,
    async *values() {
      yield* items;
    },
    getDirectoryHandle: async (n) => find<FolderHandle>("directory", n),
    getFileHandle: async (n) => find<FileHandle>("file", n),
    isSameEntry: async (other) => other.name === name,
  };
}
const root = folder("Music", [
  file("A - One.flac"),
  file("notes.txt"),
  file("._A - One.flac"),
  folder("Edits", [file("B - Two.WAV"), folder("Deeper", [file("C.mp3")])]),
]);

test("a folder lists its WAV, FLAC and MP3 files, with subfolders if asked", async () => {
  const top = await walk(root, false, 3);
  assert.deepEqual(
    top.map((f) => [f.path, f.place]),
    [["Music/A - One.flac", { folder: 3, path: "A - One.flac" }]],
  );
  const all = await walk(root, true, 3);
  assert.deepEqual(
    all.map((f) => f.path),
    [
      "Music/A - One.flac",
      "Music/Edits/B - Two.WAV",
      "Music/Edits/Deeper/C.mp3",
    ],
  );
  assert.equal(await (all[2].file as File).text(), "C.mp3");
  const place = all[2].place as { path: string };
  assert.equal(await (await locate(root, place.path)).text(), "C.mp3");
});

test("a remembered track is found again, or asks for the folder's permission", async () => {
  permission = "granted";
  const found = await locate(root, "Edits/Deeper/C.mp3");
  assert.equal(await (found as File).text(), "C.mp3");
  await assert.rejects(locate(root, "Edits/Gone.mp3"));
  permission = "prompt";
  await assert.rejects(
    locate(root, "Edits/Deeper/C.mp3"),
    (e) => e === RECONNECT,
  );
});
