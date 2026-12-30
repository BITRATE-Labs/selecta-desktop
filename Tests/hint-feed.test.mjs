import test from "node:test";
import assert from "node:assert/strict";
import { HintFeed } from "../src/hint-feed.ts";

const hz = 48000;
const params = {
  id: "a",
  rev: 2,
  side: 1,
  positions: [0, 20 * hz],
  share: true,
};
const deck = { pos: 0, playing: false, length: 100 * hz };
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("a moving guide is sampled by source page with the visible jump bank", async () => {
  const feed = new HintFeed();
  const sent = [];
  const send = async (packet) => sent.push(packet);
  const jumps = new Map([[1, [4, -32]]]);
  let position = 20 * hz;
  let reads = 0;
  const live = {
    targets: {
      jumps,
      snap: () => {
        ++reads;
        return position;
      },
    },
    progress: { prepared: 10, pages: 400 },
  };
  feed.configure(params, "test", 0);
  for (let n = 0; n < 240; ++n) {
    feed.sample((n * 1000) / 240, deck, hz, live, send);
    ++position;
    await tick();
  }
  assert.equal(reads, 4);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].navigation, { snap: 20 * hz, jumps: [4, -32] });
  position += hz / 4;
  feed.sample(1000, deck, hz, live, send);
  await tick();
  jumps.delete(1);
  feed.sample(1250, deck, hz, live, send);
  await tick();
  ++live.progress.prepared;
  feed.sample(1500, deck, hz, live, send);
  await tick();
  assert.equal(sent.length, 4);
  assert.equal(sent.at(-1).navigation.jumps, undefined);
  feed.sample(1750, deck, hz, undefined, send);
  await tick();
  feed.sample(2000, deck, hz, undefined, send);
  assert.equal(sent.length, 5);
  assert.equal(sent.at(-1).navigation, undefined);
  assert.deepEqual(sent.at(-1).positions, params.positions);
});

test("a slow sender coalesces movement and retries the latest track after a refusal", async () => {
  const feed = new HintFeed();
  const sent = [];
  let release;
  const busy = () =>
    new Promise((_, reject) => {
      release = reject;
    });
  const send = async (p) => sent.push(p);
  feed.configure(params);
  feed.sample(0, deck, hz, undefined, busy);
  feed.configure({ ...params, rev: 3 });
  feed.sample(350, deck, hz, undefined, send);
  assert.equal(sent.length, 0);
  release(new Error("busy"));
  await tick();
  feed.sample(500, deck, hz, undefined, send);
  await tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].rev, 3);
  feed.configure({ ...params, rev: 3 }, "next");
  feed.sample(501, deck, hz, undefined, send);
  assert.equal(sent.length, 2);
});

test("an operating DJ can warm the first hover without sending the supplier's cue predictions", async () => {
  const feed = new HintFeed();
  const sent = [];
  const hover = new Map();
  const live = {
    targets: {
      jumps: new Map(),
      hover,
      snap: () => assert.fail("no source predictions"),
    },
    progress: { prepared: 10, pages: 400 },
  };
  const sample = async (ms) => {
    feed.sample(ms, deck, hz, live, async (packet) => sent.push(packet));
    await tick();
  };
  feed.configure({ ...params, share: false });
  await sample(0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].navigation, undefined);
  const point = { id: params.id, rev: params.rev, at: 55 * hz, seen: 32 };
  hover.set(params.side, point);
  await sample(32);
  assert.deepEqual(sent[1].navigation, { hover: 55 * hz });
  point.at = 72 * hz;
  await sample(125);
  assert.equal(sent.length, 2);
  await sample(282);
  assert.deepEqual(sent[2].navigation, { hover: 72 * hz });
  live.progress.prepared++;
  await sample(532);
  assert.equal(sent.length, 3);
  hover.clear();
  await sample(782);
  assert.deepEqual(sent[3].navigation, { hover: undefined });
  await sample(1032);
  assert.equal(sent.length, 4);
});

test("waveform hover is page-coalesced and expires without touching stem positions", async () => {
  const feed = new HintFeed();
  const sent = [];
  const point = { id: params.id, rev: params.rev, at: 0, seen: 0 };
  const hover = new Map([[params.side, point]]);
  const live = {
    targets: { jumps: new Map(), hover, snap: () => 33 * hz },
    progress: { prepared: 1, pages: 400 },
  };
  const sample = async (ms) => {
    feed.sample(ms, deck, hz, live, async (packet) => sent.push(packet));
    await tick();
  };
  feed.configure(params);
  for (let n = 0; n < 240; n++) {
    point.seen = (n * 1000) / 240;
    point.at = n;
    await sample(point.seen);
  }
  assert.deepEqual(
    sent.map((p) => p.navigation.hover),
    [0],
  );
  await sample(1000);
  assert.equal(sent.length, 2, "renew while pointer is active");
  point.at = hz / 4;
  point.seen = 1250;
  await sample(1250);
  assert.equal(sent.at(-1).navigation.hover, hz / 4);
  await sample(3250);
  assert.equal(sent.at(-1).navigation.hover, undefined);
  point.seen = 3500;
  await sample(3500);
  hover.delete(params.side);
  await sample(3750);
  assert.equal(sent.at(-1).navigation.hover, undefined);
  hover.set(params.side, point);
  feed.configure({ ...params, rev: 3 });
  await sample(4000);
  assert.equal(sent.at(-1).navigation.hover, undefined, "ignore stale track");
  assert.ok(sent.every((p) => p.navigation.snap === 33 * hz));
  assert.ok(sent.every((p) => p.positions === params.positions));
});
