import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { runnerImport } from "vite";

const styles = {
  name: "no-styles",
  enforce: "pre",
  resolveId: (id) => (id.endsWith(".css") ? "\0none" : null),
  load: (id) => (id === "\0none" ? "" : null),
};
globalThis.window = new EventTarget();
const {
  module: { TrackParts },
} = await runnerImport("./src/track-parts.tsx", { plugins: [styles] });

const section = 48000 * 6;
const count = 5;
const deck = { id: "a", rev: 1, length: section * count, pos: 0, parts: 7 };
const draw = (deckNow, progress, waiting) => {
  const decks = Array.from({ length: 8 }, () => ({
    id: "",
    rev: 0,
    length: 0,
    pos: 0,
  }));
  decks[0] = deckNow;
  return renderToStaticMarkup(
    createElement(TrackParts, {
      s: {
        view: { board: { decks } },
        pads: { dual: [false, false] },
        audio: { choice: {} },
        room: {
          role: "owner",
          group: { people: [], decks: [{ studio_waiting: waiting }] },
        },
        stems: { available: true, decks: [progress] },
      },
      i: 0,
      readOnly: false,
    }),
  );
};
const amber = (html) => html.includes("studioWaiting");
const progress = (done, active) => ({
  id: "a",
  rev: 1,
  enabled: true,
  preparing: done < count,
  active,
  ready: done ? [{ from: 0, until: done }] : [],
});

test("the stem border stays the same through a whole preparation in a room", () => {
  for (let done = 0; done <= count; done++) {
    // Ready here, then the room still names somebody or agrees a moment
    // later, then the deck plays Studio. The playhead moves along.
    const pos = Math.max(0, done - 1) * section;
    const p = progress(done, [2, 3]);
    for (const waiting of done < count ? [[], ["friend"]] : [[]])
      assert.equal(amber(draw({ ...deck, pos }, p, waiting)), false);
    const detail = { from: 0, until: done };
    assert.equal(amber(draw({ ...deck, pos, detail }, p, [])), false);
  }
});

test("the border names a friend who still holds the deck on Instant", () => {
  assert.equal(amber(draw(deck, progress(count, []), ["friend"])), true);
});
