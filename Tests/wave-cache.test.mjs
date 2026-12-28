import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { waveCache } from "../src/wave-cache.ts";
import { previewGroups, readWave, swingsOf } from "../src/wave-envelope.ts";

const picture = (peak, high, partial = true) =>
  new Uint8Array([peak, 20, 30, 40, high, 67, ...(partial ? [0] : [])]).buffer;

function desk(t, source) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const complete = [],
    errors = [];
  let reads = 0;
  const cache = waveCache(
    async (id) => source(++reads, id),
    (id, bins) => complete.push({ id, bins }),
  );
  const view = (id = "track") => {
    const seen = [];
    const stop = cache.watchBins(
      id,
      (b) => seen.push(b),
      (e) => errors.push(e),
    );
    return { seen, stop };
  };
  const advance = async (ms = 0) => {
    await setImmediate();
    for (let i = 0; i < ms; i += 50) {
      t.mock.timers.tick(Math.min(ms - i, 50));
      await setImmediate();
    }
  };
  return { ...cache, complete, errors, view, advance, reads: () => reads };
}

test("overview and zoom share the early upgrade, including signed detail alone", async (t) => {
  const d = desk(t, (n) =>
    n === 1 ? picture(220, 230) : picture(220, 194, false),
  );
  const zoom = d.view();
  await d.advance(50);
  const overview = d.view();
  await d.advance(200);
  assert.equal(d.reads(), 2);
  assert.equal(zoom.seen.length, 2);
  assert.equal(overview.seen[0], zoom.seen[0]);
  assert.equal(overview.seen[1], zoom.seen[1]);
  assert.deepEqual([...swingsOf(zoom.seen[1])], [194, 67]);
  await d.advance(3000);
  assert.equal(d.reads(), 2);
  assert.equal(d.complete.length, 1);
  assert.equal(await d.binsFor("track"), zoom.seen[1]);
  overview.stop();
  zoom.stop();
});

test("an unchanged partial picture does not redraw, even on final confirmation", async (t) => {
  let partial = true;
  const d = desk(t, () => picture(210, 180, partial));
  const view = d.view();
  await d.advance(5000);
  assert.ok(d.reads() >= 4 && d.reads() <= 9);
  assert.equal(view.seen.length, 1);
  assert.equal(d.complete.length, 0);
  partial = false;
  await d.advance(1100);
  assert.equal(view.seen.length, 1);
  assert.equal(d.complete[0].bins, view.seen[0]);
  const reads = d.reads();
  await d.advance(3000);
  assert.equal(d.reads(), reads);
  view.stop();
});

test("a transient miss before the deck gets its first room page can recover", async (t) => {
  const d = desk(t, (n) => {
    if (n === 1) throw Error("Still preparing");
    return picture(120, 180, false);
  });
  const view = d.view();
  await d.advance(500);
  assert.equal(view.seen.length, 1);
  assert.deepEqual(d.errors, []);
  view.stop();
});

test("a replay outline cannot hide the exact edit when it opens on a live deck", async (t) => {
  const d = desk(t, (n) =>
    n === 1
      ? new Uint8Array([255, 20, 30, 40, 255, 1]).buffer
      : picture(255, 193, false),
  );
  const replay = d.view();
  await d.advance(2000);
  assert.equal(d.reads(), 1);
  assert.equal(d.complete.length, 0);
  replay.stop();
  const live = d.view();
  await d.advance();
  assert.equal(d.reads(), 2);
  assert.deepEqual([...swingsOf(live.seen[0])], [193, 67]);
  assert.equal(await d.binsFor("track"), live.seen[0]);
  assert.equal(d.complete.length, 1);
  live.stop();
});

test("a missing edit reports once per view and a later load starts fresh", async (t) => {
  const d = desk(t, (n) => {
    if (n <= 2) throw Error("Track missing");
    return picture(140, 160, false);
  });
  const first = d.view(),
    second = d.view();
  await d.advance(3500);
  assert.equal(d.reads(), 2);
  assert.equal(d.errors.length, 2);
  const reopened = d.view();
  first.stop();
  second.stop();
  await d.advance();
  assert.equal(reopened.seen.length, 1);
  reopened.stop();
});

test("visible partial tracks survive completed entries rotating out of the cache", async (t) => {
  const d = desk(t, (_, id) => picture(198, 220, id === "track"));
  const zoom = d.view();
  await d.advance();
  for (let i = 0; i < 11; i++) await d.binsFor(String(i));
  const next = d.view();
  await d.advance();
  assert.equal(next.seen[0], zoom.seen[0]);
  assert.equal(d.reads(), 12);
  await d.binsFor("0");
  assert.equal(d.reads(), 13);
  zoom.stop();
  next.stop();
  await d.advance(3000);
  assert.equal(d.reads(), 13);
});

test("a late subscriber can install its handle before receiving a shared picture", async (t) => {
  const d = desk(t, () => picture(182, 200, false));
  const existing = d.view();
  await d.advance();
  const other = d.view();
  assert.equal(other.seen.length, 0);
  const dismissed = d.view();
  dismissed.stop();
  await d.advance();
  assert.equal(other.seen[0], existing.seen[0]);
  assert.equal(dismissed.seen.length, 0);
  existing.stop();
  other.stop();
});

test("the last signed byte matters for odd and even waveform lengths", () => {
  for (const count of [1, 2, 3, 63999, 64000]) {
    const bytes = new Uint8Array(6 * count);
    const prior = readWave(new ArrayBuffer(bytes.length + 1)).bins;
    assert.equal(readWave(bytes.buffer, prior).bins, prior);
    bytes[bytes.length - 1] = 17;
    const next = readWave(bytes.buffer, prior);
    assert.notEqual(next.bins, prior);
    assert.equal(swingsOf(next.bins).at(-1), 17);
  }
});

test("uneven room overview groups cover the track exactly, including its last bin", () => {
  for (const count of [8193, 25001, 63999]) {
    const raw = new Uint8Array(6 * count + 1);
    const groups = Math.ceil(count / Math.ceil(count / 8192));
    for (let i = 0; i < count; i++) {
      const group = Math.floor((i * groups) / count);
      const peak = 255 - (group % 16);
      raw[4 * i] = peak;
      const r = Math.floor((127 * peak) / 255);
      raw[4 * count + i * 2] = 128 + r;
      raw[4 * count + i * 2 + 1] = 128 - r;
    }
    const source = previewGroups(readWave(raw.buffer).bins);
    let at = 0;
    for (let i = 0; i < groups; i++) {
      at += source.width(at);
      assert.equal(at, Math.ceil(((i + 1) * count) / groups));
    }
    assert.equal(at, count);
    assert.equal(
      previewGroups(readWave(raw.buffer.slice(0, -1)).bins),
      undefined,
    );
  }
});

test("the last view cancels refreshes even when a read is still in flight", async (t) => {
  let finish;
  const d = desk(
    t,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const a = d.view(),
    b = d.view();
  await d.advance();
  a.stop();
  b.stop();
  finish(picture(210, 180));
  await d.advance(3000);
  assert.equal(d.reads(), 1);
  assert.deepEqual(a.seen, []);
  assert.deepEqual(b.seen, []);
  assert.deepEqual(d.errors, []);
});
