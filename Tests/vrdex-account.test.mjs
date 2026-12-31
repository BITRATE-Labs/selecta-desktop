// A connected VRDex account, with made-up profiles.
import assert from "node:assert/strict";
import test from "node:test";

const local = new Map();
globalThis.localStorage = {
  getItem: (key) => local.get(key) ?? null,
  setItem: (key, value) => local.set(key, value),
  removeItem: (key) => local.delete(key),
};
const { accountProfile, getVrdexProfile, storeVrdexProfile } =
  await import("../src/vrdex-data.ts");
const { readVrdexAccount, vrdexAccount } =
  await import("../src/vrdex-account.ts");
const { profileOf, proveProfiles } = await import("../src/dj-profiles.ts");
const { lookOf } = await import("../src/dj-logo.ts");
const { cells, nameLines } = await import("../src/dj-tile.ts");

const own = (n, more) => ({
  id: "p" + n,
  slug: "dj-" + n,
  name: "DJ " + n,
  type: "person",
  public: true,
  ...more,
});
const typed = { id: "typed", slug: "typed-dj" };
const account = (vrdex, more) =>
  readVrdexAccount({
    configured: true,
    lab: false,
    scopes: ["friends:read"],
    vrdex,
    ...more,
  });
const connected = (profiles, chosen = null) =>
  account({ state: "connected", profiles, chosen });

test("the connected profile replaces a typed one and leaves with the account", () => {
  storeVrdexProfile(typed);
  connected([own(1), own(2, { type: "community" })], "p1");
  assert.deepEqual(getVrdexProfile(), { id: "p1", slug: "dj-1" });
  assert.deepEqual(accountProfile(), getVrdexProfile());
  assert.equal(vrdexAccount().link.people.length, 1);
  // Not read yet after a restart: keep what the account proved last time.
  account(undefined);
  assert.equal(getVrdexProfile().id, "p1");
  account({ state: "reconnect", profiles: [], chosen: null });
  assert.equal(getVrdexProfile(), null);
  connected([own(1)], "p1");
  account(null);
  assert.equal(getVrdexProfile(), null);
  connected([own(1)], "p1");
  readVrdexAccount({ configured: false, lab: false });
  assert.equal(getVrdexProfile(), null);
});

test("a hidden profile, a community or an open choice never reaches a room", () => {
  connected([own(1, { public: false })], "p1");
  assert.equal(getVrdexProfile(), null);
  storeVrdexProfile({ id: "p1", slug: "dj-1" });
  connected([own(1, { public: false })], "p1");
  assert.equal(getVrdexProfile(), null, "also when it was typed before");
  connected([own(1), own(2)]);
  assert.equal(getVrdexProfile(), null);
  connected([own(3, { type: "community" })], "p3");
  assert.equal(getVrdexProfile(), null);
  connected([own(1, { slug: "../x" })], "p1");
  assert.equal(getVrdexProfile(), null);
});

test("without a connection a typed profile stays", () => {
  storeVrdexProfile(typed);
  account(null);
  assert.deepEqual(getVrdexProfile(), typed);
  readVrdexAccount({ configured: false, lab: false });
  assert.deepEqual(getVrdexProfile(), typed);
  storeVrdexProfile(null);
});

test("an account proves another DJ's profile over the one they claim", async () => {
  const card = "ab".repeat(24);
  const person = {
    role: "dj-2",
    name: "Two",
    live: true,
    connected: true,
    access: "member",
    contact: card,
    profile: { id: "claimed", slug: "claimed-dj" },
  };
  const room = {
    role: "dj-1",
    online: true,
    invite: "x",
    group: { ended: null, settings: { friend_cards: true }, people: [person] },
  };
  const asked = [];
  const ask = async (op, args) => {
    asked.push([op, args]);
    return { memberId: "m", vrdex: { id: "p9", slug: "dj-9" } };
  };
  assert.deepEqual(profileOf(person), person.profile);
  proveProfiles(room, ask);
  proveProfiles(room, ask);
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(asked, [["identify", { card }]]);
  assert.deepEqual(profileOf(person), { id: "p9", slug: "dj-9" });
  assert.deepEqual(
    profileOf({ ...person, contact: undefined }),
    person.profile,
  );
  proveProfiles(room, undefined);
});

const picture = (w, h, paint) =>
  Array.from({ length: w * h }, (_, i) =>
    paint(i % w, Math.floor(i / w)),
  ).flat();
test("a logo is cut to its ink and gets a tile that shows it", () => {
  const box = (ink, rest) => (x, y) =>
    x >= 4 && x < 16 && y >= 5 && y < 8 ? ink : rest;
  const clear = [0, 0, 0, 0];
  const white = lookOf(
    picture(20, 12, box([255, 255, 255, 255], clear)),
    20,
    12,
  );
  assert.deepEqual(white, {
    x: 3,
    y: 4,
    w: 14,
    h: 5,
    light: false,
    card: false,
  });
  const dark = lookOf(picture(20, 12, box([16, 18, 30, 255], clear)), 20, 12);
  assert.equal(dark.light, true);
  const sheet = lookOf(
    picture(20, 12, box([200, 20, 60, 255], [255, 255, 255, 255])),
    20,
    12,
  );
  assert.equal(sheet.back, "#ffffff");
  assert.deepEqual([sheet.w, sheet.h, sheet.light], [14, 5, true]);
  const photo = lookOf(
    picture(20, 12, (x, y) => [x * 12, y * 20, 90, 255]),
    20,
    12,
  );
  assert.deepEqual([photo.card, photo.w, photo.h], [true, 20, 12]);
  assert.equal(
    lookOf(
      picture(20, 12, () => clear),
      20,
      12,
    ),
    undefined,
  );
  assert.equal(
    lookOf(
      picture(20, 12, () => [9, 9, 9, 255]),
      20,
      12,
    ),
    undefined,
  );
});

test("every name fits its tile and every tile fits the board", () => {
  const measure = (line) => Array.from(line).length * 60;
  for (const name of [
    "X",
    "Low Tide Radio",
    "The Midnight Harbour Society",
    "Wolkenkratzerfundamentgräber",
    "a b c d e f g h i j k l m n",
  ]) {
    const { lines, size } = nameLines(name, measure, 200, 180, 110);
    assert.equal(lines.join("").replaceAll(" ", ""), name.replaceAll(" ", ""));
    assert.ok(lines.length <= 3 && size > 17, name + " " + size);
    for (const line of lines) assert.ok((measure(line) * size) / 100 <= 200.01);
  }
  for (const [w, h] of [
    [595, 324],
    [620, 174],
    [344, 774],
  ])
    for (let n = 1; n <= 8; n++) {
      const all = cells(n, w, h);
      assert.equal(all.length, n);
      for (const c of all)
        assert.ok(c.x + c.w <= w + 0.01 && c.y + c.h <= h + 0.01 && c.w > 50);
    }
});
