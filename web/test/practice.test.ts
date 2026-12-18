// The built practice desk (npm run web:build) through the worklet's wrapper,
// with clips made by the Worker's code (decode-worker.ts), as the page does.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { PracticeDesk } from "../src/practice-wasm.ts";
import { run } from "../src/decode-worker.ts";

const module = new WebAssembly.Module(
  readFileSync(new URL("../public/listener.wasm", import.meta.url)),
);
const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const none = new Uint8Array();

test("a demo track arrives from a Worker, plays and keeps changed settings", async () => {
  const study = await run(module, { kind: "study", n: 0 });
  assert.ok(study.ok);
  const row = study.info.row as { id: string };
  const desk = new PracticeDesk(
    module,
    webcrypto.getRandomValues(new Uint8Array(32)),
  );
  assert.ok(desk.open(none, none, none, json([row])).ok);
  const ask = (o: object) => {
    const r = desk.request(json(o));
    return { ok: r.ok, value: r.ok ? JSON.parse(text(r.data)) : text(r.data) };
  };
  const { demos, songs } = ask({ cmd: "library" }).value;
  assert.equal(songs.length, 1);
  const id = demos[0];
  const change = (op: string, value: number, rev: number) =>
    ask({ cmd: "control", change: { op, side: 0, value, id, rev } });
  assert.ok(change("select", 0, 0).ok);
  desk.render(128);
  assert.deepEqual(ask({ cmd: "wanted" }).value, [id]);
  // As the worklet does: room, then slices between quanta, then the end.
  const data = study.data!;
  assert.ok(desk.clipBegin(data.length / 2));
  for (let at = 0; at < data.length; at += 1 << 19) {
    assert.ok(desk.clipFill(data.subarray(at, at + (1 << 19))));
    desk.render(128);
  }
  const analysis = json(study.info.analysis ?? null);
  assert.ok(desk.clipEnd(json(id).slice(1, -1), study.peaks!, analysis).ok);
  desk.render(128);
  assert.deepEqual(ask({ cmd: "wanted" }).value, []);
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
