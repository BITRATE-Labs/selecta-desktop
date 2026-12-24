// Agent control. Always: the doc's endpoints are the ones the server routes,
// and the flash fields the UI reads are the ones the desk sends. With
// SELECTA_AGENT_URL set to a running app's address (Play level), also drive
// it: load two tracks, move faders and EQ, start and stop a deck.
// The full in-process run is the Rust test desk::agent::tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const server = read("../src-tauri/src/desk/agent.rs");
const doc = read("../docs/Agent-control.md");
const flash = read("../src/agent-flash.tsx");

const routes = [...doc.matchAll(/^### `(GET|POST) \$A\/([a-z]+)/gm)].map(
  (m) => [m[1], m[2]],
);
assert.equal(routes.length, 12, "one section per endpoint");
for (const [method, name] of routes) {
  assert.ok(server.includes('"' + name), "server routes /" + name);
  const post = ["wait", "do", "load", "click", "scene"].includes(name);
  assert.equal(method, post ? "POST" : "GET", name);
}
for (const key of ["seq", "target", "tint"]) {
  assert.ok(server.includes('"' + key + '": f.' + key), "desk sends " + key);
  assert.ok(flash.includes("f." + key), "UI reads " + key);
}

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
