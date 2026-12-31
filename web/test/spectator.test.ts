import assert from "node:assert/strict";
import test from "node:test";
import {
  desktopInvite,
  djLink,
  djInvite,
  deskInvite,
  roomLink,
  roomPath,
  deskTarget,
  pastedCode,
  publicCode,
  findPublic,
  listenerLink,
  linkedRoom,
  resolvePublic,
  controlId,
} from "../../src/room-link.ts";
import { surface } from "../src/spectator-controls.ts";

test("short spectator links resolve only one active listing and old links still work", () => {
  const room = "ad".repeat(32);
  const url = new URL(listenerLink(room));
  assert.equal(url.origin, "https://selecta.basicbit.net");
  assert.equal(url.search, "");
  assert.equal(url.hash, "#listen=" + publicCode(room));
  assert.equal(linkedRoom(url.hash.toLowerCase()), publicCode(room));
  assert.equal(linkedRoom("#listen=" + room), room);
  assert.equal(resolvePublic([{ room }], linkedRoom(url.hash))?.room, room);
  assert.equal(resolvePublic([{ room }], room)?.room, room);
  assert.equal(
    resolvePublic(
      [{ room }, { room: room.slice(0, 10) + "0".repeat(54) }],
      linkedRoom(url.hash),
    ),
    undefined,
  );
  assert.equal(linkedRoom("#1234567"), undefined);
  assert.equal(linkedRoom("#listen=" + room + "/secret"), undefined);
  assert.equal(linkedRoom("#check"), undefined);
  assert.throws(() => listenerLink("private-code"));
});
test("room cursors identify shared controls and ignore private cue", () => {
  assert.equal(surface(controlId("b.fader")), "Deck B · Volume");
  assert.equal(surface(controlId("wave0")), "Deck A · Waveform");
  assert.equal(surface(controlId("mix.cross")), "Crossfader");
  assert.equal(surface(controlId("a.cue")), undefined);
  assert.equal(surface(0), undefined);
});

test("DJ codes stay in the fragment and short listener codes must be unique", () => {
  const raw = "ABCD-1234-EFGH-5678-WXYZ";
  const url = new URL(djLink(raw)!);
  assert.equal(pastedCode("`8EWY2U`"), "8EWY2U");
  assert.equal(pastedCode("```\n" + url.href + "\n```"), raw);
  assert.equal(desktopInvite(raw), "selecta://join/" + raw);
  assert.equal(desktopInvite("8EWY2U"), "selecta://join/8EWY2U");
  assert.equal(desktopInvite("AAAAAA?evil"), undefined);

  assert.equal(url.search, "");
  assert.equal(url.pathname, "/");
  assert.equal(url.hash.length, 21);
  assert.equal(djInvite("#join=" + raw), raw);
  assert.equal(djInvite("#ABC123"), undefined);
  assert.equal(djInvite(url.hash), raw);
  assert.equal(djInvite(url.hash + "/more"), undefined);
  assert.equal(djLink("listen/secret"), undefined);
  const entry = { room: "ab".repeat(32) };
  const code = publicCode(entry.room)!;
  assert.match(code, /^[A-Z0-9]{6}$/);
  assert.equal(findPublic([entry], code.toLowerCase()), entry);
  assert.equal(findPublic([entry, entry], code), undefined);
});
test("the room link opens the desk with listener access and radio stays separate", () => {
  const id = "42".repeat(32);
  const code = publicCode(id)!;
  const link = roomLink(id);
  assert.equal(link, "https://selecta.basicbit.net/" + code);
  assert.equal(roomPath(new URL(link).pathname)?.code, code);
  assert.equal(roomPath("/" + code.toLowerCase() + "/")?.code, code);
  assert.equal(pastedCode(link + "/"), code);
  assert.equal(pastedCode(link + "#join=" + "A".repeat(20)), code);
  assert.equal(pastedCode("https://selecta.basicbit.net/#" + code), code);
  for (const path of [
    "/app",
    "/download",
    "/assets/name.js",
    "/" + "A".repeat(20),
    "/../" + code,
    "/" + code + "/more",
    "/" + code + "!",
  ])
    assert.equal(roomPath(path), undefined);
  assert.equal(deskInvite("#" + code.toLowerCase()), code);
  assert.equal(deskInvite("#join=" + code), code);
  assert.equal(pastedCode(link), code);
  assert.equal(pastedCode(listenerLink(id)), code);
  assert.equal(djInvite("#" + code), undefined);
  assert.equal(linkedRoom("#" + code), undefined);
  assert.equal(deskInvite("#listen=" + code), undefined);
  assert.equal(deskInvite("#join=1234567"), undefined);
  assert.equal(deskInvite("#open=" + code), code);
  assert.equal(deskInvite("#open=" + "A".repeat(20)), undefined);
  for (const [view, prefix] of [
    ["watch", ""],
    ["compact", "d/"],
    ["listen", "l/"],
    ["join", "j/"],
  ] as const) {
    const path = "/" + prefix + code;
    const url = roomLink(id, undefined, view);
    assert.equal(new URL(url).pathname, path);
    assert.equal(pastedCode(url), code);
    assert.deepEqual(roomPath(path.toLowerCase()), { view, code });
    assert.equal(
      deskTarget(path, "#join=" + "A".repeat(20)),
      view === "watch"
        ? "/app#join=" + code
        : view === "join"
          ? "/app#open=" + code
          : undefined,
    );
    assert.equal(roomPath("/" + prefix + "A".repeat(20)), undefined);
  }
  assert.equal(deskTarget("/", "#" + code), "/app#join=" + code);
  assert.equal(deskTarget("/", "#listen=" + code), "/app#join=" + code);
  assert.equal(deskTarget("/", "#listen=" + id), "/app#join=" + code);
  assert.equal(
    deskInvite("#join=ABCD-1234-EFGH-5678-WXYZ"),
    "ABCD-1234-EFGH-5678-WXYZ",
  );
});
