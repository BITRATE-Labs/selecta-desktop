import test from "node:test";
import assert from "node:assert/strict";
import { runnerImport } from "vite";
import { computerSong } from "../src/computer-rows.ts";

globalThis.window = globalThis.document = new EventTarget();
const styles = {
  name: "no-styles",
  enforce: "pre",
  resolveId: (id) => (id.endsWith(".css") ? "\0none" : null),
  load: (id) => (id === "\0none" ? "" : null),
};
const { module } = await runnerImport("./src/elsewhere.ts", {
  plugins: [styles],
});
const { rowOf, supplied } = module;
const file = "a".repeat(64);
const row = (key) => ({
  ...{ key, title: "Far", artist: "DJ", musical_key: "4A" },
  ...{ bpm: 174, seconds: 301 },
});

test("a playlist keeps a track of the other computer by its file, if known", () => {
  const label = {
    ...{ title: "Far", artist: "DJ", key: "4A", bpm: "174" },
    ...{ seconds: "301", from: "pc:c1" },
  };
  for (const [key, id] of [
    [file, file],
    ["rb:7", "pc:c1:rb:7"],
    ["ref:soundcloud:5", "ref:soundcloud:5"],
  ])
    assert.deepEqual(rowOf(computerSong("c1", row(key))), [id, label]);
});

test("a waiting row is asked for where it came from", () => {
  const waits = { id: file, unavailable: "No local audio" };
  const far = supplied({ ...waits, away: "pc:c1" });
  assert.deepEqual(
    [far.id, far.remote, far.unavailable],
    ["pc:c1:" + file, true, undefined],
  );
  const linked = supplied({ ...waits, id: "pc:c1:rb:7", away: "pc:c1" });
  assert.equal(linked.id, "pc:c1:rb:7");
  // Its DJ is not in the room, or it never had one.
  for (const away of ["device", "", undefined]) {
    const song = { ...waits, away };
    assert.equal(supplied(song), song);
  }
});
