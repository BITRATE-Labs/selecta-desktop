import { test } from "node:test";
import assert from "node:assert/strict";
import { readPreset, idleDesk, configureRoom } from "../src/startup-policy.ts";
const preset = {
  version: 1,
  name: "Live",
  dj: "Host",
  requests: true,
  reactions: false,
  autoApprove: false,
  openControl: false,
  listed: true,
};
const desk = () => ({
  room: { role: "solo" },
  view: { board: { decks: [{ length: 0 }] } },
  audio: { local: { mic: 0, input: [0] } },
});
test("startup requires explicit complete settings and strips unrelated fields", () => {
  assert.deepEqual(readPreset({ ...preset, invite: "secret" }), preset);
  for (const x of [
    null,
    {},
    { ...preset, version: 2 },
    { ...preset, dj: " " },
    { ...preset, listed: 1 },
    { ...preset, splitDecks: 1 },
    { ...preset, offerTheme: 1 },
    { ...preset, askLibrary: "yes" },
    { ...preset, allowCursors: "yes" },
    { ...preset, openControl: undefined },
    { ...preset, requests: false, autoApprove: true },
  ])
    assert.equal(readPreset(x), null);
});
test("startup yields to paused, planned and pending loads, recording, review and live inputs", () => {
  assert.ok(idleDesk(desk()));
  for (const patch of [
    { plan: { decks: [{ length: 99 }] } },
    { view: { board: { decks: [{ length: 1 }] } } },
    { checking: [true] },
    { copying: [false, true] },
    { record: [0] },
    { review: {} },
    { audio: { local: { input: [1] } } },
    { audio: { local: { mic: 1, input: [] } } },
  ])
    assert.equal(idleDesk({ ...desk(), ...patch }), false);
});
function fixture() {
  const settings = {
    listing: null,
    listed: "Listener code off",
    requests: true,
    reactions: true,
    open_control: true,
    auto_approve: false,
  };
  const s = {
    ...desk(),
    room: {
      role: "a",
      online: true,
      invite: "expected",
      group: {
        settings,
        people: [{ role: "a", access: "owner", connected: true, live: true }],
      },
    },
  };
  const sent = [];
  async function change(x) {
    sent.push(x.action);
    if (x.action === "settings")
      Object.assign(settings, { requests: x.requests, reactions: x.reactions });
    else if (x.action === "listing")
      Object.assign(settings, { listing: x.name, listed: "Listed" });
    else if (x.action === "listener_code")
      settings.listed = "Listener code active";
    else if (x.action === "theme") settings.theme = x.theme;
    else settings[x.action] = x.enabled;
  }
  return { settings, s, sent, change };
}
test("startup disables cursors before listing and detects older room clocks", async () => {
  const f = fixture();
  const p = { ...preset, allowCursors: false };
  assert.deepEqual(readPreset(p), p);
  await assert.rejects(
    configureRoom(p, "expected", async () => f.s, f.change),
    /cursors/,
  );
  assert.ok(!f.sent.includes("listing"));
  f.settings.cursors = true;
  await configureRoom(p, "expected", async () => f.s, f.change);
  assert.deepEqual(f.sent.slice(-2), ["cursors", "listing"]);
  assert.equal(f.settings.cursors, false);
});
test("startup confirms automatic deck assignment before publishing", async () => {
  const f = fixture();
  const p = { ...preset, splitDecks: true };
  assert.deepEqual(readPreset(p), p);
  await configureRoom(
    p,
    "expected",
    async () => f.s,
    async (change) => {
      await f.change(change);
      if (change.action === "split_decks") f.settings.split_decks = {};
    },
  );
  assert.deepEqual(f.sent.slice(-2), ["split_decks", "listing"]);
});
test("new startup rooms require the requested assignment limit before listing", async () => {
  const p = { ...preset, splitDecks: true, defaultDecks: 2, maxDecks: 4 };
  assert.deepEqual(readPreset(p), p);
  assert.equal(readPreset({ ...p, defaultDecks: 4, maxDecks: 2 }), null);
  assert.equal(readPreset({ ...p, maxDecks: 3 }), null);
  for (const confirmed of [false, true]) {
    const f = fixture();
    const apply = () =>
      configureRoom(
        p,
        "expected",
        async () => f.s,
        async (change) => {
          await f.change(change);
          if (change.action === "split_decks") {
            f.settings.split_decks = {};
            assert.deepEqual(change.deck_limits, { default: 2, max: 4 });
            if (confirmed) f.settings.deck_limits = change.deck_limits;
          }
        },
        async () => {},
      );
    if (confirmed) await apply();
    else await assert.rejects(apply(), /unconfirmed/);
    assert.equal(f.sent.includes("listing"), confirmed);
  }
});
test("a startup room waits for the offered palette before listing", async () => {
  const opts = { ...preset, offerTheme: true, askLibrary: true };
  assert.deepEqual(readPreset(opts), opts);
  const theme = {
    light: true,
    colors: null,
    decks: Array(8).fill([120, 190, 240]),
    vocal: [55, 167, 210],
  };
  const fixtureWithTheme = () => {
    const f = fixture();
    f.settings.theme = null;
    f.settings.ask_library = false;
    return f;
  };
  const f = fixtureWithTheme();
  const tick = async () => {};
  await configureRoom(opts, "expected", async () => f.s, f.change, tick, theme);
  assert.ok(f.sent.indexOf("theme") < f.sent.indexOf("listing"));
  assert.deepEqual(f.settings.theme, theme);
  assert.equal(f.settings.ask_library, true);
  for (const mode of ["missing", "dropped", "disabled"]) {
    const g = fixtureWithTheme();
    if (mode === "missing") delete g.settings.theme;
    const send = async (x) => {
      if (x.action !== "theme") await g.change(x);
    };
    await assert.rejects(
      configureRoom(
        mode === "disabled" ? preset : opts,
        "expected",
        async () => g.s,
        send,
        tick,
        theme,
      ),
    );
    assert.ok(!g.sent.includes("listing"));
  }
});
test("startup confirms access before either visibility choice", async () => {
  for (const listed of [true, false]) {
    const f = fixture();
    await configureRoom(
      { ...preset, listed },
      "expected",
      async () => f.s,
      f.change,
    );
    assert.equal(f.sent.at(-1), listed ? "listing" : "listener_code");
    assert.equal(f.settings.open_control, false);
    assert.equal(f.settings.reactions, false);
  }
});
test("startup refuses missing permissions, missing owner, stale rooms and unacknowledged changes", async () => {
  for (const tweak of [
    (f) => delete f.s.room.group.settings,
    (f) => (f.s.room.group.people = []),
    (f) => (f.s.room.invite = "other"),
    (f) => (f.change = async (x) => f.sent.push(x.action)),
    (f) => (f.s.checking = [true]),
  ]) {
    const f = fixture();
    tweak(f);
    await assert.rejects(
      configureRoom(
        preset,
        "expected",
        async () => f.s,
        f.change,
        async () => {},
      ),
    );
    assert.equal(f.sent.includes("listing"), false);
  }
});
test("startup waits for the relay without publishing twice", async () => {
  const f = fixture();
  let waits = 0;
  await configureRoom(
    { ...preset, autoApprove: true },
    "expected",
    async () => f.s,
    async (change, publish) => {
      if (publish) {
        assert.equal(f.settings.auto_approve, true);
        assert.equal(f.settings.open_control, false);
      }
      await f.change(change);
      if (publish) f.settings.listed = "";
    },
    async () => {
      if (++waits === 3) f.settings.listed = "Listed";
    },
  );
  assert.equal(waits, 3);
  assert.equal(f.sent.filter((x) => x === "listing").length, 1);
});
test("an interruption while waiting for permissions prevents publication", async () => {
  const f = fixture();
  await assert.rejects(
    configureRoom(
      preset,
      "expected",
      async () => f.s,
      async (x) => {
        if (x.action !== "open_control") await f.change(x);
      },
      async () => {
        f.s.room.online = false;
      },
    ),
  );
  assert.ok(!f.sent.includes("listing"));
});
