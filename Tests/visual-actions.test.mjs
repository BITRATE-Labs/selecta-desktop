import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { build } from "esbuild";

globalThis.window = { addEventListener() {} };
const { heldGate } = await import("../src/stage-hold.ts");
const { outputFiles } = await build({
  entryPoints: ["src/midi-targets.ts"],
  bundle: true,
  format: "esm",
  write: false,
});
const { bindingName, modeOf, targets } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);

test("every visual can be mapped, by the name it has in Visuals", () => {
  const folder = new URL("../src/shader/scenes/", import.meta.url);
  const files = readdirSync(folder).filter((f) => f.endsWith(".ts"));
  for (const file of files) {
    const target = "visuals.show-" + file.slice(0, -3);
    const [, name] = /^ {2}name: "(.+)",$/m.exec(
      readFileSync(new URL(file, folder), "utf8"),
    );
    assert.equal(modeOf(target), "button", target + " in midi-actions.json");
    assert.equal(bindingName(target), "Visuals \u00b7 " + name);
  }
  const mapped = targets.filter((t) => t.startsWith("visuals.show-"));
  assert.equal(mapped.length, files.length);
  assert.equal(bindingName("visuals.next"), "Visuals \u00b7 Next visual");
  assert.equal(bindingName("visuals.scene-8"), "Visuals \u00b7 Scene 8");
  assert.equal(modeOf("visuals.hit-black"), "hold");
  // The deck and the mixer keep theirs.
  assert.equal(bindingName("a.next"), "Deck 1 \u00b7 Next cue");
  assert.equal(modeOf("mix.cross"), "axis");
});

test("a drummed blackout stays under three a second and ends at once", () => {
  const dark = heldGate();
  let starts = 0,
    was = false;
  // Down and up every 40 ms for ten seconds, read as fast as a page draws.
  for (let t = 0; t < 10000; t += 16) {
    const now = dark(Math.floor(t / 40) % 2 === 0, t);
    if (now && !was) starts++;
    was = now;
  }
  assert.ok(starts > 20 && starts < 30, String(starts));
  assert.equal(dark(false, 10001), false);
  assert.equal(dark(true, 11000), true);
  assert.equal(dark(true, 60000), true);
  assert.equal(dark(false, 60001), false);
});
