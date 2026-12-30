import test from "node:test";
import assert from "node:assert/strict";
import {
  allowsResearch,
  catalogueQuery,
  localSourceHints,
  sharedCredits,
} from "../src/track-provenance.ts";
import { sourceTagDraft } from "../src/track-tags.ts";

const plain = { title: "Test title", artist: "Artist", path: "tests/clip.wav" };

test("source suggestions stay local and rely on explicit clues, never catalogue absence", () => {
  for (const title of [
    "Dubplate",
    "A dub",
    "Example (Dub Mix)",
    "Sample (VIP)",
    "Example (Exclusive)",
    "Not a dubplate",
    "Unknown",
  ]) {
    assert.deepEqual(localSourceHints({ ...plain, title }), []);
  }
  const track = {
    ...plain,
    title: "Example [Dubplate]",
    path: "private/Patreon/Test DJ Pack 2/track_[Free_DL].flac",
    meta: { Grouping: "Dubplates" },
    source: { fields: { Label: "Patreon exclusive" } },
  };
  const hints = localSourceHints(track);
  assert.deepEqual(hints, [
    { label: "Dubplate", from: "Title" },
    { label: "Patreon", from: "Label" },
    { label: "Free download", from: "File name" },
    { label: "Track pack", from: "Folder" },
  ]);
  assert.deepEqual(
    localSourceHints({ ...plain, path: "Dubplates/Other/clip.mp3" }),
    [],
  );
  assert.deepEqual(
    localSourceHints({ ...plain, path: "Dubplates\\clip.mp3" }),
    [{ label: "Dubplate", from: "Folder" }],
  );
  assert.deepEqual(localSourceHints({ ...track, supplier: "dj-1" }), []);
  assert.deepEqual(localSourceHints({ ...track, remote: true }), []);
});

test("only the visible credit can become a search, and no private library or guest rows qualify", () => {
  for (const key of [
    "inheritedLock",
    "privateList",
    "privateTrack",
    "away",
    "supplier",
    "friendPlay",
    "remote",
    "roomContribution",
  ])
    assert.equal(allowsResearch({ ...plain, [key]: true }), false);
  for (const title of [
    "",
    "blob/track.wav",
    "https://example.invalid",
    "a@b",
    "clip\nextra",
    "/folder/hidden",
    "Q:/samples/test",
    "x".repeat(256),
  ]) {
    assert.equal(catalogueQuery("Artist", title), "");
  }
  assert.equal(
    catalogueQuery("  AC/DC ", " Track (Remix) "),
    "AC/DC Track (Remix)",
  );
});

test("drafting a source tag preserves every existing definition, including a custom parent", () => {
  const existing = [{ id: "other", name: "My styles", color: "#765432" }];
  const first = sourceTagDraft(Object.freeze(existing), "Patreon");
  const [other, group, source] = first.labels;
  assert.equal(other, existing[0]);
  assert.equal(group.name, "Source");
  assert.equal(source.parent, group.id);
  assert.deepEqual(first.choices, { [source.id]: true });
  const second = sourceTagDraft(
    [other, { ...source, parent: other.id }],
    "patreon",
  );
  assert.equal(second.labels.length, 2);
  assert.equal(second.labels[1].parent, other.id);
  assert.deepEqual(second.choices, first.choices);
  assert.equal(sourceTagDraft(existing).labels, existing);
});

test("site summaries support catalogue and artist subdomains and reject malformed credits", () => {
  const a = {
    site: "discogs.com",
    kind: "release",
    url: "https://www.discogs.com/release/100",
    mine: false,
    count: 1,
  };
  const b = {
    ...a,
    site: "bandcamp.com",
    kind: "pack",
    url: "https://example.bandcamp.com/album/test",
  };
  assert.deepEqual(
    sharedCredits([
      a,
      b,
      null,
      { ...a, site: "other.test" },
      { ...b, count: 0 },
      { ...a, url: "other" },
      { ...b, kind: "bad" },
    ]),
    [a, b],
  );
  assert.throws(() => sharedCredits(null));
});
