import assert from "node:assert/strict";
import { test } from "node:test";
import {
  encodeScheme,
  decodeScheme,
  themeSwatches,
} from "../src/room-colors.ts";
const scheme = {
  tone: "dark",
  colors: { background: "#000102", text: "#ffccff", accent: "#ffc000" },
  decks: Array(8).fill("#c1f7a3"),
  vocal: "#dd3300",
};

test("room themes are only a palette and bounded deck colors", () => {
  const sent = encodeScheme({
    ...scheme,
    logo: "image",
    name: "host",
    layouts: {},
  });
  assert.deepEqual(sent.colors, [
    [0, 1, 2],
    [255, 204, 255],
    [255, 192, 0],
  ]);
  assert.deepEqual(Object.keys(sent), ["light", "colors", "decks", "vocal"]);
  assert.deepEqual(decodeScheme(sent), scheme);
  const stock = decodeScheme(
    encodeScheme({ ...scheme, tone: "light", colors: undefined }),
  );
  assert.equal(stock.colors, undefined);
  assert.equal(stock.tone, "light");
  assert.deepEqual(themeSwatches(stock).slice(-2), scheme.decks.slice(0, 2));
});
test("a malformed or absent theme can never provide CSS values", () => {
  const sent = encodeScheme(scheme);
  for (const bad of [
    null,
    undefined,
    {},
    { ...sent, colors: "url(image)" },
    { ...sent, light: 0 },
    { ...sent, decks: [] },
    { ...sent, vocal: [-1, 0, 0] },
    { ...sent, colors: [["1", 2, 3], ...sent.colors.slice(1)] },
    { ...sent, decks: Array(8).fill([1, 2, 256]) },
  ]) {
    assert.equal(decodeScheme(bad), undefined);
  }
});
