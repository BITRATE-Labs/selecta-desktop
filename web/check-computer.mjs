// Driven by the synthetic desk in Tests/own-devices.mjs --browser.
// The actual Worker and its WASM run in a separate thread. Only its socket
// constructor changes, so no request here can go beyond the local relay.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isMainThread, parentPort, Worker } from "node:worker_threads";
import { once } from "node:events";
import { run } from "./src/decode-worker.ts";
import { PracticeDesk } from "./src/practice-wasm.ts";
import { listen } from "./src/desktop-worker.ts";

const relay = process.env.SELECTA_ROOMS_LOCAL;
assert.match(relay ?? "", /^127\.0\.0\.1:\d+$/);

if (!isMainThread) {
  globalThis.WebSocket = class LocalSocket extends WebSocket {
    constructor(input) {
      const url = new URL(input);
      assert.equal(url.pathname, "/v1");
      assert.match(url.searchParams.get("room"), /^[a-f0-9]{64}$/);
      super(`ws://${relay}/v1${url.search}`, {
        headers: { Origin: "http://127.0.0.1:5173" },
      });
    }
  };
  const port = {
    postMessage: (message, transfer) =>
      parentPort.postMessage(message, transfer),
  };
  listen(port);
  parentPort.on("message", (data) => port.onmessage({ data }));
} else if (process.env.SELECTA_BROWSER_TEST_ORIGIN) {
  await import("./check-computer-ui.mjs");
} else {
  const { code, id } = JSON.parse(readFileSync(0, "utf8"));
  const module = new WebAssembly.Module(
    readFileSync(new URL("./public/listener.wasm", import.meta.url)),
  );
  const worker = new Worker(import.meta.filename);
  const start = setTimeout(() => {
    throw Error("Worker timed out");
  }, 32_000);
  try {
    const next = async () => {
      const [msg] = await once(worker, "message");
      if (msg.op === "error") throw Error(msg.message);
      return msg;
    };
    worker.postMessage({ op: "open", module, code });
    let answer = await next();
    assert.equal(answer.op, "waiting", answer.message);
    console.log(answer.label);
    do {
      answer = await next();
    } while (answer.op === "waiting");
    assert.equal(answer.op, "ready", answer.message);
    worker.postMessage({ op: "list", query: "", offset: 0 });
    const list = await next();
    assert.deepEqual(
      list.rows.map((r) => r.title),
      ["linked", "Tide"],
    );
    assert.ok(
      list.rows.every((r) => r.path == null && r.id == null && r.notes == null),
    );
    worker.postMessage({ op: "list", query: "tIdE", offset: 0 });
    const selected = await next();
    assert.equal(selected.rows.length, 1);
    worker.postMessage({
      op: "track",
      revision: selected.revision,
      index: selected.rows[0].index,
    });
    let progress = 0;
    do {
      answer = await next();
      if (answer.op === "progress") progress = answer.percent;
    } while (answer.op === "progress");
    assert.equal(progress, 100);
    assert.equal(answer.op, "audio", answer.message);
    assert.equal(answer.id, id);
    await play(
      module,
      id,
      new File([answer.bytes], "Tide." + answer.extension),
    );
    console.log("played");
    assert.equal((await next()).op, "ended");
    console.log("ended");
  } finally {
    clearTimeout(start);
    await worker.terminate();
  }
}

async function play(module, id, file) {
  const row = await run(module, {
    kind: "scan",
    file,
    name: "Computer/" + file.name,
  });
  assert.ok(row.ok, row.error);
  assert.equal(row.info.id, id);
  const clip = await run(module, {
    kind: "decode",
    file,
    row: JSON.stringify(row.info),
  });
  assert.ok(clip.ok, clip.error);
  const desk = new PracticeDesk(
    module,
    crypto.getRandomValues(new Uint8Array(32)),
  );
  const json = (v) => new TextEncoder().encode(JSON.stringify(v));
  const bytes = new Uint8Array();
  assert.ok(desk.open(bytes, bytes, bytes, json([])).ok);
  const ask = (v) => {
    const result = desk.request(json(v));
    const text = new TextDecoder().decode(result.data);
    assert.ok(result.ok, text);
    return JSON.parse(text);
  };
  ask({ cmd: "add_rows", desktop: true, rows: [row.info] });
  assert.ok(ask({ cmd: "library" }).catalog.private_tracks.includes(id));
  ask({ cmd: "load_empty", side: 0, id });
  assert.ok(!desk.request(json({ cmd: "load_empty", side: 0, id })).ok);
  desk.render(128);
  assert.deepEqual(ask({ cmd: "wanted" }), [id]);
  assert.ok(desk.clipBegin(clip.data.length / 2));
  for (let i = 0; i < clip.data.length; i += 1 << 19) {
    assert.ok(desk.clipFill(clip.data.subarray(i, i + (1 << 19))));
    desk.render(128);
  }
  assert.ok(
    desk.clipEnd(
      new TextEncoder().encode(id),
      clip.wave,
      json(clip.info.analysis ?? null),
    ).ok,
  );
  desk.render(128);
  assert.deepEqual(ask({ cmd: "wanted" }), []);
  ask({
    cmd: "control",
    change: { op: "play", side: 0, id, value: 1, rev: 1 },
  });
  let peak = 0;
  for (let i = 0; i < 100; i++)
    for (const sample of desk.render(128))
      peak = Math.max(peak, Math.abs(sample));
  assert.ok(peak > 0.001, "Silent deck");
  ask({ cmd: "desktop_closed", ids: [id] });
  assert.deepEqual(ask({ cmd: "library" }).songs, []);
  assert.ok(!desk.request(json({ cmd: "load_empty", side: 1, id })).ok);
  assert.ok(desk.render(128).some((sample) => Math.abs(sample) > 0.001));
  assert.equal(
    desk.saved(),
    null,
    "A temporary selection must not write the library.",
  );
}
