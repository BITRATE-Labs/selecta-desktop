// The Folders branch: only folders the DJ added, with their subfolders.
import assert from "node:assert/strict";
import test from "node:test";
import { folderTree } from "../src/folder-tree.ts";
import { playlistRows } from "../src/playlist-tree.ts";

const song = (path) => ({ id: path, path });
const outline = (folders, depth = 0) =>
  folders.flatMap((f) => [
    "  ".repeat(depth) + f.name + (f.place ? " · " + f.place : ""),
    ...outline(f.folders, depth + 1),
  ]);

test("Only added folders are listed, and the rest is still found", () => {
  const songs = [
    "D:\\Crates\\Techno\\2026\\a.flac",
    "d:/crates/techno/b.flac",
    "D:\\Crates\\House\\c.flac",
    "D:\\Crates 2\\d.flac",
    "E:\\Linked\\Only\\e.flac",
  ].map(song);
  const tree = folderTree(songs, ["D:\\Crates\\"]);
  assert.deepEqual(outline(tree.folders), [
    "Crates",
    "  House",
    "  Techno",
    "    2026",
  ]);
  const [root] = tree.folders;
  assert.equal(tree.pick(root.key).length, 3, "with its subfolders");
  const techno = root.folders[1];
  assert.deepEqual(
    tree.pick(techno.key).map((s) => s.path),
    [songs[0].path, songs[1].path],
    "one folder, however its path is written",
  );
  // A pane saved on a folder that is no longer listed keeps its tracks.
  assert.equal(tree.pick("E:\\Linked\\Only").length, 1);
  assert.ok(tree.has("E:\\Linked\\Only") && !tree.has("E:\\Link"));
});

test("Without an added folder there is none, and an empty one is kept", () => {
  assert.deepEqual(folderTree([song("D:\\A\\a.mp3")], []).folders, []);
  const tree = folderTree([], ["D:\\New"]);
  assert.deepEqual(outline(tree.folders), ["New"]);
  assert.ok(tree.has(tree.folders[0].key));
  // A drive, and a folder added inside another added one.
  const drive = folderTree([song("F:\\Sets\\a.mp3")], ["F:\\Sets", "F:\\"]);
  assert.deepEqual(outline(drive.folders), ["F:", "  Sets"]);
});

test("On the website, folders whose names start alike are both there", () => {
  const songs = ["Music/a.mp3", "Music 2/Sub/b.mp3"].map(song);
  const tree = folderTree(songs, ["Music", "Music 2"]);
  assert.deepEqual(outline(tree.folders), ["Music", "Music 2", "  Sub"]);
  assert.equal(tree.pick("Music").length, 1);
});

test("Two folders with one name carry their parent", () => {
  const names = (...roots) => outline(folderTree([], roots).folders);
  assert.deepEqual(names("D:\\Old\\Music", "D:\\New\\Music", "D:\\Extra"), [
    "Extra",
    "Music · New",
    "Music · Old",
  ]);
  assert.deepEqual(names("D:\\DJ\\Music", "E:\\DJ\\Music"), [
    "Music · D:\\DJ",
    "Music · E:\\DJ",
  ]);
});

test("Numbered folders sort naturally and only colliding parents need full paths", () => {
  const songs = ["Sets/Disc 10/a.wav", "Sets/Disc 2/b.wav"].map(song);
  const { folders } = folderTree(songs, [
    "Sets/Disc 2",
    "D:/Radio/Music",
    "D:/Club/Music",
    "E:/club/Music",
    "Sets/",
  ]);
  assert.deepEqual(outline(folders), [
    "Music · D:\\Club",
    "Music · E:\\club",
    "Music · Radio",
    "Sets",
    "  Disc 2",
    "  Disc 10",
  ]);
});

test("700 folders and 16,000 tracks are quick", () => {
  const songs = Array.from({ length: 16000 }, (_, i) =>
    song(`D:\\Music\\Group ${i % 70}\\Album ${i % 700}\\${i}.flac`),
  );
  const start = performance.now();
  const tree = folderTree(songs, ["D:\\Music"]);
  assert.equal(tree.pick(tree.folders[0].key).length, 16000);
  const ms = performance.now() - start;
  console.log(`16,000 tracks in ${ms.toFixed(0)} ms`);
  assert.ok(ms < 400, String(ms));
});

test("Playlist folders can start closed, and a choice wins", () => {
  const lists = [{ key: "a", folder: ["Sets"] }];
  const [{ key }] = playlistRows(lists, undefined, new Map());
  const keys = (folds, open) =>
    playlistRows(lists, undefined, folds, undefined, open).map((r) => r.key);
  assert.deepEqual(keys(new Map(), false), [key]);
  assert.deepEqual(keys(new Map([[key, true]]), false), [key, "a"]);
});
