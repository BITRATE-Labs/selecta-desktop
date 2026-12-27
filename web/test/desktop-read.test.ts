import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { read, type Update } from "../src/desktop-worker.ts";

const block = 256 * 1024;
const pick = { op: "track", index: 4, revision: 9 } as const;
const transfer = 17;
type Ask = Parameters<typeof read>[1];
type Reply = Awaited<ReturnType<Ask>>;
type Pending = {
  offset: number;
  resolve: (reply: Reply) => void;
  reject: (error: Error) => void;
};

function file(size: number) {
  const data = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += block)
    data[offset] = offset / block;
  const id = createHash("sha256").update(data).digest("hex");
  const info = { op: "track", transfer, id, extension: "wav", size } as const;
  const updates: Update[] = [];
  const outstanding: Pending[] = [];
  let next = 0,
    peak = 0;
  const ask: Ask = async (request) => {
    if (request.op === "track") return { meta: info, bytes: new Uint8Array() };
    assert.equal(request.op, "block");
    assert.equal(request.transfer, transfer);
    assert.equal(request.offset, next);
    next += block;
    return new Promise<Reply>((resolve, reject) => {
      outstanding.push({ offset: request.offset, resolve, reject });
      peak = Math.max(peak, outstanding.length);
    });
  };
  const done = read(pick, ask, (u) => updates.push(u));
  const give = (index = 0, change?: (reply: Reply) => void) => {
    const [{ offset, resolve }] = outstanding.splice(index, 1);
    const reply: Reply = {
      meta: { op: "block", offset, transfer },
      bytes: data.slice(offset, offset + block),
    };
    change?.(reply);
    resolve(reply);
  };
  return {
    data,
    updates,
    done,
    outstanding,
    give,
    issued: () => next / block,
    peak: () => peak,
  };
}

test("each answer admits one more block without buffering a second window", async () => {
  const { done, data, updates, outstanding, peak, give } = file(9 * block + 29);
  await setImmediate();
  for (let i = 0; i < 10; i++) {
    assert.deepEqual(
      outstanding.map((p) => p.offset),
      Array.from({ length: Math.min(4, 10 - i) }, (_, j) => (i + j) * block),
    );
    give();
    await setImmediate();
  }
  await done;
  assert.equal(peak(), 4);
  assert.deepEqual(
    updates.slice(0, -1).map((u) => u.op === "progress" && u.percent),
    [44, 88, 100],
  );
  const result = updates.at(-1);
  assert.equal(result?.op, "audio");
  assert.deepEqual(new Uint8Array(result.bytes), data);
});

test("a refused or reordered block drains its window and stops refilling it", async () => {
  for (const cause of ["revoked", "order", "offset", "transfer", "length"]) {
    const { done, updates, outstanding, give, issued } = file(8 * block);
    const refused = assert.rejects(
      done,
      cause === "revoked" ? /revoked/ : /Incomplete track/,
    );
    await setImmediate();
    if (cause === "revoked") outstanding.shift()!.reject(Error("revoked"));
    else
      give(cause === "order" ? 1 : 0, (r) => {
        if (cause === "length") r.bytes = r.bytes.subarray(1);
        if (r.meta.op === "block" && cause === "offset") r.meta.offset++;
        if (r.meta.op === "block" && cause === "transfer") r.meta.transfer++;
      });
    await setImmediate();
    while (outstanding.length) give();
    await refused;
    assert.equal(issued(), 4);
    assert.deepEqual(updates, []);
  }
});

test("a disconnected visit cannot publish a partial track or schedule more work", async () => {
  const { done, updates, outstanding, give, issued } = file(12 * block);
  const stopped = assert.rejects(done, /disconnected/);
  await setImmediate();
  give();
  await setImmediate();
  assert.equal(issued(), 5);
  for (const job of outstanding.splice(0)) job.reject(Error("disconnected"));
  await stopped;
  assert.equal(issued(), 5);
  assert.deepEqual(updates, []);
});

test("the complete file still needs to match its original identity", async () => {
  const { done, updates, give } = file(block + 1);
  const rejected = assert.rejects(done, /file changed/);
  await setImmediate();
  give();
  give(0, (r) => r.bytes[0]++);
  await rejected;
  assert.equal(
    updates.some((u) => u.op === "audio"),
    false,
  );
});
