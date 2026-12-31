// Agent control. Always: the doc's endpoints are the ones the server routes,
// and the flash fields the UI reads are the ones the desk sends. With
// SELECTA_AGENT_URL set to a running app's address (Play level), also drive
// it: load two tracks, move faders and EQ, start and stop a deck.
// The full in-process run is the Rust test desk::agent::tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentSource } from "../web/test/desktop-source.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const server = agentSource();
const doc = read("../docs/Agent-control.md");
const flash = read("../src/agent-flash.tsx");

const routes = [...doc.matchAll(/^### `(GET|POST) \$A\/([a-z/]+)/gm)].map(
  (m) => [m[1], m[2]],
);
assert.equal(routes.length, 30, "one section per endpoint");
const posts = [
  "wait",
  "do",
  "load",
  "click",
  "act",
  "scene",
  "access",
  "record",
  "quit",
];
const both = ["settings", "sharing", "playlists", "dialog", "visuals"];
for (const [method, name] of routes) {
  assert.ok(server.includes('"' + name), "server routes /" + name);
  const post = posts.includes(name) || name.startsWith("room/");
  if (!both.includes(name)) assert.equal(method, post ? "POST" : "GET", name);
}
for (const name of both)
  assert.deepEqual(
    routes.filter(([, n]) => n === name).map(([m]) => m),
    ["GET", "POST"],
    name + " reads with GET and changes with POST",
  );
for (const key of ["seq", "target", "tint"]) {
  assert.ok(server.includes('"' + key + '": f.' + key), "desk sends " + key);
  assert.ok(flash.includes("f." + key), "UI reads " + key);
}

// Every field that holds an address, token or sign-in is hidden from /ui.
const app = read("../src/agent-app.ts");
assert.ok(
  app.includes("[data-agent-secret]") && app.includes("matches(secret)"),
);
for (const [file, field] of [
  ["agent-control", "value={address}"],
  ["panels", "value={address}"],
  ["stage-output", "value={address}"],
  ["usage", 'data-id="usage-token"'],
]) {
  const source = read("../src/" + file + ".tsx");
  const hidden = source.indexOf("data-agent-secret");
  const at = source.indexOf(field);
  assert.ok(hidden > 0 && at > hidden, file + " hides " + field);
}
assert.match(
  read("../src/obs-connect.tsx"),
  /type="password"/,
  "the OBS password is a password field",
);
// Playlist shortcuts ignore an agent's key presses, even at Full.
assert.match(read("../src/track-selection.ts"), /!e\.isTrusted \|\|/);

const base = process.env.SELECTA_AGENT_URL;
if (base) {
  const call = async (path, body) => {
    const r = await fetch(base.replace(/\/?$/, "/") + path, {
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
    });
    const json = await r.json();
    assert.equal(r.status, 200, path + ": " + JSON.stringify(json));
    return json;
  };
  const { tracks } = await call("library?limit=2");
  assert.equal(tracks.length, 2, "two tracks in the library");
  for (const t of tracks) {
    const { deck } = await call("load", { id: t.id });
    const ready = await call("wait", {
      until: { deck_ready: { deck } },
      timeout_ms: 20000,
    });
    assert.ok(ready.met, "deck " + deck + " ready");
    t.side = deck - 1;
  }
  const [a, b] = tracks.map((t) => t.side);
  const done = await call("do", {
    actions: [
      { op: "fader", side: a, value: 0.6 },
      { op: "low", side: b, value: 0.4 },
      { op: "play", side: a },
    ],
  });
  assert.deepEqual(
    done.results.map((r) => r.accepted),
    [true, true, true],
  );
  let state = await call("state");
  assert.equal(state.decks[a].mixer.fader, 0.6);
  assert.equal(state.decks[b].mixer.low, 0.4);
  assert.equal(state.decks[a].playing, true);
  await call("do", { actions: [{ op: "pause", side: a }] });
  state = await call("state");
  assert.equal(state.decks[a].playing, false);
  console.log("agent: drove " + base.replace(/\/[0-9a-f]{32}.*/, "/…"));
}
