import assert from "node:assert/strict";
import {
  keyPairs,
  filterKeys,
  keyHint,
  displayKey,
  phaseAt,
} from "../src/music.ts";

// An independent list in wheel order catches circular table mistakes.
const expected = {
  A: [
    "G♯m",
    "E♭m",
    "B♭m",
    "Fm",
    "Cm",
    "Gm",
    "Dm",
    "Am",
    "Em",
    "Bm",
    "F♯m",
    "C♯m",
  ],
  B: ["B", "F♯", "D♭", "A♭", "E♭", "B♭", "F", "C", "G", "D", "A", "E"],
};
for (const [mode, notes] of Object.entries(expected)) {
  for (const [j, note] of notes.entries()) {
    const code = String(j + 1) + mode;
    assert.equal(displayKey(note), code);
    assert.equal(displayKey(code, false), note);
    assert.equal(
      keyHint(code)["data-hint"],
      mode === "A" ? note.slice(0, -1) + " minor" : note + " major",
    );
    assert.equal(keyHint(note)["data-hint"], code + " · Camelot");
    assert.equal(keyHint(note).title, undefined);
    for (let shift = -24; shift <= 24; shift++) {
      const changed = displayKey(code, true, shift);
      assert.equal(displayKey(changed, true, -shift), code);
      assert.equal(
        keyHint(note, true, shift)["data-hint"],
        keyHint(changed)["data-hint"],
      );
    }
  }
}
assert.deepEqual(keyHint("unknown"), {});
assert.equal(displayKey("C# minor"), "12A");
// Open Key tags name the same 24 keys and follow the notation setting too.
for (const [open, wheel, note] of [
  ["1m", "8A", "Am"],
  ["1d", "8B", "C"],
  ["9m", "4A", "Fm"],
  ["6d", "1B", "B"],
  ["12m", "7A", "Dm"],
]) {
  assert.equal(displayKey(open), wheel);
  assert.equal(displayKey(open, false), note);
}
assert.equal(displayKey("13m"), "13m");
assert.equal(displayKey("G flat"), "G flat");
assert.equal(displayKey("E-flat draft"), "E-flat draft");
for (let beat = -32; beat < 1000; beat++)
  assert.equal(
    phaseAt(Math.round((beat * 2880000) / 174), 0, 174).beat,
    (((beat % 4) + 4) % 4) + 1,
  );
console.log(
  "PASS opposite key tooltip in all 24 keys, transpositions, no invented key, beat numbers 1 to 4",
);

assert.equal(keyPairs.length, 12);
assert.equal(new Set(keyPairs.flatMap((k) => k.split("/"))).size, 24);
for (const [i, pair] of keyPairs.entries()) {
  assert.equal(pair, i + 1 + "A/" + (((i + 3) % 12) + 1) + "B");
  const [a, b] = pair.split("/");
  assert.equal(displayKey(displayKey(a, false).slice(0, -1)), b);
  assert.deepEqual(filterKeys(pair), [a.toLowerCase(), b.toLowerCase()]);
}
assert.deepEqual(filterKeys("Fm"), ["4a"]);
assert.deepEqual(filterKeys("7B"), ["7b"]);
assert.equal(filterKeys(""), null);
