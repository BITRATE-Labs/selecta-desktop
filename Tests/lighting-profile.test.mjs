import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_DMX, DMX_PROFILE, encodeDmx, parseDmx } from "../src/dmx.ts";
import {
  channelByte,
  channelLabel,
  fitsProfile,
  parseProfile,
  profileLimit,
} from "../src/lighting-profile.ts";
import {
  channelCount,
  extensionPixels,
  profileId,
  readChannel,
  validOverrides,
  writeChannel,
} from "../src/lighting-wire.ts";
import { LightingSession } from "../src/lighting-session.ts";

const control = { label: "Lift", min: -2, max: 2, initial: 0, channel: 1 };
const choice = {
  label: "Direction",
  options: ["Up", "Down"],
  initial: 1,
  channel: 360,
};
const group = { name: "Accent", bank: "Stage", controls: [control, choice] };
const venue = {
  name: "Example",
  format: "selecta-lights",
  version: 1,
  id: 2701,
  groups: [group],
};
const parse = (data) => parseProfile(JSON.stringify(data));
const base = { ...DEFAULT_DMX, enabled: true };
const first = encodeDmx(base, 0);

test("a slider can display the venue's units without changing its wire value", () => {
  const display = { factor: 100, decimals: 0, suffix: "%" };
  const percent = { ...control, min: 0, max: 1, initial: 0.15, display };
  const slider = (d) =>
    parse({
      ...venue,
      groups: [{ ...group, controls: [{ ...percent, display: d }] }],
    }).groups[0].controls[0];
  const value = slider(display);
  assert.equal(channelByte(value, 0.15), 38);
  assert.equal(channelLabel(value, 38), "15%");
  assert.equal(
    channelLabel(slider({ factor: 60, decimals: 1, suffix: "°" }), 255),
    "60°",
  );
  for (const bad of [
    null,
    {},
    { ...display, decimals: 99 },
    { ...display, factor: 0 },
    { ...display, suffix: "x\nx" },
  ])
    assert.throws(() => slider(bad));
});

test("a profile describes fixed controls and strips unrelated fields", () => {
  assert.deepEqual(
    parse({
      ...venue,
      other: "discard",
      groups: [{ ...group, controls: [{ ...control, extra: 1 }, choice] }],
    }),
    venue,
  );
  assert.throws(() => parseProfile(" ".repeat(profileLimit + 1)));
  for (const bad of [
    null,
    {},
    { ...venue, id: 0 },
    { ...venue, id: 4096 },
    { ...venue, groups: [] },
    { ...venue, version: 2 },
    { ...venue, name: "H\nouse" },
    { ...venue, groups: [group, group] },
    { ...venue, groups: [{ ...group, controls: [choice, choice] }] },
  ])
    assert.throws(() => parse(bad));
  for (const bad of [
    { channel: 361 },
    { channel: 0 },
    { channel: 1.1 },
    { min: 3 },
    { initial: 3 },
    { label: "" },
    { options: ["On", "Off"] },
  ]) {
    assert.throws(() =>
      parse({
        ...venue,
        groups: [{ ...group, controls: [{ ...control, ...bad }] }],
      }),
    );
  }
  for (const bad of [
    { options: ["On"] },
    { options: ["On", "On"] },
    { initial: 2 },
    { initial: 0.5 },
  ])
    assert.throws(() =>
      parse({
        ...venue,
        groups: [{ ...group, controls: [{ ...choice, ...bad }] }],
      }),
    );
});

test("saved looks need the correct patch and existing channels", () => {
  const data = writeChannel(undefined, venue.id, 1, 0);
  assert.equal(profileId(data), venue.id);
  assert.equal(fitsProfile(undefined), true);
  assert.equal(fitsProfile(data), false);
  assert.equal(fitsProfile(data, venue), true);
  assert.equal(fitsProfile(data, { ...venue, id: 42 }), false);
  assert.equal(fitsProfile(writeChannel(data, venue.id, 2, 1), venue), false);
  assert.throws(() => writeChannel(data, 2, 1, 1));
  for (const overrides of [
    "000aa",
    "001aa--",
    "001--",
    "aaa-1",
    "00aA0",
    "00001",
    "0a300\n",
    "0a3" + "01".repeat(361),
    null,
    {},
    undefined,
  ]) {
    assert.equal(validOverrides(overrides), false);
    assert.throws(() => parseDmx({ ...base, overrides }));
  }
});

test("continuous values and the ten largest selector bins survive quantization", () => {
  assert.equal(channelByte(control, -2), 0);
  assert.equal(channelByte(control, 2), 255);
  assert.equal(channelLabel(control, 255), "2");
  for (let length = 2; length <= 10; length++) {
    const c = {
      ...choice,
      options: Array.from({ length }, (_, i) => String(i)),
    };
    c.options.forEach((item, i) => {
      for (let err = -10; err <= 10; err++)
        assert.equal(channelLabel(c, channelByte(c, i) + err), item);
    });
  }
});

test("every channel including zero survives video packing, release never becomes zero", () => {
  const { extension: ext, strip, cellSize } = DMX_PROFILE;
  assert.equal(channelCount, 360);
  assert.ok((ext.firstRow + ext.dataRows + 1) * cellSize <= strip.h);
  assert.equal(strip.w / cellSize, 2 * ext.channelsPerRow + 1);
  let data;
  for (let n = 1; n <= channelCount; n++)
    data = writeChannel(data, venue.id, n, (n - 1) % 256);
  assert.equal(data.length, 723);
  assert.deepEqual(encodeDmx({ ...base, overrides: data }, 0), first);
  const pixels = extensionPixels(data, first);
  assert.equal(pixels.length, 13 * 61);
  assert.deepEqual(Array.from(pixels.slice(0, 4)), [215, 40, 24, 231]);
  const id = Array.from(pixels.slice(4, 10)).reduce(
    (acc, v, i) => acc + (Math.floor(v / 64) << (i * 2)),
    0,
  );
  assert.equal(id, venue.id);
  for (let n = 0; n < 360; n++) {
    const offset = (Math.floor(n / 6) + 1) * 13;
    assert.equal(pixels[offset + 12], Math.floor(n / 6) % 2 === 0 ? 85 : 170);
    assert.equal(pixels[offset + (n % 6) * 2], 224);
    assert.equal(pixels[offset + (n % 6) * 2 + 1], n % 256);
    assert.equal(readChannel(data, n + 1), n % 256);
  }
  assert.equal(extensionPixels(data, encodeDmx(base, 250))[2], 231);
  assert.ok(
    extensionPixels(data, encodeDmx(DEFAULT_DMX, 250)).every((x) => x === 0),
  );
  for (let n = 1; n < 360; n++) data = writeChannel(data, venue.id, n);
  assert.equal(readChannel(data, 1), undefined);
  assert.equal(readChannel(data, 360), 103);
  assert.ok(
    extensionPixels(data, first)
      .slice(13, 13 * 60 + 10)
      .every((x) => x === 0),
  );
  assert.equal(writeChannel(data, venue.id, 360), undefined);
  for (const vals of [
    [1, 0, 1],
    [4096, 1, 1],
    [1, 1, 256],
    [1, 1, -1],
    [1, 1, 1.1],
  ])
    assert.throws(() => writeChannel(undefined, ...vals));
});

test("recalling a standard look releases all profile changes without arming DMX", () => {
  const session = new LightingSession(async () => assert.fail());
  session.recall({
    ...base,
    overrides: writeChannel(undefined, venue.id, 1, 0),
  });
  assert.equal(session.active(), false);
  assert.ok(session.read().values.overrides);
  session.recall(base);
  assert.deepEqual(session.read().values, DEFAULT_DMX);
});
