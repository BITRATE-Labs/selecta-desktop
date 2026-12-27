import assert from "node:assert/strict";
import test from "node:test";
import { DesktopLink } from "../src/desktop-link.ts";
import type { Command, Update } from "../src/desktop-worker.ts";

function connected() {
  const sent: Command[] = [];
  let stopped = 0;
  const worker = {
    onmessage: undefined as ((event: MessageEvent<Update>) => void) | undefined,
    postMessage: (request: Command) => sent.push(request),
    terminate: () => stopped++,
  };
  const emit = (data: Update) =>
    worker.onmessage!({ data } as MessageEvent<Update>);
  const link = new DesktopLink(
    worker as unknown as Worker,
    {} as WebAssembly.Module,
    "",
  );
  return { link, emit, sent, stopped: () => stopped };
}
const pick = { op: "track", index: 0, revision: 8 } as const;
test("progress updates only the download footer, and repeated updates stay idle", () => {
  const { link, emit } = connected();
  emit({ op: "ready" });
  const ready = link.connection();
  let changes = 0;
  const unsubscribe = link.subscribe(() => changes++);
  emit({ op: "progress", percent: 10 });
  emit({ op: "progress", percent: 10 });
  emit({ op: "progress", percent: 11 });
  assert.equal(link.connection(), ready);
  assert.equal(link.snapshot().percent, 11);
  assert.equal(changes, 2);
  link.close();
  assert.notEqual(link.connection(), ready);
  unsubscribe();
});
test("desktop visit limits requests and drops pending and late replies on disconnect", async () => {
  const { link, emit, sent, stopped } = connected();
  await assert.rejects(link.list(""), /Reconnect/);
  emit({ op: "waiting", label: "Browser" });
  await assert.rejects(link.track(pick, "Song"), /Reconnect/);
  emit({ op: "ready" });
  const reads = Array.from({ length: 4 }, () => link.list(""));
  await assert.rejects(link.list(""), /Wait/);
  assert.deepEqual(
    sent.map((r) => r.op),
    ["open", "list"],
  );
  emit({ op: "list", offset: 0, total: 0, rows: [], revision: 8 });
  assert.equal((await reads[0]).total, 0);
  assert.equal(sent.length, 3);
  emit({ op: "ended", message: "Disconnected" });
  for (const p of reads.slice(1)) await assert.rejects(p, /Disconnected/);
  assert.ok(link.signal.aborted);
  emit({ op: "ready" });
  link.close();
  assert.equal(stopped(), 1);
  await assert.rejects(link.list("late"), /Reconnect/);
  assert.equal(sent.length, 3);
});
test("only the selected edit may return to the same visit", async () => {
  const { link, emit } = connected();
  emit({ op: "ready" });
  const receive = () =>
    emit({
      op: "audio",
      id: "same",
      extension: "mp3",
      bytes: new ArrayBuffer(5),
    });
  const first = link.track(pick, "Song", "same");
  receive();
  assert.equal((await first).file.name, "Song.mp3");
  const changed = link.track(pick, "Song", "different");
  receive();
  await assert.rejects(changed, /again/);
  const cancelled = link.track(pick, "Song", "same");
  receive();
  link.close();
  await assert.rejects(cancelled, /again/);
});
