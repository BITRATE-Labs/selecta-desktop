// The built practice desk (npm run web:build) through the worklet's wrapper.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { PracticeDesk } from "../src/practice-wasm.ts";

const module = new WebAssembly.Module(
  readFileSync(new URL("../public/listener.wasm", import.meta.url)),
);
const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const text = (b: Uint8Array) => new TextDecoder().decode(b);

test("the demo crate loads, plays and keeps changed settings", () => {
  const desk = new PracticeDesk(
    module,
    webcrypto.getRandomValues(new Uint8Array(32)),
  );
  assert.ok(desk.open(new Uint8Array(), new Uint8Array()).ok);
  const ask = (o: object) => {
    const r = desk.request(json(o));
    return { ok: r.ok, value: r.ok ? JSON.parse(text(r.data)) : text(r.data) };
  };
  const { demos, songs } = ask({ cmd: "library" }).value;
  assert.equal(songs.length, 4);
  const id = demos[0];
  const change = (op: string, value: number, rev: number) =>
    ask({ cmd: "control", change: { op, side: 0, value, id, rev } });
  assert.ok(change("select", 0, 0).ok);
  desk.render(128);
  assert.ok(change("play", 1, 1).ok);
  let peak = 0;
  for (let i = 0; i < 100; i++)
    for (const x of desk.render(128)) peak = Math.max(peak, Math.abs(x));
  assert.ok(peak > 0.05, "silent");
  assert.ok(ask({ cmd: "deck_setting", setting: "lock", on: true }).ok);
  const saved = desk.saved();
  assert.equal(saved?.kind, 1);
  assert.equal(JSON.parse(text(saved!.data)).lock, true);
  assert.deepEqual(ask({ cmd: "takes" }), {
    ok: false,
    value: "Not available in the browser yet",
  });
});
